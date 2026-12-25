import test from 'node:test';
import assert from 'node:assert/strict';
import { byteLength, fill, findEmail, firstName, isStop, isTap, matchKeyword, normalise, safeLink } from '../public/js/shared.js';

test('whole word: tolerant of case, punctuation, emoji, accents, styled letters and hashtags', () => {
  for (const said of ['guide', 'GUIDE!!!', 'Guide 🙏', 'the guide, please', '#guide', '“Guide”', 'Gu\u200bide', '𝗚𝗨𝗜𝗗𝗘', 'guidé', 'ＧＵＩＤＥ', 'guide\nplease']) {
    assert.equal(matchKeyword(said, 'word', ['Guide']), 'Guide', said);
  }
  for (const said of ['guidelines', 'misguided', 'gui de', '', '🙏', 'guida']) assert.equal(matchKeyword(said, 'word', ['Guide']), null, said);
});

test('contains, exact and any', () => {
  assert.equal(matchKeyword('your guidelines', 'contains', ['guide']), 'guide');
  assert.equal(matchKeyword('send me the guide', 'exact', ['guide']), null);
  assert.equal(matchKeyword(' Guide!! ', 'exact', ['guide']), 'guide');
  assert.equal(matchKeyword('literally anything', 'any', []), '');
  assert.equal(matchKeyword('', 'any', []), '');
});

test('several keywords, phrases, apostrophes, emoji keywords and other alphabets', () => {
  assert.equal(matchKeyword('I want the free guide now', 'word', ['link', 'free guide']), 'free guide');
  assert.equal(matchKeyword('I’m in', 'word', ["i'm in"]), "i'm in");
  assert.equal(matchKeyword('yes 🔥🔥', 'word', ['🔥']), '🔥');
  assert.equal(matchKeyword('❤️', 'exact', ['❤']), '❤');
  assert.equal(matchKeyword('хочу ГАЙД', 'word', ['гайд']), 'гайд');
  assert.equal(matchKeyword('请发指南给我', 'contains', ['指南']), '指南');
  assert.equal(matchKeyword('hello', 'contains', ['', '  ']), null);
});

test('keywords are never treated as patterns', () => {
  assert.equal(matchKeyword('abc', 'word', ['.*']), null);
  assert.equal(matchKeyword('a+b', 'contains', ['(z+)+$']), null);
  const start = performance.now();
  matchKeyword('a'.repeat(100_000), 'contains', ['a'.repeat(50) + 'b']);
  assert.ok(performance.now() - start < 500);
});

test('tap replies, typed or tapped', () => {
  for (const said of ['Yes please', 'yes please!', 'YES', 'ok', '👍🏽', 'Send it']) assert.ok(isTap(said, 'Yes please'), said);
  for (const said of ['no thanks', 'who is this?', '', 'yes but how much is it', '🤔']) assert.ok(!isTap(said, 'Yes please'), said);
  assert.ok(isTap('This label is far to', 'This label is far too long'), 'Instagram cuts labels at 20 characters');
});

test('stop words are whole messages only', () => {
  for (const said of ['STOP', 'stop.', 'Unsubscribe', 'please stop', 'Stop messaging me']) assert.ok(isStop(said), said);
  for (const said of ['non-stop fun', 'I cannot stop laughing', 'where is the bus stop', '']) assert.ok(!isStop(said), said);
});

test('email addresses', () => {
  assert.equal(findEmail('sure, it\'s Jo.Smith+news@Example.co.uk!'), 'jo.smith+news@example.co.uk');
  assert.equal(findEmail('(jo@example.com)'), 'jo@example.com');
  assert.equal(findEmail('mailto:jo@example.com'), 'jo@example.com');
  for (const bad of ['jo@example', 'jo at example.com', '@example.com', 'jo@', 'jo..s@example.com', 'jo@-example.com', 'jo@example.c', 'no', '']) assert.equal(findEmail(bad), null, bad);
});

test('names and placeholders', () => {
  assert.equal(firstName('Jamie Okafor ✨'), 'Jamie');
  assert.equal(firstName('JAMIE'), 'Jamie');
  for (const odd of ['✨✨', 'jamie_k', 'jamie.okafor', 'The Path', 'Dr. Who', 'J']) assert.equal(firstName(odd), '', odd);
  assert.equal(firstName(null), '');
  assert.equal(fill('Hey {first_name}! Hi', { name: 'Jamie O' }), 'Hey Jamie! Hi');
  assert.equal(fill('Hey {first_name}! Hi', {}), 'Hey! Hi');
  assert.equal(fill('{first_name}, here it is', {}), 'here it is');
  assert.equal(fill('Thanks {username}', { username: 'jo' }), 'Thanks @jo');
  assert.equal(fill('{first_name}', { name: '{username} x', username: 'jo' }), 'username', 'a name cannot smuggle in another placeholder');
});

test('links: only ordinary web addresses', () => {
  assert.equal(safeLink('https://example.com/a?b=c'), 'https://example.com/a?b=c');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', 'example.com', 'https://user:pw@example.com', 'https://localhost', 'https://exa mple.com', '//example.com', '']) assert.equal(safeLink(bad), null, bad);
});

test('length is counted in bytes, the way Instagram does', () => {
  assert.equal(byteLength('é'), 2);
  assert.equal(byteLength('👍'), 4);
  assert.equal(normalise('  A  b '), 'a b');
});
