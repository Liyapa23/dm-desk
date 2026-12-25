import test from 'node:test';
import assert from 'node:assert/strict';
import { MIN, HOUR, DAY, config, world } from './helpers.ts';
import { results, switchOn, updateAutomation } from '../src/automations.ts';
import { erasePerson } from '../src/people.ts';

const privates = (w: any) => w.fake.sent.filter((s: any) => s.kind === 'private').length;

test('the same comment is answered once, however many checks and restarts there are', async () => {
  const w = await world();
  w.automation();
  w.comment('jamie');
  for (let i = 0; i < 5; i++) await w.check();
  for (let i = 0; i < 3; i++) { w.restart(); await w.check(); }
  assert.equal(privates(w), 1);
  assert.equal(w.fake.sent.filter((s) => s.kind === 'public').length, 1);
});

test('two checks at the same moment do not overlap', async () => {
  const w = await world();
  w.automation();
  w.comment('jamie');
  w.clock.forward(MIN);
  await Promise.all([w.engine.tick(), w.engine.tick(), w.engine.runAccount(w.accountId)]);
  assert.equal(privates(w), 1);
});

test('the database itself refuses a second private message for a comment', async () => {
  const w = await world();
  w.automation();
  const c = w.comment('jamie');
  await w.check();
  assert.throws(() => w.db.run("INSERT INTO outbox (account_id, kind, purpose, comment_id, mode, text, created_at) VALUES (?, 'private_reply', 'x', ?, 'live', 'again', 0)", w.accountId, c.id), /UNIQUE/);
  assert.throws(() => w.db.run("INSERT INTO runs (account_id, comment_id, mode, step, status, created_at, updated_at) VALUES (?, ?, 'live', 'tap', 'active', 0, 0)", w.accountId, c.id), /UNIQUE/);
});

test('stopped in the middle of sending: marked unknown, never sent again by itself', async () => {
  const w = await world();
  w.automation();
  w.comment('jamie');
  // Freeze the moment after the intention was saved and before the answer came back.
  w.fake.fault('POST', 'timeout');
  w.clock.forward(MIN);
  const dying = w.engine.tick();
  while (!w.fake.calls.some((c) => c.method === 'POST')) await new Promise((r) => setTimeout(r, 2));
  assert.equal(w.outbox()[0].status, 'sending', 'the intention is on disk before Instagram answers');
  const { DatabaseSync } = await import('node:sqlite');
  const copy = new DatabaseSync(`${w.home}/dmdesk.sqlite`);
  copy.exec(`VACUUM INTO '${w.home}/crashed.sqlite'`);
  copy.close();
  await dying;

  const { Db } = await import('../src/db.ts');
  w.db.close();
  w.db = new Db(`${w.home}/crashed.sqlite`);
  const { renameSync, rmSync } = await import('node:fs');
  w.db.close();
  for (const tail of ['', '-wal', '-shm']) rmSync(`${w.home}/dmdesk.sqlite${tail}`, { force: true });
  renameSync(`${w.home}/crashed.sqlite`, `${w.home}/dmdesk.sqlite`);
  w.db = new Db(`${w.home}/dmdesk.sqlite`);
  assert.equal(w.restart(), 1);
  assert.equal(w.outbox()[0].status, 'unknown');
  for (let i = 0; i < 5; i++) await w.check(5 * MIN);
  assert.equal(w.fake.sent.length, 0);
  assert.match(w.contact('jamie').needs_you, /has not been sent again/);

  w.engine.resolveUnknown(w.outbox()[0].id, 'again');
  await w.check();
  assert.equal(privates(w), 1, 'the owner may send it again');
});

test('no answer from Instagram while sending is also unknown', async () => {
  const w = await world();
  const id = w.automation();
  w.comment('jamie');
  w.fake.fault('POST', 'drop');
  await w.check();
  for (let i = 0; i < 5; i++) await w.check(5 * MIN);
  assert.equal(w.outbox()[0].status, 'unknown');
  assert.equal(w.fake.sent.length, 0);
  assert.match(results(w.db, id, 'live').failures[0].reason, /cannot tell whether it arrived/);
});

