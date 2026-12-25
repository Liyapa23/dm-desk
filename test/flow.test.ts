import test from 'node:test';
import assert from 'node:assert/strict';
import { MIN, HOUR, DAY, world } from './helpers.ts';
import { SECOND } from '../src/clock.ts';
import { results } from '../src/automations.ts';

test('comment, opening message, tap, final message with link, and the public reply only after the message has gone', async () => {
  const w = await world();
  const id = w.automation({ publicReply: { on: true, variants: ['One', 'Two'] } });
  await w.check();
  w.comment('jamie', 'GUIDE please 🙏');
  await w.check();
  assert.deepEqual(w.fake.sent.map((s) => [s.kind, s.text, s.button]), [
    ['private', 'Hey! Thanks for your comment. Want me to send it over?', 'Yes please'], ['public', 'One', null]]);
  w.ig.people.get('jamie')!.name = 'Jamie Okafor';
  w.say('jamie', 'Yes please');
  await w.check();
  const last = w.fake.sent.at(-1)!;
  assert.deepEqual([last.kind, last.text, last.link], ['dm', 'Here you go Jamie!', 'https://example.com/guide']);
  w.comment('sam');
  await w.check();
  assert.equal(w.fake.sent.at(-1)!.text, 'Two', 'public replies take turns');
  const r = results(w.db, id, 'live');
  assert.deepEqual([r.matched, r.messages, r.publicReplies, r.taps, r.finished, r.failed], [2, 3, 2, 1, 1, 0]);
});

test('follow check: asks, asks again after a tap without following, then passes', async () => {
  const w = await world();
  const id = w.automation({ follow: { on: true } });
  w.fake.person(w.ig, 'jamie', 'Jamie', false);
  w.comment('jamie');
  await w.check();
  w.say('jamie', 'Yes please');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /^One quick thing/);
  w.say('jamie', 'I am following');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /cannot see the follow/);
  w.ig.people.get('jamie')!.follows = true;
  w.say('jamie', 'done');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /^Here you go/);
  const r = results(w.db, id, 'live');
  assert.deepEqual([r.taps, r.follows, r.finished], [1, 1, 1], 'people are counted once however often they tap');
});

test('follow check gives up politely after three asks and tells the owner', async () => {
  const w = await world();
  w.automation({ follow: { on: true } });
  w.fake.person(w.ig, 'jamie', 'Jamie', false);
  w.comment('jamie');
  await w.check();
  for (let i = 0; i < 6; i++) { w.say('jamie', 'yes'); await w.check(); }
  assert.equal(w.fake.sent.filter((s) => s.kind === 'dm').length, 3);
  assert.match(w.contact('jamie').needs_you, /not following/);
});

test('if Instagram will not say whether they follow, the person is let through and it is recorded as not checked', async () => {
  const w = await world();
  const id = w.automation({ follow: { on: true } });
  w.comment('jamie');
  await w.check();
  w.say('jamie', 'yes');
  w.fake.fault(/GET \/1789\d+$/, [400, { code: 230, message: 'User consent is required to access user profile' }]);
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /^Here you go/);
  const r = results(w.db, id, 'live');
  assert.deepEqual([r.follows, r.followUnchecked], [0, 1]);
});

test('email: checks the address, asks once more, then saves it', async () => {
  const w = await world();
  w.automation({ email: { on: true }, tag: 'guide lead' });
  w.comment('jamie');
  await w.check();
  w.say('jamie', 'yes');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /best email/);
  w.say('jamie', 'jamie at example');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /does not look like an email/);
  w.say('jamie', 'oh, Jamie@Example.com');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /^Here you go/);
  assert.equal(w.contact('jamie').email, 'jamie@example.com');
  assert.deepEqual(w.db.all('SELECT tag FROM contact_tags').map((t) => t.tag), ['guide lead']);
});

test('email: after two bad answers it either sends anyway or stops, as chosen', async () => {
  for (const sendAnyway of [true, false]) {
    const w = await world();
    w.automation({ email: { on: true, sendAnyway } });
    w.comment('jamie');
    await w.check();
    for (const said of ['yes', 'no', 'no']) { w.say('jamie', said); await w.check(); }
    assert.equal(w.fake.sent.some((s) => s.text.startsWith('Here you go')), sendAnyway);
    if (!sendAnyway) assert.match(w.contact('jamie').needs_you, /email/);
  }
});

