import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FakeClock, HOUR, DAY, MIN, config, tempHome } from './helpers.ts';
import { FakeInstagram } from './fake-instagram.ts';
import { loadConfig, parseBinds } from '../src/config.ts';
import { startDesk, type Running } from '../src/server.ts';
import { redact } from '../src/log.ts';
import { loadAccessKey } from '../src/secrets.ts';
import { csvCell } from '../src/people.ts';
import { dailyBackup } from '../src/upkeep.ts';

const PUBLIC = 'https://my-mac.example.ts.net:8444';
const PUBLIC_HOST = 'my-mac.example.ts.net:8444';
const clock = new FakeClock();
const fake = new FakeInstagram(clock.now);
const logs: string[] = [];
const seen: string[] = [];
const home = tempHome(); // outside the hook, or it would be cleaned away after the first test
let desk: Running, port: number, key: string, cookie = '';

const freePort = () => new Promise<number>((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as any; s.close(() => done(port)); }); });

function call(method: string, path: string, options: { headers?: Record<string, string | undefined>; body?: unknown; raw?: string } = {}): Promise<{ status: number; headers: any; text: string; json: any }> {
  const headers: Record<string, string> = {};
  const wanted = { host: `127.0.0.1:${port}`, cookie, ...(method === 'GET' ? {} : { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', 'x-dmdesk': '1' }), ...options.headers };
  for (const [k, v] of Object.entries(wanted)) if (v) headers[k] = v;
  const payload = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  if (payload !== undefined) headers['content-length'] = String(Buffer.byteLength(payload)); // Node leaves this out for DELETE
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => (text += d)).on('end', () => {
        seen.push(text, JSON.stringify(res.headers));
        let json; try { json = JSON.parse(text); } catch { /* not json */ }
        done({ status: res.statusCode!, headers: res.headers, text, json });
      });
    });
    req.on('error', fail);
    req.end(payload);
  });
}
const signIn = async (headers: Record<string, string> = {}, given = key) => call('POST', '/api/login', { headers: { cookie: '', ...headers }, body: { key: given } });
const cookieOf = (r: any) => String(r.headers['set-cookie']?.[0] ?? '').split(';')[0];

before(async () => {
  await fake.start();
  port = await freePort();
  desk = await startDesk(loadConfig({ DMDESK_HOME: home, DMDESK_BIND: `127.0.0.1:${port}`, DMDESK_ORIGIN: PUBLIC, DMDESK_GRAPH_BASE: fake.url }), {
    clock, checking: false, log: (l, m, d) => { logs.push(`${l} ${redact(m)} ${redact(d)}`); },
  });
  key = loadAccessKey(home).key;
  cookie = cookieOf(await signIn());
});
after(async () => { await desk.stop(); await fake.stop(); });

test('nothing but the sign-in page is available without the key', async () => {
  for (const path of ['/', '/inbox', '/js/app.js', '/js/shared.js']) {
    const r = await call('GET', path, { headers: { cookie: '' } });
    assert.deepEqual([r.status, r.headers.location], [303, '/login'], path);
  }
  for (const [method, path] of [['GET', '/api/state'], ['GET', '/api/people.csv'], ['POST', '/api/stop'], ['DELETE', '/api/people/1'], ['GET', '/api/nothing']]) {
    assert.equal((await call(method, path, { headers: { cookie: '' }, body: method === 'GET' ? undefined : {} })).status, 401, path);
  }
  for (const bad of ['dmdesk=', 'dmdesk=abc', 'other=1']) assert.equal((await call('GET', '/api/state', { headers: { cookie: bad } })).status, 401);
  assert.equal((await call('GET', '/login', { headers: { cookie: '' } })).status, 200);
  assert.equal((await call('GET', '/api/state')).status, 200);
});

test('files outside the public folder cannot be reached', async () => {
  for (const path of ['/../src/server.ts', '/..%2fsrc/server.ts', '/%2e%2e/package.json', '/js/../../package.json', '/secrets/access-key.txt', '/.env', '/index.html']) {
    assert.equal((await call('GET', path)).status, 404, path);
  }
});