test('an unknown message that turns up in the conversation is recognised as sent', async () => {
  const w = await world();
  w.automation({ publicReply: { on: false } });
  w.comment('jamie');
  w.fake.fault('POST', 'timeout');
  await w.check();
  const o = w.outbox()[0];
  assert.equal(o.status, 'unknown');
  const jamie = w.fake.person(w.ig, 'jamie');
  w.ig.messages.push({ id: 'm_arrived', from: w.ig.id, to: jamie.id, text: o.text, at: o.attempted_at! });
  await w.check();
  assert.equal(w.outbox()[0].status, 'sent');
  assert.equal(w.contact('jamie').needs_you, null);
});

test('"send again" for one that had arrived is taken as sent when Instagram says it was already answered', async () => {
  const w = await world();
  w.automation({ publicReply: { on: false } });
  const c = w.comment('jamie');
  w.fake.fault('POST', 'drop');
  await w.check();
  c.replied = true;
  w.engine.resolveUnknown(w.outbox()[0].id, 'again');
  await w.check();
  assert.equal(w.outbox()[0].status, 'sent');
});

test('our own message is not shown twice when the conversation gives it another id', async () => {
  const w = await world();
  w.fake.threadIdsDiffer = true;
  w.automation();
  w.comment('jamie');
  await w.check();
  await w.check();
  await w.check();
  assert.equal(w.db.get("SELECT COUNT(*) AS n FROM messages WHERE direction = 'out'")!.n, 1);
});

test('comments from before it was switched on are left alone, including after a pause', async () => {
  const w = await world();
  w.comment('early', 'guide', w.clock.now() - 10 * MIN);
  const id = w.automation();
  await w.check();
  assert.equal(w.fake.sent.length, 0);
  w.engine.pause(id, 'paused');
  w.comment('while-paused');
  await w.check();
  switchOn(w.db, w.clock.now() + 1000, id, 0);
  await w.check();
  assert.equal(w.fake.sent.length, 0);
  w.comment('after');
  await w.check();
  assert.deepEqual(w.fake.sent.filter((s) => s.kind === 'private').map((s) => s.to), ['after']);
});

test('earlier comments are answered only when asked for, and the count matches what happens', async () => {
  const w = await world();
  for (let i = 0; i < 130; i++) w.comment(`p${i}`, i % 2 ? 'guide' : 'nice', w.clock.now() - 2 * DAY + i * 1000);
  w.comment('p1', 'guide twice', w.clock.now() - DAY);
  w.comment('ancient', 'guide', w.clock.now() - 4 * DAY);
  const id = w.automation({ publicReply: { on: false } });
  await w.check();
  assert.equal(w.fake.sent.length, 0);
  w.engine.pause(id, 'paused');
  const count = await w.engine.countEarlier(id, 3);
  assert.deepEqual([count.comments, count.people, count.complete], [66, 65, true]);
  assert.equal(w.fake.sent.length, 0, 'counting sends nothing');
  switchOn(w.db, w.clock.now(), id, 3);
  for (let i = 0; i < 4; i++) await w.check();
  assert.equal(privates(w), 65);
  assert.throws(() => switchOn(w.db, w.clock.now(), w.automation({}, 0), 8));
});

test('no more than 7 days can be asked for', async () => {
  const w = await world();
  const id = w.automation();
  w.engine.pause(id, 'paused');
  assert.throws(() => switchOn(w.db, w.clock.now(), id, 8), /at most 7 days/);
  assert.throws(() => switchOn(w.db, w.clock.now(), id, 1.5), /at most 7 days/);
});

