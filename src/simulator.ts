// The simulator runs the real engine on a throwaway database in memory, with a pretend Instagram that has no network at all.
// So what it shows is what the live app would do, not a second version of the rules.
import { randomUUID } from 'node:crypto';
import type { Clock } from './clock.ts';
import { DAY, SECOND } from './clock.ts';
import { Db } from './db.ts';
import { Engine } from './engine.ts';
import { IgError, type IgComment, type IgMedia, type IgMessage, type Instagram, type Outgoing, type Recipient } from './instagram.ts';
import { quietLog } from './log.ts';
import { problems, readAutomation } from './automations.ts';
import { Plain, type Account } from './types.ts';
import { matchKeyword } from '../public/js/shared.js';

const YOU = 'simulated';

class PretendInstagram implements Instagram {
  comment: IgComment | null = null;
  commentOn = '';
  inbox: IgMessage[] = [];
  posts: IgMedia[] = [];
  follows = true;
  name = 'Jamie Okafor';
  username = 'jamie.okafor';
  now: () => number;
  constructor(now: () => number) { this.now = now; }
  async accounts() { return []; }
  async media() { return this.posts; }
  async comments(mediaId: string) { return { items: this.comment && mediaId === this.commentOn ? [this.comment] : [], next: null }; }
  async threads() { return { items: this.inbox.length ? [{ id: 't', at: this.now() }] : [], next: null }; }
  async messages(_: string, known: (id: string) => boolean) { return this.inbox.filter((m) => !known(m.id)); }
  async profile() {
    if (!this.inbox.length) throw new IgError('consent');
    return { name: this.name, username: this.username, follows: this.follows };
  }
  async replyToComment() { return { id: randomUUID() }; }
  async send(_to: Recipient, _message: Outgoing) { return { messageId: randomUUID(), personId: YOU }; }
}

interface Simulation { db: Db; engine: Engine; ig: PretendInstagram; clock: { t: number } & Clock; used: number; kind: 'comment' | 'dm'; text: string; mediaId: string; notes: string[] }

export interface SimulationInput { accountId: number; kind: 'comment' | 'dm'; text: string; mediaId?: string | null; follows?: boolean; onlyAutomation?: number | null }

export class Simulator {
  private real: Db;
  private clock: Clock;
  private open = new Map<string, Simulation>();

  constructor(real: Db, clock: Clock) {
    this.real = real;
    this.clock = clock;
  }

  async begin(input: SimulationInput) {
    const account = this.real.get<Account>('SELECT * FROM accounts WHERE id = ?', input.accountId);
    if (!account) throw new Plain('Choose an account first.');
    const text = String(input.text ?? '').slice(0, 2200);
    if (!text.trim()) throw new Plain('Type a comment or a message first.');
    const time = { t: this.clock.now() };
    const clock = { ...time, now() { return this.t; }, async sleep(ms: number) { this.t += ms; } } as Simulation['clock'];
    const db = new Db(':memory:');
    const ig = new PretendInstagram(() => clock.now());
    ig.follows = input.follows !== false;

    const { id: accountId } = db.run("INSERT INTO accounts (id, ig_user_id, username, mode, connected_at, token_saved_at) VALUES (?, ?, ?, 'live', ?, 0)",
      account.id, account.ig_user_id, account.username, clock.now());
    const notes: string[] = [];
    const posts = this.real.all('SELECT id, caption, type, permalink, posted_at FROM media WHERE account_id = ? AND gone = 0 ORDER BY posted_at DESC LIMIT 50', account.id);
    const list = this.real.all("SELECT * FROM automations WHERE account_id = ? AND status <> 'archived' ORDER BY id", account.id).map(readAutomation)
      .filter((a) => (input.onlyAutomation ? a.id === input.onlyAutomation : a.status === 'on'));
    const mediaId = input.mediaId || list.find((a) => a.config.trigger.mediaId)?.config.trigger.mediaId || posts[0]?.id || '1';
    ig.posts = posts.map((p) => ({ id: p.id, caption: p.caption, type: p.type, permalink: p.permalink, at: p.posted_at, comments: null }));
    if (!ig.posts.some((p) => p.id === mediaId)) ig.posts.push({ id: mediaId, caption: null, type: null, permalink: null, at: clock.now() - DAY, comments: null });

    for (const a of list) {
      const wrong = problems(a.config);
      if (wrong.length) { notes.push(`"${a.name}" is not finished: ${wrong[0].text}`); continue; }
      const bound = a.config.trigger.scope === 'next' ? a.bound_media_id ?? mediaId : null; // a "next post" that has not come yet is tried on the chosen post
      db.run("INSERT INTO automations (id, account_id, name, status, config, effective_from, bound_media_id, turn, created_at, updated_at) VALUES (?, ?, ?, 'on', ?, ?, ?, ?, 0, 0)",
        a.id, accountId, a.name, JSON.stringify(a.config), clock.now(), bound, a.turn);
      if (input.kind !== a.config.trigger.type) notes.push(`"${a.name}" listens for ${a.config.trigger.type === 'dm' ? 'messages' : 'comments'}, not ${input.kind === 'dm' ? 'messages' : 'comments'}.`);
      else if (matchKeyword(text, a.config.trigger.match, a.config.trigger.keywords) === null) notes.push(`"${a.name}" did not match. It looks for ${a.config.trigger.keywords.map((k) => `"${k}"`).join(', ')}.`);
      else if (input.kind === 'comment' && ![a.config.trigger.mediaId, bound].includes(mediaId) && a.config.trigger.scope !== 'any') notes.push(`"${a.name}" matched the words but watches a different post.`);
    }
    if (!list.length) notes.push('No automation is on for this account.');

    const engine = new Engine({ db, clock, log: quietLog, instagram: () => ig });
    const sim: Simulation = { db, engine, ig, clock, used: this.clock.now(), kind: input.kind, text, mediaId, notes };
    clock.t += SECOND;
    if (input.kind === 'comment') {
      ig.commentOn = mediaId;
      ig.comment = { id: 'c1', text, at: clock.now(), username: ig.username, fromId: YOU };
    } else this.addMessage(sim, text);
    const id = randomUUID();
    for (const [key, old] of this.open) if (this.open.size >= 12 || this.clock.now() - old.used > 3_600_000) { old.db.close(); this.open.delete(key); }
    this.open.set(id, sim);
    await this.run(sim);
    return this.view(id, sim);
  }

