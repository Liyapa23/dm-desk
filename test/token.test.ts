import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DAY, HOUR, MIN, FakeClock, tempHome, world } from './helpers.ts';
import { FakeInstagram } from './fake-instagram.ts';
import { InstagramClient, IgError, classify, parseTime } from '../src/instagram.ts';
import { loadAccessKey, lockHome } from '../src/secrets.ts';
import { redact } from '../src/log.ts';
import { connectAccount, removeAccount } from '../src/accounts.ts';
import { Db } from '../src/db.ts';

test('a year goes by and the token still works, with nothing to renew', async () => {
  const w = await world();
  w.automation({ publicReply: { on: false } });
  for (let i = 0; i < 365; i++) await w.check(DAY);
  w.comment('jamie');
  await w.check(2 * MIN);
  assert.equal(w.fake.sent.length, 1);
  assert.equal(w.account().token_state, 'ok');
  assert.ok(!w.fake.calls.some((c) => c.path.startsWith('/me')), 'after connecting, every call names the account');
});

test('an expired token stops the account, keeps what is waiting, and is said plainly', async () => {
  const w = await world();
  w.automation({ publicReply: { on: false } });
  w.comment('jamie');
  w.fake.fault('POST', [400, { code: 190 }]);
  await w.check();
  assert.equal(w.account().token_state, 'broken');
  assert.equal(w.outbox()[0].status, 'queued');
  const calls = w.fake.calls.length;
  await w.check();
  assert.equal(w.fake.calls.length, calls, 'no more calls with a dead token');
  w.db.run("UPDATE accounts SET token_state = 'ok'");
  await w.check();
  assert.equal(w.fake.sent.length, 1);
});

test('the token is never in the database, the logs or error text, even when Instagram repeats it back', async () => {
  const lines: string[] = [];
  const w = await world({ log: (level, message, detail) => { lines.push(`${level} ${redact(message)} ${redact(detail)}`); } });
  w.automation();
  w.comment('jamie');
  await w.check();
  const token = w.ig.token;
  w.ig.expired = true; // answers "Error validating access token: <the token>"
  await w.check();
  assert.ok(lines.length > 0);
  assert.ok(!lines.join('\n').includes(token));
  w.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  for (const name of readdirSync(w.home)) {
    if (statSync(join(w.home, name)).isFile()) assert.ok(!readFileSync(join(w.home, name)).includes(token), name);
  }
  assert.equal(readFileSync(join(w.home, 'secrets', 'tokens.json'), 'utf8').includes(token), true);
  assert.equal(statSync(join(w.home, 'secrets', 'tokens.json')).mode & 0o777, 0o600);
  assert.equal(statSync(join(w.home, 'secrets')).mode & 0o777, 0o700);
  const client = new InstagramClient({ base: w.fake.url, version: 'v27.0', token, igUserId: '1', clock: w.clock });
  await assert.rejects(client.accounts(), (e: any) => e instanceof IgError && !`${e.stack}${JSON.stringify(e)}${e.plain}`.includes(token));
});

test('one token can cover several accounts, and a replacement never adds or switches an account', async () => {
  const w = await world();
  const second = w.fake.addAccount('second.brand');
  const other = w.fake.addAccount('someone.else');
  const tools = { db: w.db, clock: w.clock, tokens: w.tokens, engine: w.engine, connect: (token: string) => new InstagramClient({ base: w.fake.url, version: 'v27.0', token, igUserId: null, clock: w.clock }) };
  const count = () => w.db.all('SELECT * FROM accounts').length;

  await assert.rejects(connectAccount(tools, other.token, w.accountId), /@someone\.else, which is a different account/);
  assert.equal(count(), 1);
  assert.equal(w.tokens.get(w.ig.id), w.ig.token, 'the working token was left alone');

  w.ig.token = second.token = `EAAshared${'s'.repeat(400)}`;
  assert.deepEqual(await connectAccount(tools, w.ig.token, w.accountId), [w.accountId]);
  assert.equal(count(), 1, 'replacing a token does not bring in accounts nobody asked for');

  const ids = await connectAccount(tools, w.ig.token, null);
  assert.equal(ids.length, 2);
  assert.equal(w.account().mode, 'live', 'an account that was live stays live');
  const added = w.db.get('SELECT * FROM accounts WHERE ig_user_id = ?', second.id)!;
  assert.equal(added.mode, 'test');

  // Each account reads its own posts and messages, though the token is the same.
  w.fake.post(second, 'Second post');
  w.fake.say(second, w.fake.person(second, 'only.second'), 'hello');
  w.say('only.first', 'hello');
  await w.check(HOUR);
  const people = (id: number) => w.db.all('SELECT username FROM contacts WHERE account_id = ?', id).map((r) => r.username);
  assert.deepEqual(people(w.accountId), ['only.first']);
  assert.deepEqual(people(added.id), ['only.second']);

  await removeAccount(tools, added.id);
  assert.equal(w.tokens.get(second.id), null);
  assert.equal(w.tokens.get(w.ig.id), w.ig.token, 'the other account keeps the shared token');

  w.fake.sharesNothing = true;
  await assert.rejects(connectAccount(tools, w.ig.token, null), /no Instagram account was shared/);
});