test('widening the keyword while it is on does not reach back to earlier comments', async () => {
  const w = await world();
  const id = w.automation();
  await w.check();
  for (let i = 0; i < 5; i++) w.comment(`p${i}`, 'nice one');
  await w.check(5 * MIN);
  updateAutomation(w.db, w.clock.now(), id, 'Guide', config({ trigger: { scope: 'post', mediaId: w.post.id, match: 'any', keywords: [] } }));
  await w.check();
  await w.check();
  assert.equal(w.fake.sent.length, 0);
  w.comment('new', 'nice one');
  await w.check();
  assert.equal(privates(w), 1);
});

test('our own comments and messages never start anything', async () => {
  const w = await world();
  w.automation({ trigger: { scope: 'post', match: 'any', keywords: [] } });
  w.ig.comments.push({ id: '555', mediaId: w.post.id, person: null, text: 'guide', at: w.clock.now(), ours: 'us' });
  w.fake.comment(w.ig, w.post, { id: w.ig.id, username: 'Northside.Studio', name: 'x', follows: true }, 'guide');
  await w.check();
  assert.equal(w.fake.sent.length, 0);
});

test('test mode runs the whole thing and sends nothing at all', async () => {
  const w = await world({ live: false });
  const id = w.automation({ follow: { on: true }, email: { on: true } });
  const dm = w.automation({ trigger: { type: 'dm', keywords: ['price'] } });
  w.comment('jamie');
  w.say('sam', 'price');
  for (let i = 0; i < 4; i++) await w.check();
  w.say('jamie', 'yes please');
  for (let i = 0; i < 4; i++) await w.check();
  assert.equal(w.fake.sent.length, 0);
  assert.equal(w.fake.calls.filter((c) => c.method !== 'GET').length, 0, 'not one sending call was made');
  assert.ok(w.outbox().length >= 4);
  assert.ok(w.outbox().every((o) => o.mode === 'test' && ['would_send'].includes(o.status)));
  assert.equal(results(w.db, id, 'test').matched, 1);
  assert.equal(results(w.db, id, 'live').matched, 0);
  assert.equal(results(w.db, dm, 'test').messages, 1);
  assert.throws(() => w.engine.manualReply(w.contact('sam').id, 'Hi', 'k'), /test mode/);
});

test('going live answers only new comments, and going back to test drops what was waiting', async () => {
  const w = await world({ live: false });
  w.automation();
  w.comment('during-test');
  await w.check();
  w.engine.setMode(w.accountId, 'live');
  w.clock.forward(1000);
  await w.check();
  assert.equal(w.fake.sent.length, 0);
  w.comment('live-one');
  await w.check();
  assert.equal(privates(w), 1);

  w.db.run('UPDATE accounts SET cap_private_hour = 1');
  w.comment('capped');
  await w.check();
  assert.equal(w.outbox().filter((o) => o.status === 'queued').length, 1);
  w.engine.setMode(w.accountId, 'test');
  w.db.run('UPDATE accounts SET cap_private_hour = 100');
  await w.check();
  w.engine.setMode(w.accountId, 'live');
  await w.check(2 * HOUR);
  assert.equal(privates(w), 1);
});

test('Stop: nothing goes out, and starting again does not release a backlog', async () => {
  const w = await world();
  w.automation();
  w.comment('jamie');
  await w.check();
  const before = w.fake.sent.length;
  w.say('jamie', 'yes');
  w.engine.stopEverything();
  w.comment('sam');
  await w.check();
  assert.equal(w.fake.sent.length, before);
  assert.match(w.contact('jamie').needs_you, /stopped/);
  assert.throws(() => w.engine.manualReply(w.contact('jamie').id, 'Hi', 'k'), /stopped/);
  w.clock.forward(1000);
  w.engine.startAgain();
  await w.check();
  assert.equal(w.fake.sent.length, before);
  w.comment('alex');
  await w.check();
  assert.equal(w.fake.sent.length, before + 2);
});