  /** Continues as the pretend person: a typed reply or a tap. */
  async say(id: string, text: string, follows?: boolean) {
    const sim = this.open.get(id);
    if (!sim) throw new Plain('This try-out has ended. Start a new one.', 404);
    if (typeof follows === 'boolean') sim.ig.follows = follows;
    if (!String(text ?? '').trim()) throw new Plain('Type a reply first.');
    sim.used = this.clock.now();
    this.addMessage(sim, String(text).slice(0, 2200));
    await this.run(sim);
    return this.view(id, sim);
  }

  private addMessage(sim: Simulation, text: string): void {
    sim.ig.inbox.push({ id: `i${sim.ig.inbox.length}`, at: sim.clock.now(), fromId: YOU, fromName: sim.ig.username, toId: null, toName: null, text, attachment: null });
  }

  private async run(sim: Simulation): Promise<void> {
    sim.clock.t += 60 * SECOND;
    await sim.engine.tick();
    sim.clock.t += SECOND;
  }

  private view(id: string, sim: Simulation) {
    const sent = sim.db.all('SELECT kind, text, button, link, status, reason, attempted_at AS at FROM outbox ORDER BY id').map((o): Record<string, any> => ({ ...o, link: o.link ? JSON.parse(o.link) : null }));
    const run = sim.db.get('SELECT r.status, r.step, r.note, r.keyword, a.name, a.id AS automation_id FROM runs r JOIN automations a ON a.id = r.automation_id ORDER BY r.id DESC LIMIT 1');
    const person = sim.db.get('SELECT email, needs_you, opted_out_at FROM contacts LIMIT 1');
    const thread = [
      ...sent.filter((o) => o.kind !== 'public_reply').map((o) => ({ from: 'us', ...o })),
      ...sim.ig.inbox.map((m) => ({ from: 'them', text: m.text, at: m.at })),
    ].sort((a: any, b: any) => (a.at ?? 0) - (b.at ?? 0));
    const waits: Record<string, string> = { tap: 'Waiting for them to tap or reply.', follow: 'Waiting for them to follow and tap.', email: 'Waiting for their email address.' };
    const outcome = person?.opted_out_at ? 'They asked to stop, so nothing automatic will be sent to them again.'
      : !run ? 'Nothing would happen.'
        : person?.needs_you ? `Left for you: ${person.needs_you}`
          : run.status === 'done' ? 'Finished. They have everything.'
            : run.status === 'active' ? waits[run.step] ?? 'Working on it.' : run.note ?? 'Stopped.';
    return {
      id, kind: sim.kind, text: sim.text, mediaId: sim.mediaId, automation: run ? { id: run.automation_id, name: run.name, keyword: run.keyword } : null, outcome, waiting: run?.status === 'active' ? run.step : null,
      notes: run ? [] : sim.notes, publicReply: sent.find((o) => o.kind === 'public_reply')?.text ?? null, thread, email: person?.email ?? null, follows: sim.ig.follows, username: sim.ig.username,
    };
  }
}