test('data made by the first version opens, and keeps its accounts', () => {
  const path = join(tempHome(), 'old.sqlite');
  const old = new Db(path);
  old.raw.exec(`ALTER TABLE accounts ADD COLUMN token_expires_at INTEGER NOT NULL DEFAULT 5; ALTER TABLE accounts ADD COLUMN token_exact INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE accounts ADD COLUMN token_next_refresh_at INTEGER NOT NULL DEFAULT 5; PRAGMA user_version = 1;
    INSERT INTO accounts (ig_user_id, username, connected_at, token_saved_at) VALUES ('1', 'kept', 1, 1)`);
  old.close();
  const now = new Db(path);
  const row = now.get('SELECT * FROM accounts')!;
  assert.equal(row.username, 'kept');
  assert.ok(!('token_expires_at' in row));
  assert.equal(now.get('PRAGMA user_version')!.user_version, 2);
  now.close();
});

test('redaction covers known secrets, web addresses and headers', () => {
  assert.equal(redact('GET /me?access_token=abc123def&x=1'), 'GET /me?access_token=[hidden]&x=1');
  assert.equal(redact('authorization: Bearer abc.def'), 'authorization: Bearer [hidden]');
  assert.ok(!redact(`x IGAA${'a'.repeat(60)} y`).includes('IGAAa'));
});

test('Instagram\'s errors become the right kind of trouble', () => {
  const kind = (status: number, code: number, sub?: number, sending = false, message = '') => classify(status, { code, error_subcode: sub, message }, sending);
  assert.equal(kind(400, 190), 'token');
  assert.equal(kind(400, 4), 'rate');
  assert.equal(kind(429, 0), 'rate');
  assert.equal(kind(400, 613), 'rate');
  assert.equal(kind(403, 10, 2534022), 'window');
  assert.equal(kind(403, 10), 'permission');
  assert.equal(kind(400, 100, 2534025), 'comment_closed');
  assert.equal(kind(400, 10900), 'already_replied');
  assert.equal(kind(400, 100, 33), 'missing');
  assert.equal(kind(400, 100), 'bad_request');
  assert.equal(kind(400, 551, 1545041), 'person_gone');
  assert.equal(kind(400, 100, undefined, false, 'Unsupported request - method type: get'), 'tester');
  assert.equal(kind(403, 200, undefined, false, 'The account owner has disabled access to Instagram Direct Messaging Outside of Instagram App.'), 'messages_off');
  assert.equal(kind(500, 2), 'instagram_down');
  assert.equal(kind(500, 2, undefined, true), 'unsure', 'a server error while sending might still have sent');
  assert.equal(parseTime('2026-12-25T09:00:00+0000'), Date.UTC(2026, 11, 25, 9));
  assert.equal(parseTime('1798189200'), parseTime(1798189200000));
  assert.equal(parseTime('rubbish'), 0);
});

test('if Instagram cannot be reached at all nothing was sent, so it is safe to try again', async () => {
  const fake = new FakeInstagram();
  const url = await fake.start();
  await fake.stop();
  const client = new InstagramClient({ base: url, version: 'v27.0', token: 'x'.repeat(30), igUserId: '1', clock: new FakeClock() });
  await assert.rejects(client.send({ person: '1' }, { text: 'hi' }), (e: any) => e.kind === 'offline');
});

test('ids from Instagram cannot change which address is called', async () => {
  const fake = new FakeInstagram();
  const url = await fake.start();
  after(() => fake.stop());
  const client = new InstagramClient({ base: url, version: 'v27.0', token: 'x'.repeat(30), igUserId: '1', clock: new FakeClock() });
  for (const bad of ['../me', '1/2', '1?x=y', 'a b', '']) await assert.rejects(client.profile(bad), (e: any) => e.kind === 'bad_request', bad);
  assert.equal(fake.calls.length, 0);
});

test('conversation calls stay under two a second', async () => {
  const w = await world();
  for (let i = 0; i < 10; i++) w.say(`p${i}`, 'hello');
  const before = w.clock.now();
  await w.engine.tick();
  const calls = w.fake.calls.filter((c) => c.path.includes('conversations') || c.path.startsWith('/t_'));
  assert.equal(calls.length, 11);
  assert.ok(w.clock.now() - before >= 10 * 600);
});

test('a second copy cannot run on the same data, and the lock goes when the first stops', () => {
  const home = tempHome();
  const unlock = lockHome(home);
  assert.throws(() => lockHome(home), /already running/);
  unlock();
  lockHome(home)();
});

test('the access key is made once, is long, and is private', () => {
  const home = tempHome();
  const a = loadAccessKey(home);
  const b = loadAccessKey(home);
  assert.equal(a.key, b.key);
  assert.ok(a.created && !b.created);
  assert.match(a.key, /^([a-z2-9]{5}-){5}[a-z2-9]{5}$/);
  assert.equal(statSync(a.path).mode & 0o777, 0o600);
});