test('someone whose email we already have is not asked again', async () => {
  const w = await world();
  w.automation({ email: { on: true } });
  w.comment('jamie');
  await w.check();
  w.db.run("UPDATE contacts SET email = 'jamie@example.com'");
  w.say('jamie', 'yes');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /^Here you go/);
});

test('a keyword in a message starts a conversation, with no opening message needed', async () => {
  const w = await world();
  w.automation({ trigger: { type: 'dm', keywords: ['price list'] } });
  w.say('jamie', 'Hello! Could I get the price list?');
  w.say('sam', 'Hello!');
  await w.check();
  assert.deepEqual(w.fake.sent.map((s) => [s.to, s.kind, s.text]), [['jamie', 'dm', 'Here you go jamie!']]);
});

test('final message only: it goes out as the private reply', async () => {
  const w = await world();
  w.automation({ opening: { on: false }, publicReply: { on: false } });
  w.comment('jamie');
  await w.check();
  assert.deepEqual(w.fake.sent.map((s) => [s.kind, s.link]), [['private', 'https://example.com/guide']]);
  assert.equal(w.runs()[0].status, 'done');
});

test('public reply only', async () => {
  const w = await world();
  w.automation({ opening: { on: false }, final: { on: false }, publicReply: { on: true, variants: ['Thanks {username}'] } });
  w.comment('jamie');
  await w.check();
  assert.deepEqual(w.fake.sent.map((s) => [s.kind, s.text]), [['public', 'Thanks @jamie']]);
  assert.equal(w.runs()[0].status, 'done');
});

test('any comment on any post, with the more specific automation winning', async () => {
  const w = await world();
  const other = w.fake.post(w.ig, 'Another', w.clock.now() - DAY);
  const wide = w.automation({ trigger: { scope: 'any', match: 'any', keywords: [] }, final: { text: 'WIDE' }, opening: { on: false } });
  const narrow = w.automation({ final: { text: 'NARROW' }, opening: { on: false } });
  w.comment('jamie', 'guide');
  w.comment('sam', 'lovely');
  w.fake.comment(w.ig, other, w.fake.person(w.ig, 'alex'), 'guide');
  await w.check();
  const got = Object.fromEntries(w.fake.sent.filter((s) => s.kind === 'private').map((s) => [s.to, s.text]));
  assert.deepEqual(got, { jamie: 'NARROW', sam: 'WIDE', alex: 'WIDE' });
  assert.ok(wide < narrow);
});

test('the next post: waits, attaches to the first new post only', async () => {
  const w = await world();
  w.automation({ trigger: { scope: 'next' } });
  w.comment('jamie');
  await w.check();
  assert.equal(w.fake.sent.length, 0);
  const next = w.fake.post(w.ig, 'New one');
  await w.check(10 * MIN);
  const later = w.fake.post(w.ig, 'Newer still');
  w.fake.comment(w.ig, next, w.fake.person(w.ig, 'sam'), 'guide');
  w.fake.comment(w.ig, later, w.fake.person(w.ig, 'alex'), 'guide');
  await w.check(10 * MIN);
  assert.deepEqual(w.fake.sent.filter((s) => s.kind === 'private').map((s) => s.to), ['sam']);
});

test('stop: ends everything automatic for that person, now and later', async () => {
  const w = await world();
  w.automation();
  w.automation({ trigger: { type: 'dm', keywords: ['price'] } });
  w.comment('jamie');
  await w.check();
  w.say('jamie', 'STOP');
  await w.check();
  const before = w.fake.sent.length;
  w.say('jamie', 'yes please');
  w.say('jamie', 'price');
  w.comment('jamie', 'guide');
  await w.check(2 * MIN);
  assert.equal(w.fake.sent.length, before);
  assert.ok(w.contact('jamie').opted_out_at);
  assert.equal(w.runs().at(-1)!.note, 'This person asked for messages to stop.');
});

test('one conversation per person, unless allowed', async () => {
  for (const oncePerPerson of [true, false]) {
    const w = await world();
    w.automation({ oncePerPerson, opening: { on: false } });
    w.comment('jamie');
    await w.check();
    w.comment('jamie', 'guide again');
    await w.check();
    assert.equal(w.fake.sent.filter((s) => s.kind === 'private').length, oncePerPerson ? 1 : 2);
  }
});