test('pressing Stop halfway through a queue stops the rest', async () => {
  const w = await world();
  w.automation({ publicReply: { on: false } });
  for (let i = 0; i < 10; i++) w.comment(`p${i}`);
  const sleep = w.clock.sleep;
  w.clock.sleep = async (ms) => { await sleep(ms); if (w.fake.sent.length === 3) w.engine.stopEverything(); };
  await w.check();
  await w.check();
  assert.equal(w.fake.sent.length, 3);
  assert.equal(w.outbox().filter((o) => o.status === 'cancelled').length, 7);
});

test('hourly and daily limits hold messages back and let them go later', async () => {
  const w = await world();
  w.db.run('UPDATE accounts SET cap_private_hour = 5, cap_public_hour = 2, cap_day = 12');
  w.automation();
  for (let i = 0; i < 12; i++) w.comment(`p${i}`);
  for (let i = 0; i < 10; i++) await w.check();
  assert.equal(privates(w), 5);
  assert.equal(w.fake.sent.filter((s) => s.kind === 'public').length, 2);
  assert.match(w.outbox().find((o) => o.status === 'queued')!.waiting!, /hourly limit/);
  await w.check(HOUR);
  assert.equal(w.fake.sent.length, 12, 'the daily limit then takes over');
  await w.check(2 * HOUR);
  assert.equal(w.fake.sent.length, 12);
  assert.match(w.outbox().find((o) => o.status === 'queued')!.waiting!, /daily limit/);
});

test('rate limit: waits longer each time, honours the wait it is given, loses nothing', async () => {
  const w = await world();
  w.automation({ publicReply: { on: false } });
  w.comment('jamie');
  w.fake.fault('POST', [429, { code: 613 }, { 'retry-after': '600' }]);
  await w.check();
  assert.equal(w.outbox()[0].status, 'queued');
  assert.ok(w.account().backoff_until - w.clock.now() >= 599_000);
  const calls = w.fake.calls.length;
  await w.check(5 * MIN);
  assert.equal(w.fake.calls.length, calls, 'no calls at all while waiting');
  await w.check(6 * MIN);
  assert.equal(privates(w), 1);
  assert.equal(w.account().backoff_n, 0);

  w.fake.fault('GET', [400, { code: 4 }], 3);
  const waits: number[] = [];
  for (let i = 0; i < 3; i++) { await w.check(2 * HOUR); waits.push(w.account().backoff_until - w.clock.now()); }
  assert.ok(waits[1] === waits[0] * 2 && waits[2] === waits[1] * 2, String(waits));
});

test('slows down when Instagram says the allowance is nearly used', async () => {
  const w = await world();
  w.automation();
  w.fake.usage = JSON.stringify({ '123': [{ type: 'instagram', call_count: 80, total_cputime: 1, total_time: 2, estimated_time_to_regain_access: 0 }] });
  await w.check();
  assert.equal(w.account().slow, 12);
  w.fake.usage = JSON.stringify({ '123': [{ type: 'instagram', call_count: 99, estimated_time_to_regain_access: 30 }] });
  await w.check(5 * MIN);
  assert.ok(w.account().backoff_until >= w.clock.now() + 29 * MIN);
});

test('one person who cannot be messaged does not hold up the others', async () => {
  const w = await world();
  const id = w.automation({ publicReply: { on: false } });
  w.fake.person(w.ig, 'private-one').privacy = true;
  w.comment('just-deleted');
  w.comment('private-one');
  w.comment('fine');
  w.fake.fault('POST', [400, { code: 100, error_subcode: 2534025 }]);
  await w.check();
  assert.deepEqual(w.fake.sent.map((s) => s.to), ['fine']);
  const r = results(w.db, id, 'live');
  assert.equal(r.failed, 2);
  const reasons = r.failures.map((f) => f.reason).join(' ');
  assert.match(reasons, /deleted, older than 7 days, or already answered/);
  assert.match(reasons, /privacy settings/);
});

test('a refusal that looks like an account problem is given up on after three tries', async () => {
  const w = await world();
  w.automation({ publicReply: { on: false } });
  w.comment('poison');
  w.comment('fine');
  w.fake.fault('POST', [403, { code: 200 }], 3);
  for (let i = 0; i < 6; i++) await w.check(HOUR);
  assert.deepEqual(w.outbox().map((o) => o.status), ['failed', 'sent']);
});