test('only known addresses are answered', async () => {
  for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', 'my-mac.example.ts.net', `127.0.0.1:${port}.evil.example`]) {
    assert.equal((await call('GET', '/login', { headers: { host } })).status, 421, host);
  }
  assert.equal((await call('GET', '/login', { headers: { host: `localhost:${port}`, cookie: '' } })).status, 200);
  assert.equal((await call('GET', '/login', { headers: { host: PUBLIC_HOST, cookie: '' } })).status, 200);
});

test('changes must come from our own page', async () => {
  const good = `http://127.0.0.1:${port}`;
  const refused: Record<string, string | undefined>[] = [
    { origin: undefined }, { origin: 'null' }, { origin: 'https://evil.example' }, { origin: PUBLIC }, { origin: `http://localhost:${port}` }, { origin: `https://127.0.0.1:${port}` },
    { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'x-dmdesk': undefined }, { 'content-type': 'text/plain' }, { 'content-type': 'application/x-www-form-urlencoded' },
  ];
  for (const headers of refused) assert.equal((await call('POST', '/api/start', { headers, body: {} })).status, 403, JSON.stringify(headers));
  assert.equal((await call('POST', '/api/start', { headers: { origin: good, 'sec-fetch-site': 'same-origin' }, body: {} })).status, 200);
  assert.equal((await call('POST', '/api/login', { headers: { origin: 'https://evil.example', cookie: '' }, body: { key } })).status, 403, 'signing in is protected too');
});

test('through the private https address: Secure cookie with its own name, and only that origin', async () => {
  const through = { host: PUBLIC_HOST, origin: PUBLIC };
  const r = await signIn(through);
  assert.equal(r.status, 200);
  const set = r.headers['set-cookie'][0];
  assert.match(set, /^__Host-dmdesk=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  const secure = cookieOf(r);
  assert.equal((await call('GET', '/api/state', { headers: { host: PUBLIC_HOST, cookie: secure } })).status, 200);
  assert.equal((await call('POST', '/api/start', { headers: { ...through, cookie: secure }, body: {} })).status, 200);
  assert.equal((await call('POST', '/api/start', { headers: { host: PUBLIC_HOST, origin: `http://${PUBLIC_HOST}`, cookie: secure }, body: {} })).status, 403);
  assert.equal((await call('POST', '/api/start', { headers: { host: PUBLIC_HOST, origin: `http://127.0.0.1:${port}`, cookie: secure }, body: {} })).status, 403);
  // A plain cookie is not accepted there, and the secure one is not accepted on plain http.
  assert.equal((await call('GET', '/api/state', { headers: { host: PUBLIC_HOST, cookie } })).status, 401);
  assert.equal((await call('GET', '/api/state', { headers: { cookie: secure } })).status, 401);
  const local = await signIn();
  assert.doesNotMatch(local.headers['set-cookie'][0], /Secure|__Host/);
  assert.match(local.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
});

test('forwarded headers change nothing', async () => {
  const forged = { 'x-forwarded-host': PUBLIC_HOST, 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.1.1.1', forwarded: `host=${PUBLIC_HOST};proto=https` };
  const r = await signIn(forged);
  assert.doesNotMatch(r.headers['set-cookie'][0], /Secure/);
  assert.equal((await call('GET', '/login', { headers: { ...forged, host: 'evil.example' } })).status, 421);
  assert.equal((await call('POST', '/api/start', { headers: { ...forged, origin: PUBLIC }, body: {} })).status, 403);
});

test('wrong keys are slowed down for everyone, whatever address they claim, and signed-in people carry on', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await signIn({ 'x-forwarded-for': `100.0.0.${i}` }, 'wrong')).status, 401);
  const locked = await signIn({ 'x-forwarded-for': '100.9.9.9', host: PUBLIC_HOST, origin: PUBLIC });
  assert.equal(locked.status, 429, 'even the right key waits');
  assert.ok(Number(locked.headers['retry-after']) <= 30);
  assert.equal((await call('GET', '/api/state')).status, 200);
  clock.forward(31_000);
  assert.equal((await signIn({}, 'wrong')).status, 401);
  clock.forward(31_000);
  assert.equal((await signIn()).status, 429, 'the wait doubles');
  clock.forward(30_000);
  assert.equal((await signIn({}, key.toUpperCase().replace(/-/g, ' '))).status, 200, 'capitals and spaces are forgiven');
  assert.equal((await signIn({}, 'wrong')).status, 401, 'and the count starts again');
  desk.web.throttle.passed();
});

