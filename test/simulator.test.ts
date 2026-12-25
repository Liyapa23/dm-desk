import test from 'node:test';
import assert from 'node:assert/strict';
import { world } from './helpers.ts';
import { Simulator } from '../src/simulator.ts';

test('runs the whole conversation without touching Instagram or the real data', async () => {
  const w = await world({ live: false });
  w.automation({ follow: { on: true }, email: { on: true } });
  const sim = new Simulator(w.db, w.clock);
  const before = JSON.stringify([w.outbox(), w.runs(), w.db.all('SELECT * FROM contacts')]);
  let r = await sim.begin({ accountId: w.accountId, kind: 'comment', text: 'Guide!!', mediaId: w.post.id, follows: false });
  assert.equal(r.automation?.keyword, 'guide');
  assert.equal(r.waiting, 'tap');
  assert.match(r.publicReply!, /Just sent it/);
  r = await sim.say(r.id, 'Yes please');
  assert.equal(r.waiting, 'follow');
  r = await sim.say(r.id, 'I am following', true);
  assert.equal(r.waiting, 'email');
  r = await sim.say(r.id, 'jo@example.com');
  assert.equal(r.outcome, 'Finished. They have everything.');
  assert.equal(r.email, 'jo@example.com');
  assert.match((r.thread.at(-1) as any).text, /Here you go Jamie/);
  assert.equal(w.fake.calls.length, 0);
  assert.equal(JSON.stringify([w.outbox(), w.runs(), w.db.all('SELECT * FROM contacts')]), before);
});

test('says why nothing would happen', async () => {
  const w = await world();
  w.automation();
  const sim = new Simulator(w.db, w.clock);
  const r = await sim.begin({ accountId: w.accountId, kind: 'comment', text: 'lovely', mediaId: w.post.id });
  assert.equal(r.outcome, 'Nothing would happen.');
  assert.match(r.notes[0], /did not match\. It looks for "guide"/);
  const dm = await sim.begin({ accountId: w.accountId, kind: 'dm', text: 'guide' });
  assert.match(dm.notes[0], /listens for comments, not messages/);
  await assert.rejects(sim.say('gone', 'x'), /has ended/);
});

test('an automation that is not on yet can be tried by itself', async () => {
  const w = await world();
  const id = w.automation();
  w.engine.pause(id, 'paused');
  const sim = new Simulator(w.db, w.clock);
  assert.match((await sim.begin({ accountId: w.accountId, kind: 'comment', text: 'guide', mediaId: w.post.id })).notes[0], /No automation is on/);
  assert.equal((await sim.begin({ accountId: w.accountId, kind: 'comment', text: 'guide', mediaId: w.post.id, onlyAutomation: id })).waiting, 'tap');
});