test('a deleted post is reported and the rest carry on', async () => {
  const w = await world();
  w.automation();
  const other = w.fake.post(w.ig, 'B', w.clock.now() - HOUR);
  w.automation({ trigger: { scope: 'post', mediaId: other.id }, publicReply: { on: false } });
  await w.check();
  w.post.deleted = true;
  w.fake.comment(w.ig, other, w.fake.person(w.ig, 'sam'), 'guide');
  await w.check(5 * MIN);
  assert.match(w.db.get('SELECT note FROM automations ORDER BY id LIMIT 1')!.note, /no longer on Instagram/);
  assert.equal(privates(w), 1);
});

test('after a long sleep it catches up on hundreds of comments, all pages, once each', async () => {
  const w = await world();
  w.db.run('UPDATE accounts SET cap_private_hour = 10000, cap_day = 10000');
  w.automation({ publicReply: { on: false } });
  await w.check();
  for (let i = 0; i < 620; i++) w.comment(`p${i}`, 'guide', w.clock.now() + i * 1000);
  w.clock.forward(8 * HOUR);
  for (let i = 0; i < 25; i++) await w.check();
  assert.equal(privates(w), 620);
  assert.equal(new Set(w.fake.sent.map((s) => s.to)).size, 620);
});

test('comments older than 7 days are skipped with a reason', async () => {
  const w = await world();
  const id = w.automation();
  w.comment('jamie');
  await w.check(8 * DAY);
  assert.equal(w.fake.sent.length, 0);
  assert.match(results(w.db, id, 'live').skipped[0].reason, /7 days/);
});

test('empty lists and a brand new account are fine', async () => {
  const w = await world();
  w.ig.posts.length = 0;
  w.automation({ trigger: { scope: 'any' } });
  await w.check();
  assert.equal(w.account().last_error, null);
  assert.ok(w.account().last_check_at);
});

test('messages from before the account was connected are shown but never answered', async () => {
  const w = await world();
  w.fake.say(w.ig, w.fake.person(w.ig, 'old'), 'price', w.clock.now() - HOUR);
  w.automation({ trigger: { type: 'dm', keywords: ['price'] } });
  await w.check();
  assert.equal(w.fake.sent.length, 0);
  assert.equal(w.contact('old').last_preview, 'price');
  assert.equal(w.contact('old').unread, 0);
});

test('deleting a person removes what we hold, and does not make their comment look new', async () => {
  const w = await world();
  w.automation();
  w.comment('jamie', 'guide secret words');
  await w.check();
  w.say('jamie', 'yes');
  await w.check();
  const sent = w.fake.sent.length;
  erasePerson(w.db, w.clock.now(), w.contact('jamie').id);
  for (const { name } of w.db.all("SELECT name FROM sqlite_master WHERE type = 'table'")) {
    const text = JSON.stringify(w.db.all(`SELECT * FROM ${name}`));
    assert.ok(!/jamie|secret words/i.test(text), `${name} still mentions them`);
  }
  for (let i = 0; i < 3; i++) await w.check(5 * MIN);
  assert.equal(w.fake.sent.length, sent);
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM contacts')!.n, 0, 'the old conversation is not read back in');
  w.say('jamie', 'hello again');
  await w.check();
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM messages')!.n, 1, 'a new message starts a fresh record');
});

test('someone who asked to stop and was then deleted is still left alone', async () => {
  const w = await world();
  w.automation();
  w.comment('jamie');
  await w.check();
  w.say('jamie', 'stop');
  await w.check();
  erasePerson(w.db, w.clock.now(), w.contact('jamie').id);
  const sent = w.fake.sent.length;
  w.clock.forward(DAY);
  w.comment('jamie');
  await w.check();
  assert.equal(w.fake.sent.length, sent);
});