test('sign-ins end after 30 days and on signing out', async () => {
  const mine = cookieOf(await signIn());
  assert.equal((await call('POST', '/api/logout', { headers: { cookie: mine }, body: {} })).status, 200);
  assert.equal((await call('GET', '/api/state', { headers: { cookie: mine } })).status, 401);
  const other = cookieOf(await signIn());
  desk.db.run('UPDATE web_sessions SET expires_at = ? WHERE hash = (SELECT hash FROM web_sessions ORDER BY rowid DESC LIMIT 1)', clock.now());
  assert.equal((await call('GET', '/api/state', { headers: { cookie: other } })).status, 401);
  assert.ok(!JSON.stringify(desk.db.all('SELECT * FROM web_sessions')).includes(other.split('=')[1]), 'only a fingerprint is stored');
});

test('large and broken requests are refused', async () => {
  assert.equal((await call('POST', '/api/tryout', { raw: JSON.stringify({ text: 'x'.repeat(70_000) }) })).status, 413);
  for (const raw of ['{', '[]', '"x"', 'null']) assert.equal((await call('POST', '/api/tryout', { raw })).status, 400, raw);
  assert.equal((await call('GET', '/api/people?account=1%20OR%201=1')).status, 400);
});

test('strict page rules: no inline script or style, nothing from elsewhere', async () => {
  const r = await call('GET', '/');
  const csp = r.headers['content-security-policy'];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.ok(!/unsafe|https?:|\*/.test(csp));
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  const root = join(import.meta.dirname, '..', 'public');
  for (const name of readdirSync(root, { recursive: true }) as string[]) {
    if (!/\.(html|js|css)$/.test(name)) continue;
    const text = readFileSync(join(root, name), 'utf8');
    // Text from Instagram only ever becomes text. These are the ways it could become markup instead.
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|srcdoc|DOMParser|createContextualFragment/, name);
    if (name.endsWith('.html')) assert.doesNotMatch(text, /<script(?![^>]*\bsrc=)|\son\w+=|\sstyle=|<style|javascript:/i, name);
    assert.doesNotMatch(text.replace(/https?:\/\/(www\.w3\.org|example\.com|www\.example\.com|developers\.facebook\.com|www\.instagram\.com)[^\s"'`)]*/g, ''), /https?:\/\/[a-z]/i, `${name} points somewhere else`);
    assert.ok(!text.includes('\u2014'), `${name} has a long dash`);
  }
});

test('from connecting a token to an exported spreadsheet, and the token never comes back', async () => {
  const ig = fake.addAccount('northside.studio');
  const post = fake.post(ig, 'Comment GUIDE', clock.now() - HOUR);
  assert.match((await call('POST', '/api/accounts', { body: { token: 'nope' } })).json.error, /does not look like/);
  const wrong = `IGAA${'z'.repeat(60)}`;
  const refused = await call('POST', '/api/accounts', { body: { token: wrong } });
  assert.match(refused.json.error, /did not accept/);
  assert.ok(!refused.text.includes(wrong));
  const connected = await call('POST', '/api/accounts', { body: { token: ` ${ig.token}\n` } });
  assert.equal(connected.status, 200, connected.text + logs.at(-1));
  const [id] = connected.json.ids;
  const state = (await call('GET', '/api/state')).json;
  assert.equal(state.accounts[0].mode, 'test', 'a new account starts in test mode');
  assert.equal(state.accounts[0].token.state, 'ok');

  const bad = await call('POST', '/api/automations', { body: { accountId: id, name: 'Guide', config: config({ final: { linkUrl: 'javascript:alert(1)' } }) } });
  assert.ok(bad.json.problems.some((p: any) => p.field === 'link'));
  assert.equal((await call('POST', `/api/automations/${bad.json.id}/on`, { body: { days: 0 } })).status, 400);
  const made = (await call('POST', '/api/automations', { body: { accountId: id, name: 'Guide', config: config({ trigger: { scope: 'post', mediaId: post.id }, opening: { on: false } }) } })).json;
  assert.deepEqual(made.problems, []);
  assert.equal((await call('POST', `/api/automations/${made.id}/on`, { body: { days: 0 } })).json.status, 'on');

  assert.equal((await call('POST', `/api/accounts/${id}/mode`, { body: { mode: 'live' } })).status, 400, 'going live must be confirmed');
  assert.equal((await call('POST', `/api/accounts/${id}/mode`, { body: { mode: 'live', confirm: 'northside.studio' } })).status, 200);
  const nasty = fake.person(ig, 'jamie', '=HYPERLINK("https://evil.example","x")');
  fake.comment(ig, post, nasty, 'guide <img src=x onerror=alert(1)>');
  fake.say(ig, nasty, 'hello </script><script>alert(1)</script>');
  clock.forward(MIN);
  await desk.engine.tick();
  assert.equal(fake.sent.length, 2);
  desk.db.run('UPDATE contacts SET name = ?', nasty.name);

  const person = (await call('GET', '/api/inbox')).json.conversations[0];
  const thread = await call('GET', `/api/inbox/${person.id}`);
  assert.match(thread.headers['content-type'], /^application\/json/);
  assert.ok(thread.json.thread.some((m: any) => m.text === 'hello </script><script>alert(1)</script>'), 'kept exactly as written');
  assert.equal((await call('POST', `/api/inbox/${person.id}/reply`, { body: { text: 'Hi Jamie', clientKey: 'one' } })).json.status, 'sent');
  assert.equal((await call('POST', `/api/inbox/${person.id}/reply`, { body: { text: 'Hi Jamie', clientKey: 'one' } })).json.status, 'sent');
  assert.equal(fake.sent.filter((s) => s.text === 'Hi Jamie').length, 1);

  const csv = await call('GET', '/api/people.csv');
  assert.match(csv.headers['content-disposition'], /attachment/);
  assert.ok(csv.text.includes(`"'=HYPERLINK(""https://evil.example"",""x"")"`));
  assert.equal((await call('DELETE', `/api/people/${person.id}`, { body: {} })).status, 200);
  assert.equal((await call('GET', '/api/people')).json.total, 0);

  for (const text of [...seen, ...logs]) { assert.ok(!text.includes(ig.token)); assert.ok(!text.includes(key)); }
});

test('spreadsheet cells that would run as formulas are made plain', () => {
  for (const bad of ['=1+1', '+44 7700', '-1', '@SUM(A1)', '\t=1', '\r=1', ' =1', '＝1', '|calc']) assert.match(csvCell(bad), /^"'/, JSON.stringify(bad));
  assert.equal(csvCell('Jo "the pro", Smith\nLtd'), '"Jo ""the pro"", Smith\nLtd"');
  assert.equal(csvCell('jo@example.com'), '"jo@example.com"');
  assert.equal(csvCell(null), '""');
});

test('one backup a day, fourteen kept, private and without tokens', () => {
  for (let i = 0; i < 20; i++) { clock.forward(DAY); assert.ok(dailyBackup(desk.db, home, clock)); assert.equal(dailyBackup(desk.db, home, clock), null); }
  const files = readdirSync(join(home, 'backups'));
  assert.equal(files.length, 14);
  for (const f of files) assert.equal(statSync(join(home, 'backups', f)).mode & 0o777, 0o600);
  const token = JSON.parse(readFileSync(join(home, 'secrets', 'tokens.json'), 'utf8'));
  assert.ok(!readFileSync(join(home, 'backups', files.at(-1)!)).includes(Object.values(token)[0] as string));
  assert.equal(statSync(home).mode & 0o777, 0o700);
  assert.equal(statSync(join(home, 'dmdesk.sqlite')).mode & 0o777, 0o600);
});

test('settings that would be unsafe are refused at start', () => {
  assert.throws(() => parseBinds('0.0.0.0:8791'), /not allowed/);
  assert.throws(() => parseBinds('[::]:8791'), /not allowed/);
  assert.throws(() => parseBinds('8791'));
  assert.throws(() => loadConfig({ DMDESK_GRAPH_BASE: 'https://evil.example' }), /only be graph.facebook.com/);
  assert.throws(() => loadConfig({ DMDESK_GRAPH_BASE: 'http://graph.facebook.com' }));
  assert.throws(() => loadConfig({ DMDESK_ORIGIN: 'https://a.example/path' }));
  assert.throws(() => loadConfig({ DMDESK_ORIGIN: 'not an address' }));
  const c = loadConfig({ DMDESK_ORIGIN: 'https://desk.example.ts.net' });
  assert.equal(c.origins.get('desk.example.ts.net'), 'https://desk.example.ts.net');
  assert.equal(c.graphBase, 'https://graph.facebook.com');
});