test('an unexpected answer is left for the owner instead of guessed at', async () => {
  const w = await world();
  w.automation();
  w.comment('jamie');
  await w.check();
  const before = w.fake.sent.length;
  w.say('jamie', 'Is it free?');
  await w.check();
  assert.equal(w.fake.sent.length, before);
  assert.match(w.contact('jamie').needs_you, /instead of tapping/);
  w.say('jamie', 'yes');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /^Here you go/);
});

test('works when Instagram leaves out who commented, or who sent a message in the short listing', async () => {
  const w = await world();
  w.fake.hideCommenterId = true;
  w.fake.dropSender = true;
  w.automation();
  w.comment('jamie');
  await w.check();
  w.say('jamie', 'yes');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /^Here you go/);
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM contacts')!.n, 1);
});

test('if Instagram refuses a tap button in a first message, the same words go out as plain text', async () => {
  const w = await world();
  w.fake.refuseButtonsInFirstMessage = true;
  w.automation({ publicReply: { on: false } });
  w.comment('jamie');
  await w.check();
  assert.equal(w.fake.sent.length, 1);
  assert.match(w.fake.sent[0].text, /Reply "Yes please" and I will carry on/);
  assert.equal(w.fake.sent[0].button, null);
  w.say('jamie', 'Yes please');
  await w.check();
  assert.match(w.fake.sent.at(-1)!.text, /^Here you go/);
});

test('24 hour window: nothing goes out late, the owner is told, and a typed reply is refused with a reason', async () => {
  const w = await world();
  w.automation();
  w.comment('jamie');
  await w.check();
  w.say('jamie', 'yes');
  await w.check(25 * HOUR); // the Mac was asleep for a day
  assert.equal(w.fake.sent.filter((s) => s.kind === 'dm').length, 0);
  assert.match(w.contact('jamie').needs_you, /24 hours/);
  assert.throws(() => w.engine.manualReply(w.contact('jamie').id, 'Hi', 'k1'), /more than 24 hours ago/);
  w.say('jamie', 'hello?');
  await w.check();
  w.engine.manualReply(w.contact('jamie').id, 'Sorry, here it is', 'k2');
  w.engine.manualReply(w.contact('jamie').id, 'Sorry, here it is', 'k2'); // a double click
  await w.check();
  assert.equal(w.fake.sent.filter((s) => s.text === 'Sorry, here it is').length, 1);
});

test('someone who has never written cannot be sent a typed reply', async () => {
  const w = await world();
  w.automation();
  w.comment('jamie');
  await w.check();
  assert.throws(() => w.engine.manualReply(w.contact('jamie').id, 'Hi', 'k'), /not written to you yet/);
});

test('only what the automation did not deal with waits as unread, and people who wrote get their name', async () => {
  const w = await world();
  w.automation();
  w.fake.person(w.ig, 'jamie', 'Jamie Okafor');
  w.fake.person(w.ig, 'sam', 'Sam Lee');
  w.comment('jamie');
  w.comment('sam');
  await w.check();
  w.say('jamie', 'Yes please');
  w.say('sam', 'What is it about?');
  await w.check();
  assert.deepEqual([w.contact('jamie').unread, w.contact('sam').unread], [0, 1]);
  assert.deepEqual([w.contact('jamie').name, w.contact('sam').name], ['Jamie Okafor', 'Sam Lee']);
  const calls = w.fake.calls.length;
  await w.check();
  assert.ok(!w.fake.calls.slice(calls).some((c) => /^\/1789\d+$/.test(c.path) && c.method === 'GET'), 'a name is asked for once');
});

test('a comment on a chosen post, however old, and each tap are answered within seconds', async () => {
  const w = await world();
  const old = w.fake.post(w.ig, 'From last month', w.clock.now() - 31 * DAY);
  w.automation({ trigger: { mediaId: old.id }, publicReply: { on: false } });
  await w.check(3 * DAY);
  await w.check(2 * HOUR);
  w.fake.comment(w.ig, old, w.fake.person(w.ig, 'jamie'), 'Guide');
  await w.check(6 * SECOND);
  assert.equal(w.fake.sent.length, 1);
  w.say('jamie', 'Yes please');
  await w.check(4 * SECOND);
  assert.equal(w.fake.sent.length, 2, 'the link follows the tap');
});

test('an hour of watching one post stays far below what Instagram allows', async () => {
  const w = await world();
  w.automation();
  await w.check();
  const before = w.fake.calls.length;
  for (let i = 0; i < 3600; i++) await w.check(SECOND);
  const calls = w.fake.calls.length - before;
  assert.ok(calls > 700 && calls < 1300, String(calls));
});
