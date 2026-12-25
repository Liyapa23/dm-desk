// The part that watches, decides and sends.
//
// Three rules hold it together:
//   1. Every decision and the message it leads to are saved in one step, before anything is sent.
//   2. A message is marked "sending" before the call. If the process dies there, it is marked "unknown" and left alone.
//   3. A comment only counts if it was made after the automation was switched on (or inside the days the owner chose).
import type { Clock } from './clock.ts';
import { DAY, HOUR, MINUTE, SECOND } from './clock.ts';
import type { Db } from './db.ts';
import { IgError, type IgComment, type IgMessage, type IgProfile, type Instagram } from './instagram.ts';
import type { Log } from './log.ts';
import { deleteAutomation, getAutomation, readAutomation, rescan, switchOff } from './automations.ts';
import { addTag, erasedRecord, findPerson, getContact, setPersonId } from './people.ts';
import { Plain, type Account, type Automation, type Contact, type Mode, type Outbox, type Run } from './types.ts';
import { byteLength, fill, findEmail, isStop, isTap, matchKeyword, safeLink } from '../public/js/shared.js';

const COMMENT_LIFE = 7 * DAY - 10 * MINUTE; // Instagram's limit is 7 days
const REPLY_WINDOW = DAY - 2 * MINUTE; // Instagram's limit is 24 hours
const FOLLOW_ASKS = 3;
const SEND_GAP = 1 * SECOND;
const POSTS_WATCHED = 50;
const PAGES_PER_CHECK = 10;
/** Troubles that affect the whole account. The message goes back in the queue and the account waits. */
const ACCOUNT_WIDE = new Set(['token', 'tester', 'permission', 'rate', 'messages_off', 'offline', 'instagram_down']);
const REFUSALS = new Set(['permission', 'messages_off', 'tester']);
const floorSecond = (at: number) => Math.floor(at / 1000) * 1000; // Instagram's times have no fractions

export interface EngineOptions { db: Db; clock: Clock; log: Log; instagram: (account: Account) => Instagram | null }

export class Engine {
  private db: Db;
  private clock: Clock;
  private log: Log;
  private o: EngineOptions;
  private busy = new Map<number, Promise<void>>();
  private lastDeepLook = new Map<number, number>();
  private leaving = new Set<number>();
  private closing = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(options: EngineOptions) {
    this.o = options;
    this.db = options.db;
    this.clock = options.clock;
    this.log = options.log;
  }

  // ---------------------------------------------------------------- running

  /** Called once at start. Anything that was mid-send when we stopped may or may not have arrived. */
  recover(): number {
    return this.db.tx(() => {
      const stuck = this.db.all<Outbox>("SELECT * FROM outbox WHERE status = 'sending'");
      for (const o of stuck) this.markUnknown(o, 'DM Desk stopped while this was being sent, so we cannot tell whether it arrived. It has not been sent again.');
      return stuck.length;
    });
  }

  start(everyMs = 1000): void {
    const loop = async () => {
      if (this.closing) return;
      try { await this.tick(); } catch (error) { this.log('error', 'check failed', error); }
      if (!this.closing) this.timer = setTimeout(loop, everyMs);
    };
    this.timer = setTimeout(loop, 0);
  }

  async stop(): Promise<void> {
    this.closing = true;
    if (this.timer) clearTimeout(this.timer);
    await Promise.allSettled(this.busy.values());
  }

  /** One pass over every account. An account that is still busy from the last pass is left to finish. */
  async tick(): Promise<void> {
    await Promise.all(this.db.all<{ id: number }>('SELECT id FROM accounts').map(({ id }) => this.runAccount(id)));
  }

  runAccount(id: number): Promise<void> {
    const current = this.busy.get(id);
    if (current) return current;
    const work = this.pass(id).catch((error) => this.log('error', `account ${id} check failed`, error)).finally(() => this.busy.delete(id));
    this.busy.set(id, work);
    return work;
  }

  /** Lets a pass that is under way finish, then removes the account and everything belonging to it. */
  async forgetAccount(id: number): Promise<void> {
    this.leaving.add(id);
    try {
      await this.busy.get(id);
      this.db.run('DELETE FROM accounts WHERE id = ?', id);
    } finally {
      this.leaving.delete(id);
    }
  }

  private account(id: number): Account | undefined {
    return this.db.get<Account>('SELECT * FROM accounts WHERE id = ?', id);
  }

  stopped(): boolean {
    return this.db.setting('stopped_at') !== null;
  }

  private halted(id: number): boolean {
    return this.closing || this.leaving.has(id);
  }

  private async pass(id: number): Promise<void> {
    let account = this.account(id);
    if (!account || account.token_state === 'broken' || account.backoff_until > this.clock.now()) return;
    let looked = false;
    let clean = true;
    const steps: ((a: Account, ig: Instagram) => Promise<boolean>)[] = [
      (a, ig) => this.checkMessages(a, ig),
      (a, ig) => this.checkComments(a, ig),
      async (a, ig) => { this.handleInbox(a); await this.moveRunsOn(a, ig); return false; },
      async (a, ig) => { await this.sendQueue(a, ig); return false; },
      async (a, ig) => { await this.learnNames(a, ig); return false; },
    ];
    for (const step of steps) {
      account = this.account(id);
      if (this.halted(id) || !account || account.token_state === 'broken') return;
      // Asked for afresh each time, because the owner may have pasted a new token meanwhile.
      const ig = this.o.instagram(account);
      if (!ig) return;
      try {
        looked = (await step(account, ig)) || looked;
      } catch (error) {
        clean = false;
        if (!(error instanceof IgError)) throw error;
        this.noteTrouble(id, error);
        if (ACCOUNT_WIDE.has(error.kind)) return;
      }
    }
    if (looked) {
      this.db.run('UPDATE accounts SET last_check_at = ? WHERE id = ?', this.clock.now(), id);
      if (clean) this.db.run('UPDATE accounts SET backoff_n = 0, last_error = NULL, last_error_at = NULL WHERE id = ? AND backoff_until <= ?', id, this.clock.now());
    }
  }

  private noteTrouble(id: number, error: IgError): void {
    const account = this.account(id);
    if (!account) return;
    const now = this.clock.now();
    this.log('warn', `account ${id}`, error);
    this.db.run('UPDATE accounts SET last_error = ?, last_error_at = ? WHERE id = ?', error.plain, now, id);
    if (error.kind === 'token') {
      this.db.run("UPDATE accounts SET token_state = 'broken', token_error = ? WHERE id = ?", error.plain, id);
    } else if (ACCOUNT_WIDE.has(error.kind)) {
      const [first, most] = error.kind === 'rate' ? [MINUTE, HOUR] : ['offline', 'instagram_down'].includes(error.kind) ? [15 * SECOND, 10 * MINUTE] : [2 * MINUTE, 30 * MINUTE];
      const wait = Math.max(error.waitMs, Math.min(most, first * 2 ** Math.min(account.backoff_n, 12)));
      this.db.run('UPDATE accounts SET backoff_until = ?, backoff_n = backoff_n + 1 WHERE id = ?', now + wait, id);
    }
  }

  /** Instagram tells us how much of the allowance is used. Slow down well before it runs out. */
  noteUsage(id: number, percent: number, waitMs: number): void {
    const now = this.clock.now();
    if (percent >= 95 || waitMs > 0) {
      this.db.run('UPDATE accounts SET slow = 12, backoff_until = MAX(backoff_until, ?), last_error = ?, last_error_at = ? WHERE id = ?',
        now + Math.max(waitMs, 15 * MINUTE), 'We are close to Instagram\'s limit, so checks are paused for a while.', now, id);
    } else this.db.run('UPDATE accounts SET slow = ? WHERE id = ?', percent >= 75 ? 12 : percent >= 50 ? 4 : percent >= 25 ? 2 : 1, id);
  }

  noteCall(id: number): void {
    const hour = Math.floor(this.clock.now() / HOUR);
    this.db.run('INSERT INTO reads (account_id, hour, n) SELECT id, ?, 1 FROM accounts WHERE id = ? ON CONFLICT DO UPDATE SET n = n + 1', hour, id);
  }

  // ---------------------------------------------------------------- reading messages

  private automations(accountId: number, type: 'comment' | 'dm'): Automation[] {
    return this.db.all('SELECT * FROM automations WHERE account_id = ? AND status = ? AND effective_from IS NOT NULL ORDER BY id', accountId, 'on')
      .map(readAutomation).filter((a) => a.config.trigger.type === type);
  }

  private async checkMessages(account: Account, ig: Instagram): Promise<boolean> {
    const now = this.clock.now();
    if (now < account.next_messages_at) return false;
    const watching = this.db.get('SELECT 1 AS x FROM automations WHERE account_id = ? AND status = ?', account.id, 'on');
    // Somebody in the middle of a conversation is waiting for an answer, so look again almost at once.
    const talking = this.db.get("SELECT 1 AS x FROM runs WHERE account_id = ? AND mode = 'live' AND status = 'active' AND updated_at > ? LIMIT 1", account.id, now - 15 * MINUTE);
    this.db.run('UPDATE accounts SET next_messages_at = ? WHERE id = ?', now + (talking ? 3 : watching ? 10 : 30) * SECOND * account.slow, account.id);

    // Newest conversations come first, so stop at the first page with nothing new. Once an hour look deeper in case that order slips.
    const deep = now - (this.lastDeepLook.get(account.id) ?? 0) > HOUR;
    let after: string | null = null;
    let left = 40;
    for (let page = 0; page < 4 && left > 0; page++) {
      const { items, next } = await ig.threads(after);
      let fresh = 0;
      for (const thread of items) {
        const seen = this.db.get<{ updated_at: number }>('SELECT updated_at FROM threads WHERE account_id = ? AND id = ?', account.id, thread.id);
        if (seen && thread.at && thread.at <= seen.updated_at) continue;
        if (left-- <= 0 || this.halted(account.id)) break;
        fresh++;
        try {
          const messages = await ig.messages(thread.id, (id) => Boolean(this.db.get('SELECT 1 AS x FROM messages WHERE account_id = ? AND id = ?', account.id, id)));
          this.db.tx(() => {
            for (const message of messages.sort((a, b) => a.at - b.at)) this.takeIn(account, message);
            // A second message in the same second would not change the time, so a very recent one is looked at again.
            const at = this.clock.now() - thread.at > 5 * SECOND ? thread.at : thread.at - SECOND;
            this.db.run('INSERT INTO threads (account_id, id, updated_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET updated_at = excluded.updated_at', account.id, thread.id, at);
          });
        } catch (error) {
          if (!(error instanceof IgError) || ACCOUNT_WIDE.has(error.kind)) throw error;
          this.log('warn', 'one conversation could not be read', error);
        }
      }
      if (!next || (!deep && fresh < items.length)) break;
      after = next;
    }
    if (deep) this.lastDeepLook.set(account.id, now);
    return true;
  }

  private isUs(account: Account, id: string | null, username: string | null): boolean {
    return id === account.ig_user_id || (username !== null && username.toLowerCase() === account.username.toLowerCase());
  }

  private takeIn(account: Account, m: IgMessage): void {
    const ours = this.isUs(account, m.fromId, m.fromName);
    const who = ours ? { igsid: m.toId, username: m.toName } : { igsid: m.fromId, username: m.fromName };
    if (!m.at || (!who.igsid && !who.username)) return;
    const erased = erasedRecord(this.db, account.id, who);
    if (erased && m.at <= erased.at) return;
    const person = findPerson(this.db, this.clock.now(), account.id, who, 'message');
    if (ours && this.recogniseOurs(account, person, m)) return;
    const isNew = !ours && m.at >= floorSecond(account.connected_at);
    const { changes } = this.db.run('INSERT OR IGNORE INTO messages (account_id, id, contact_id, direction, text, attachment, created_at, processed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      account.id, m.id, person.id, ours ? 'out' : 'in', m.text, m.attachment, m.at, isNew ? 0 : 1);
    if (!changes) return;
    this.touch(person.id, ours ? 'out' : 'in', m.text || `[${m.attachment ?? 'message'}]`, m.at);
    if (isNew) this.db.run('UPDATE contacts SET unread = unread + 1 WHERE id = ?', person.id);
  }

  private touch(contactId: number, direction: 'in' | 'out', text: string, at: number): void {
    this.db.run('UPDATE contacts SET last_message_at = ?, last_preview = ?, last_direction = ? WHERE id = ? AND COALESCE(last_message_at, 0) <= ?', at, text.slice(0, 200), direction, contactId, at);
    if (direction === 'in') this.db.run('UPDATE contacts SET last_inbound_at = MAX(COALESCE(last_inbound_at, 0), ?) WHERE id = ?', at, contactId);
  }

  /** Matches a message in the thread with one we sent, including one whose sending was left unknown. */
  private recogniseOurs(account: Account, person: Contact, m: IgMessage): boolean {
    const said = (m.text ?? '').trim();
    if (this.db.get("SELECT 1 AS x FROM outbox WHERE account_id = ? AND message_id = ? AND status = 'sent'", account.id, m.id)) return true;
    const near = this.db.all<Outbox>(`SELECT * FROM outbox WHERE account_id = ? AND contact_id = ? AND mode = 'live' AND kind <> 'public_reply'
      AND status IN ('sent','unknown') AND attempted_at BETWEEN ? AND ? ORDER BY id`, account.id, person.id, m.at - 3 * MINUTE, m.at + 3 * MINUTE);
    for (const o of near) {
      if (!said || o.text.trim() !== said) continue;
      if (o.status === 'unknown') { this.delivered(o, m.id, person.igsid); return true; }
      // The id in the thread can differ from the one we were given when sending. Swap it once.
      if (this.db.run('UPDATE messages SET id = ? WHERE account_id = ? AND outbox_id = ? AND id = ?', m.id, account.id, o.id, o.message_id ?? `local-${o.id}`).changes) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- reading comments

  private async checkComments(account: Account, ig: Instagram): Promise<boolean> {
    const now = this.clock.now();
    const watching = this.stopped() ? [] : this.automations(account.id, 'comment');
    if (!watching.length) return false;
    let looked = false;

    const waiting = watching.some((a) => a.config.trigger.scope === 'next' && !a.bound_media_id);
    if (now >= account.next_posts_at) {
      await this.refreshPosts(account, ig);
      looked = true;
      // One call lists every post with its number of comments, and a changed number means a look at that post straight away.
      const every = waiting || watching.some((a) => a.config.trigger.scope === 'any') ? 10 : 60;
      this.db.run('UPDATE accounts SET next_posts_at = ? WHERE id = ?', now + every * SECOND * account.slow, account.id);
      for (const a of watching) if (a.config.trigger.scope === 'next' && !a.bound_media_id) this.bindNextPost(a);
    }

    const targets = this.targets(account.id, watching);
    const posts = [...targets.values()].filter((list) => list.some((a) => a.config.trigger.scope !== 'any')).length;
    for (const [mediaId, list] of targets) {
      if (this.halted(account.id)) break;
      this.db.run('INSERT OR IGNORE INTO media (id, account_id) VALUES (?, ?)', mediaId, account.id);
      const post = this.db.get('SELECT * FROM media WHERE account_id = ? AND id = ?', account.id, mediaId)!;
      const changed = post.comments_count !== null && post.comments_count !== post.seen_count;
      if (post.gone || (now < post.next_check_at && !changed)) continue;
      looked = true;
      try {
        await this.scanPost(account, ig, post, list, posts);
      } catch (error) {
        if (!(error instanceof IgError) || ACCOUNT_WIDE.has(error.kind)) throw error;
        this.log('warn', `post ${mediaId}`, error);
        const gone = error.kind === 'missing';
        this.db.run('UPDATE media SET next_check_at = ?, seen_count = comments_count, gone = ? WHERE account_id = ? AND id = ?', now + 10 * MINUTE, gone ? 1 : 0, account.id, mediaId);
        if (gone) for (const a of list) if (a.config.trigger.scope !== 'any') this.db.run('UPDATE automations SET note = ? WHERE id = ?', 'The post it watches is no longer on Instagram.', a.id);
      }
    }
    return looked;
  }

  async refreshPosts(account: Account, ig: Instagram): Promise<void> {
    const posts = await ig.media(POSTS_WATCHED);
    this.db.tx(() => {
      for (const p of posts) {
        this.db.run(`INSERT INTO media (id, account_id, caption, type, permalink, posted_at, comments_count) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT DO UPDATE SET caption = excluded.caption, type = excluded.type, permalink = excluded.permalink, posted_at = excluded.posted_at, comments_count = excluded.comments_count, gone = 0`,
          p.id, account.id, p.caption, p.type, p.permalink && safeLink(p.permalink), p.at, p.comments);
      }
    });
  }

  private bindNextPost(a: Automation): void {
    const post = this.db.get<{ id: string }>('SELECT id FROM media WHERE account_id = ? AND posted_at >= ? ORDER BY posted_at LIMIT 1', a.account_id, floorSecond(a.effective_from!));
    if (post) {
      a.bound_media_id = post.id;
      this.db.run('UPDATE automations SET bound_media_id = ? WHERE id = ?', post.id, a.id);
    }
  }

  private targets(accountId: number, list: Automation[]): Map<string, Automation[]> {
    const out = new Map<string, Automation[]>();
    const add = (id: string | null, a: Automation) => { if (id) out.set(id, [...(out.get(id) ?? []), a]); };
    const recent = this.db.all<{ id: string }>('SELECT id FROM media WHERE account_id = ? AND gone = 0 AND posted_at IS NOT NULL ORDER BY posted_at DESC LIMIT ?', accountId, POSTS_WATCHED);
    for (const a of list) {
      if (a.config.trigger.scope === 'post') add(a.config.trigger.mediaId, a);
      else if (a.config.trigger.scope === 'next') add(a.bound_media_id, a);
      else for (const post of recent) add(post.id, a);
    }
    return out;
  }

  private async scanPost(account: Account, ig: Instagram, post: any, list: Automation[], posts: number): Promise<void> {
    const now = this.clock.now();
    // Anything older than a month cannot be answered and is not worth reading again.
    const cutoff = Math.max(now - 30 * DAY, Math.min(...list.map((a) => floorSecond(a.effective_from!))));
    const found: IgComment[] = [];
    const isKnown = (c: IgComment) => Boolean(this.db.get('SELECT 1 AS x FROM comments WHERE account_id = ? AND id = ?', account.id, c.id));
    let budget = PAGES_PER_CHECK;

    /** Reads downwards from a place in the list. Returns where it had to stop, or null when it reached the end. */
    const read = async (from: string | null, stopAtKnown: boolean): Promise<string | null> => {
      let after = from;
      while (budget-- > 0) {
        const { items, next } = await ig.comments(post.id, after);
        found.push(...items.filter((c) => c.at >= cutoff));
        const reachedOld = items.length > 0 && items.every((c) => c.at < cutoff);
        if (!next || reachedOld || (stopAtKnown && items.length > 0 && items.every(isKnown))) return null;
        after = next;
      }
      return after;
    };

    let stoppedAt = await read(null, !post.full_scan);
    if (!stoppedAt && post.scan_cursor && budget > 0) stoppedAt = await read(post.scan_cursor, false);

    let fresh = 0;
    // Oldest first. Reversed before sorting so that comments from the same second also keep their order.
    for (const comment of found.reverse().sort((a, b) => a.at - b.at)) {
      if (!isKnown(comment)) fresh++;
      try {
        this.db.tx(() => this.takeComment(account, post.id, comment, list));
      } catch (error) {
        this.log('error', `comment ${comment.id} could not be handled`, error);
      }
    }
    const age = now - (post.posted_at ?? now);
    const lively = fresh > 0 || now - (post.last_new_at ?? 0) < HOUR;
    // A post somebody chose is watched every few seconds however old it is. Each one costs a call, so with many of them the pace eases.
    const chosen = list.some((a) => a.config.trigger.scope !== 'any');
    const pace = 5 * SECOND * Math.max(1, Math.ceil(posts / 5));
    const every = chosen ? pace : lively || age < 2 * DAY ? Math.max(pace, 10 * SECOND) : age < 7 * DAY ? 2 * MINUTE : age < 30 * DAY ? 10 * MINUTE : 30 * MINUTE;
    // full_scan is compared with what we started from, so a rescan asked for in the meantime is not lost.
    this.db.run(`UPDATE media SET next_check_at = ?, seen_count = ?, full_scan = 0, scan_cursor = ?, last_new_at = CASE WHEN ? > 0 THEN ? ELSE last_new_at END
      WHERE account_id = ? AND id = ? AND full_scan = ?`, stoppedAt ? now : now + every * account.slow, post.comments_count, stoppedAt, fresh, now, account.id, post.id, post.full_scan);
  }

  private bestMatch(list: Automation[], text: string, at: number): { automation: Automation; keyword: string } | null {
    const rank = (a: Automation) => (a.config.trigger.scope === 'any' && a.config.trigger.type === 'comment' ? 10 : 0) + ['exact', 'word', 'contains', 'any'].indexOf(a.config.trigger.match);
    for (const automation of [...list].sort((a, b) => rank(a) - rank(b) || a.id - b.id)) {
      if (at < floorSecond(automation.effective_from!)) continue;
      const keyword = matchKeyword(text, automation.config.trigger.match, automation.config.trigger.keywords);
      if (keyword !== null) return { automation, keyword };
    }
    return null;
  }

  private takeComment(account: Account, mediaId: string, c: IgComment, list: Automation[]): void {
    const now = this.clock.now();
    this.db.run('INSERT OR IGNORE INTO comments (account_id, id, media_id, created_at) VALUES (?, ?, ?, ?)', account.id, c.id, mediaId, c.at);
    if (this.isUs(account, c.fromId, c.username)) return;
    // Read the mode and the stop switch again: the owner may have changed them while we were waiting for Instagram.
    const mode = this.account(account.id)!.mode;
    if (mode !== account.mode || this.stopped()) return;
    if (this.db.get('SELECT 1 AS x FROM runs WHERE account_id = ? AND comment_id = ? AND mode = ?', account.id, c.id, mode)) return;
    const current = list.map((a) => this.db.get("SELECT * FROM automations WHERE id = ? AND status = 'on' AND effective_from IS NOT NULL", a.id)).filter((row) => row !== undefined).map(readAutomation);
    const match = this.bestMatch(current, c.text, c.at);
    if (!match) return;
    const { automation, keyword } = match;
    const who = { igsid: c.fromId, username: c.username };
    const erased = erasedRecord(this.db, account.id, who);
    if (erased && (erased.opted_out || c.at <= erased.at)) return;

    const person = findPerson(this.db, now, account.id, who, 'comment');
    this.db.run('UPDATE comments SET contact_id = ?, username = ?, text = ? WHERE account_id = ? AND id = ?', person.id, c.username, c.text, account.id, c.id);
    const skip = this.reasonToSkip(automation, person, mode) ?? (now - c.at > COMMENT_LIFE ? 'The comment was more than 7 days old by the time we saw it.' : null);
    const run = this.openRun(automation, person, mode, keyword, { comment: c.id }, skip);
    if (skip) return;

    const { config } = automation;
    if (config.opening.on) {
      this.queue(run, person, 'private_reply', 'opening', config.opening.text, { button: config.opening.button });
      this.setStep(run, 'tap');
    } else if (config.email.on && !person.email) {
      this.queue(run, person, 'private_reply', 'email', config.email.text);
      this.db.run('UPDATE runs SET email_asks = 1 WHERE id = ?', run.id);
      this.setStep(run, 'email');
    } else if (config.final.on) {
      this.queue(run, person, 'private_reply', 'final', config.final.text, { link: this.linkOf(automation) });
      this.setStep(run, 'sending');
    } else {
      this.setStep(run, 'sending');
      if (config.publicReply.on) this.queuePublic(run, person, automation);
      else this.finish(run, 'done', 'There was nothing left to send.');
    }
  }

  private reasonToSkip(a: Automation, person: Contact, mode: Mode): string | null {
    if (person.opted_out_at) return 'This person asked for messages to stop.';
    if (a.config.oncePerPerson && this.db.get('SELECT 1 AS x FROM runs WHERE person_key = ?', this.personKey(a, person, mode))) return 'This person has already had this conversation.';
    if (this.db.get("SELECT 1 AS x FROM runs WHERE automation_id = ? AND contact_id = ? AND mode = ? AND status = 'active'", a.id, person.id, mode)) return 'This person is already part way through this conversation.';
    return null;
  }

  private personKey(a: Automation, person: Contact, mode: Mode): string {
    return `${a.id}:${person.id}:${mode}`;
  }

  private openRun(a: Automation, person: Contact, mode: Mode, keyword: string, source: { comment?: string; message?: string }, skip: string | null): Run {
    const now = this.clock.now();
    const { id } = this.db.run(`INSERT INTO runs (account_id, automation_id, contact_id, mode, comment_id, message_id, person_key, keyword, step, status, note, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, a.account_id, a.id, person.id, mode, source.comment ?? null, source.message ?? null,
      !skip && a.config.oncePerPerson ? this.personKey(a, person, mode) : null, keyword, skip ? 'finished' : 'checking', skip ? 'skipped' : 'active', skip, now, now);
    const run = this.db.get<Run>('SELECT * FROM runs WHERE id = ?', id)!;
    this.event(run, 'matched');
    if (!skip) {
      this.db.run('UPDATE contacts SET automation_id = COALESCE(automation_id, ?) WHERE id = ?', a.id, person.id);
      if (a.config.tag && mode === 'live') addTag(this.db, person.id, a.config.tag);
    }
    return run;
  }

  // ---------------------------------------------------------------- answering messages

  private handleInbox(account: Account): void {
    const todo = this.db.all<{ id: string }>('SELECT id FROM messages WHERE account_id = ? AND processed = 0 ORDER BY created_at, rowid', account.id);
    for (const { id } of todo) {
      try {
        this.db.tx(() => {
          const m = this.db.get('SELECT * FROM messages WHERE account_id = ? AND id = ? AND processed = 0', account.id, id);
          if (!m) return;
          this.answer(this.account(account.id)!, m);
          this.db.run('UPDATE messages SET processed = 1 WHERE account_id = ? AND id = ?', account.id, id);
        });
      } catch (error) {
        // One message we cannot handle must not hold up everybody else.
        this.log('error', 'a message could not be handled', error);
        this.db.run('UPDATE messages SET processed = 1 WHERE account_id = ? AND id = ?', account.id, id);
        this.db.run("UPDATE contacts SET needs_you = 'Something went wrong while handling this message.' WHERE id = (SELECT contact_id FROM messages WHERE account_id = ? AND id = ?)", account.id, id);
      }
    }
  }

  /** The automation dealt with this message, so it does not wait in the inbox as unread. */
  private dealtWith(person: Contact, mode: Mode): void {
    if (mode === 'live') this.db.run('UPDATE contacts SET unread = MAX(0, unread - 1) WHERE id = ?', person.id);
  }

  private needsYou(contactId: number | null, why: string): void {
    this.db.run('UPDATE contacts SET needs_you = ? WHERE id = ?', why, contactId);
  }

  private answer(account: Account, m: any): void {
    const person = getContact(this.db, m.contact_id);
    const said: string = m.text ?? '';
    if (isStop(said)) {
      this.dealtWith(person, account.mode);
      return this.optOut(person, account.mode);
    }
    if (person.opted_out_at) return;

    const run = this.db.get<Run>("SELECT * FROM runs WHERE contact_id = ? AND mode = ? AND status = 'active' AND step IN ('tap','follow','email') ORDER BY updated_at DESC, id DESC LIMIT 1", person.id, account.mode);
    const answersRun = run !== undefined && m.created_at >= floorSecond(run.updated_at);
    const live = account.mode === 'live';
    if (this.stopped()) {
      if (answersRun && live) this.needsYou(person.id, 'Replied while everything was stopped.');
      return;
    }
    if (run && answersRun) {
      const row = this.db.get('SELECT * FROM automations WHERE id = ?', run.automation_id);
      const automation = row ? readAutomation(row) : null;
      if (!automation || automation.status !== 'on') {
        if (live) this.needsYou(person.id, 'Replied while the automation was paused.');
        return;
      }
      if (run.step === 'email') return this.answerEmail(run, person, automation, said);
      const button = run.step === 'tap' ? automation.config.opening.button : automation.config.follow.button;
      const again = automation.config.trigger.match !== 'any' && matchKeyword(said, 'exact', automation.config.trigger.keywords) !== null;
      if (isTap(said, button) || again) {
        this.event(run, 'tap');
        this.dealtWith(person, account.mode);
        return this.setStep(run, 'checking');
      }
    }
    const match = this.bestMatch(this.automations(account.id, 'dm'), said, m.created_at);
    if (!match) {
      if (answersRun && live) this.needsYou(person.id, 'Wrote something instead of tapping the button.');
      return;
    }
    const late = this.clock.now() - m.created_at > REPLY_WINDOW ? 'Their message is more than 24 hours old, so Instagram no longer allows an answer.' : null;
    const skip = this.reasonToSkip(match.automation, person, account.mode) ?? late;
    const started = this.openRun(match.automation, person, account.mode, match.keyword, { message: m.id }, skip);
    if (skip) {
      if (live) this.needsYou(person.id, skip === late ? late : 'Asked again for something they have already had.');
      return;
    }
    this.dealtWith(person, account.mode);
    // Without an opening message the run goes straight on: they have written to us, so everything else is allowed.
    if (match.automation.config.opening.on) {
      this.queue(started, person, 'dm', 'opening', match.automation.config.opening.text, { button: match.automation.config.opening.button });
      this.setStep(started, 'tap');
    }
  }

  private answerEmail(run: Run, person: Contact, automation: Automation, said: string): void {
    const email = findEmail(said);
    if (email || run.email_asks < 2 || automation.config.email.sendAnyway) this.dealtWith(person, run.mode);
    if (email) {
      this.db.run('UPDATE contacts SET email = ? WHERE id = ?', email, person.id);
      this.db.run('UPDATE runs SET email_ok = 1 WHERE id = ?', run.id);
      this.event(run, 'email');
      return this.setStep(run, 'checking');
    }
    if (run.email_asks < 2) {
      this.queue(run, person, 'dm', 'email_again', automation.config.email.againText);
      this.db.run('UPDATE runs SET email_asks = email_asks + 1 WHERE id = ?', run.id);
      return this.setStep(run, 'email');
    }
    if (automation.config.email.sendAnyway) {
      this.db.run('UPDATE runs SET email_ok = 1 WHERE id = ?', run.id);
      return this.setStep(run, 'checking');
    }
    this.finish(run, 'needs_you', 'They did not give an email address after two tries.');
    if (run.mode === 'live') this.needsYou(person.id, 'Did not give an email address after two tries.');
  }

  private optOut(person: Contact, mode: Mode): void {
    const now = this.clock.now();
    const why = 'This person asked for messages to stop.';
    this.db.run('UPDATE contacts SET opted_out_at = COALESCE(opted_out_at, ?), needs_you = NULL WHERE id = ?', now, person.id);
    this.db.run("UPDATE outbox SET status = 'cancelled', reason = ? WHERE contact_id = ? AND status = 'queued'", why, person.id);
    for (const run of this.db.all<Run>("SELECT * FROM runs WHERE contact_id = ? AND status = 'active'", person.id)) this.finish(run, 'stopped', why);
    this.db.run("INSERT INTO events (account_id, contact_id, mode, kind, at) VALUES (?, ?, ?, 'opted_out', ?)", person.account_id, person.id, mode, now);
  }

  // ---------------------------------------------------------------- moving a conversation on

  private async moveRunsOn(account: Account, ig: Instagram): Promise<void> {
    if (this.stopped()) return;
    const ready = this.db.all<Run>(`SELECT r.* FROM runs r JOIN automations a ON a.id = r.automation_id AND a.status = 'on'
      WHERE r.account_id = ? AND r.mode = ? AND r.status = 'active' AND r.step = 'checking' ORDER BY r.id LIMIT 60`, account.id, account.mode);
    for (const run of ready) {
      if (this.halted(account.id)) return;
      const person = this.db.get<Contact>('SELECT * FROM contacts WHERE id = ?', run.contact_id);
      const row = this.db.get('SELECT * FROM automations WHERE id = ?', run.automation_id);
      if (!person || !row) continue;
      const checkFollow = readAutomation(row).config.follow.on && !run.follow_ok;
      let profile: IgProfile | null = null;
      if (person.igsid && (checkFollow || !person.profile_at)) {
        try {
          profile = await ig.profile(person.igsid);
        } catch (error) {
          // Without a name or a follow answer we carry on. Trouble with the whole account waits for the next check.
          if (!(error instanceof IgError) || (ACCOUNT_WIDE.has(error.kind) && error.kind !== 'permission')) throw error;
          this.log('warn', 'a profile could not be read', error);
        }
      }
      this.db.tx(() => {
        const still = this.db.get<Run>("SELECT * FROM runs WHERE id = ? AND status = 'active' AND step = 'checking'", run.id);
        const on = this.db.get("SELECT * FROM automations WHERE id = ? AND status = 'on'", run.automation_id);
        if (!still || !on || this.stopped()) return;
        if (profile) {
          this.db.run('UPDATE contacts SET name = COALESCE(?, name), username = COALESCE(?, username), follows = COALESCE(?, follows), profile_at = ? WHERE id = ?',
            profile.name, profile.username, profile.follows === null ? null : Number(profile.follows), this.clock.now(), person.id);
        }
        this.next(still, getContact(this.db, person.id), readAutomation(on), profile?.follows ?? null);
      });
    }
  }

  /** Finds out the names of people who have written, a few at each check. Instagram only gives a name once they have. */
  private async learnNames(account: Account, ig: Instagram): Promise<void> {
    const people = this.db.all<Contact>('SELECT * FROM contacts WHERE account_id = ? AND igsid IS NOT NULL AND last_inbound_at IS NOT NULL AND profile_at IS NULL ORDER BY last_inbound_at DESC LIMIT 5', account.id);
    for (const person of people) {
      let profile: IgProfile | null = null;
      try {
        profile = await ig.profile(person.igsid!);
      } catch (error) {
        if (!(error instanceof IgError) || (ACCOUNT_WIDE.has(error.kind) && error.kind !== 'permission')) throw error;
      }
      this.db.run('UPDATE contacts SET name = COALESCE(?, name), username = COALESCE(?, username), follows = COALESCE(?, follows), profile_at = ? WHERE id = ?',
        profile?.name ?? null, profile?.username ?? null, profile?.follows == null ? null : Number(profile.follows), this.clock.now(), person.id);
    }
  }

  private next(run: Run, person: Contact, automation: Automation, follows: boolean | null): void {
    const { config } = automation;
    if (config.follow.on && !run.follow_ok) {
      if (follows === false) {
        if (run.follow_asks >= FOLLOW_ASKS) {
          this.finish(run, 'needs_you', `They tapped ${FOLLOW_ASKS} times without following.`);
          if (run.mode === 'live') this.needsYou(person.id, 'Tapped several times but is not following yet.');
          return;
        }
        this.queue(run, person, 'dm', 'follow', run.follow_asks ? config.follow.againText : config.follow.text, { button: config.follow.button });
        this.db.run('UPDATE runs SET follow_asks = follow_asks + 1 WHERE id = ?', run.id);
        return this.setStep(run, 'follow');
      }
      // If Instagram will not say, let them through. A person who did follow should not be stuck.
      this.db.run('UPDATE runs SET follow_ok = 1 WHERE id = ?', run.id);
      this.event(run, follows ? 'follow' : 'follow_unchecked');
    }
    if (config.email.on && !run.email_ok && !person.email) {
      this.queue(run, person, 'dm', 'email', config.email.text);
      this.db.run('UPDATE runs SET email_asks = 1 WHERE id = ?', run.id);
      return this.setStep(run, 'email');
    }
    if (config.final.on) {
      this.queue(run, person, 'dm', 'final', config.final.text, { link: this.linkOf(automation) });
      return this.setStep(run, 'sending');
    }
    this.finish(run, 'done', null);
    this.event(run, 'finished');
  }

  private linkOf(a: Automation) {
    const url = safeLink(a.config.final.linkUrl);
    return url ? { label: a.config.final.linkLabel, url } : null;
  }

  private setStep(run: Run, step: Run['step']): void {
    this.db.run('UPDATE runs SET step = ?, updated_at = ? WHERE id = ?', step, this.clock.now(), run.id);
  }

  private finish(run: Run, status: Run['status'], note: string | null): void {
    this.db.run("UPDATE runs SET step = 'finished', status = ?, note = ?, updated_at = ? WHERE id = ?", status, note, this.clock.now(), run.id);
  }

  private event(run: Run, kind: string): void {
    this.db.run('INSERT INTO events (account_id, automation_id, contact_id, run_id, mode, kind, at) VALUES (?, ?, ?, ?, ?, ?, ?)', run.account_id, run.automation_id, run.contact_id, run.id, run.mode, kind, this.clock.now());
  }

  // ---------------------------------------------------------------- the queue

  private queue(run: Run, person: Contact, kind: Outbox['kind'], purpose: string, template: string, extra: { button?: string; link?: { label: string; url: string } | null } = {}): void {
    this.db.run('INSERT INTO outbox (account_id, run_id, automation_id, contact_id, kind, purpose, comment_id, mode, text, button, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      run.account_id, run.id, run.automation_id, person.id, kind, purpose, kind === 'dm' ? null : run.comment_id, run.mode,
      fill(template, person), extra.button ?? null, extra.link ? JSON.stringify(extra.link) : null, this.clock.now());
  }

  private queuePublic(run: Run, person: Contact, automation: Automation): void {
    const { variants } = automation.config.publicReply;
    if (!variants.length) return;
    this.queue(run, person, 'public_reply', 'public', variants[automation.turn % variants.length]);
    this.db.run('UPDATE automations SET turn = turn + 1 WHERE id = ?', automation.id);
  }

  usage(accountId: number) {
    const now = this.clock.now();
    const count = (kind: string | null, since: number) => this.db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND mode = 'live' AND status IN ('sent','unknown','sending') AND attempted_at > ? AND (? IS NULL OR kind = ?)", accountId, since, kind, kind)!.n;
    return { private_reply: count('private_reply', now - HOUR), dm: count('dm', now - HOUR), public_reply: count('public_reply', now - HOUR), day: count(null, now - DAY) };
  }

  private overCap(account: Account, kind: Outbox['kind']): string | null {
    const used = this.usage(account.id);
    if (used.day >= account.cap_day) return 'Waiting: your daily limit is reached.';
    const cap = kind === 'private_reply' ? account.cap_private_hour : kind === 'dm' ? account.cap_dm_hour : account.cap_public_hour;
    return used[kind] >= cap ? 'Waiting: your hourly limit is reached.' : null;
  }

  private async sendQueue(start: Account, ig: Instagram): Promise<void> {
    const full = new Set<string>();
    let calls = 0;
    while (calls < 40) {
      const account = this.account(start.id);
      if (this.halted(start.id) || this.stopped() || !account || account.token_state === 'broken' || account.backoff_until > this.clock.now()) return;
      // Messages inside a conversation go first because they have a time limit.
      const o = (['dm', 'private_reply', 'public_reply'] as const).filter((kind) => !full.has(kind))
        .map((kind) => this.db.get<Outbox>("SELECT * FROM outbox WHERE account_id = ? AND status = 'queued' AND kind = ? ORDER BY id LIMIT 1", account.id, kind)).find(Boolean);
      if (!o) return;

      const blocked = this.reasonNotToSend(account, o);
      if (blocked) {
        this.db.tx(() => (blocked.cancel ? this.cancelled(o, blocked.text) : this.failed(o, blocked.text)));
        continue;
      }
      if (o.mode === 'test') {
        this.db.tx(() => this.delivered(o, null, null));
        continue;
      }
      const wait = this.overCap(account, o.kind);
      if (wait) {
        this.db.run("UPDATE outbox SET waiting = ? WHERE account_id = ? AND status = 'queued' AND kind = ?", wait, account.id, o.kind);
        full.add(o.kind);
        continue;
      }
      if (calls++ > 0) {
        await this.clock.sleep(SEND_GAP);
        // The owner may have pressed Stop, paused or switched to test during the gap, so check everything once more.
        const now = this.db.get<Outbox>("SELECT * FROM outbox WHERE id = ? AND status = 'queued'", o.id);
        const still = this.account(start.id);
        if (this.halted(start.id) || this.stopped() || !now || !still || this.reasonNotToSend(still, now)) continue;
      }
      await this.sendOne(account, ig, o);
    }
  }

  private reasonNotToSend(account: Account, o: Outbox): { text: string; cancel: boolean } | null {
    const now = this.clock.now();
    const cancel = (text: string) => ({ text, cancel: true });
    if (o.mode !== account.mode) return cancel('You switched between test and live before this went out.');
    const person = o.contact_id ? this.db.get<Contact>('SELECT * FROM contacts WHERE id = ?', o.contact_id) : undefined;
    if (!person) return cancel('This person was removed.');
    if (o.purpose !== 'manual') {
      if (person.opted_out_at) return cancel('This person asked for messages to stop.');
      if (!this.db.get("SELECT 1 AS x FROM automations WHERE id = ? AND status = 'on'", o.automation_id)) return cancel('The automation was paused before this went out.');
    }
    if (o.kind === 'dm') {
      if (!person.igsid) return { text: 'Instagram has not told us how to reach this person.', cancel: false };
      if (now - (person.last_inbound_at ?? 0) > REPLY_WINDOW) return { text: new IgError('window').plain, cancel: false };
    } else {
      const comment = this.db.get<{ created_at: number }>('SELECT created_at FROM comments WHERE account_id = ? AND id = ?', o.account_id, o.comment_id);
      if (!comment || now - comment.created_at > COMMENT_LIFE) return { text: 'The comment is more than 7 days old, so Instagram no longer allows an answer.', cancel: false };
    }
    return null;
  }

  private async sendOne(account: Account, ig: Instagram, o: Outbox): Promise<void> {
    const person = getContact(this.db, o.contact_id!);
    const link = o.link ? JSON.parse(o.link) as { label: string; url: string } : null;
    // If Instagram has refused a button in a first message, the same words go out as plain text instead.
    const plain = o.kind === 'private_reply' && account.plain_private === 1 && Boolean(o.button || link);
    const extra = !plain ? '' : link ? `\n\n${link.label}: ${link.url}` : `\n\nReply "${o.button}" and I will carry on.`;
    const text = o.text + extra;

    // Saved before the call. This is what makes a crash here safe.
    if (!this.db.run("UPDATE outbox SET status = 'sending', attempted_at = ?, tries = tries + 1, waiting = NULL WHERE id = ? AND status = 'queued'", this.clock.now(), o.id).changes) return;
    try {
      if (o.kind === 'public_reply') {
        const { id } = await ig.replyToComment(o.comment_id!, o.text);
        this.db.tx(() => this.delivered(o, id, null));
      } else {
        const to = o.kind === 'private_reply' ? { comment: o.comment_id! } : { person: person.igsid! };
        const result = await ig.send(to, plain ? { text } : { text: o.text, button: o.button, link });
        this.db.tx(() => {
          if (plain) this.db.run('UPDATE outbox SET text = ?, link = NULL, button = NULL WHERE id = ?', text, o.id);
          this.delivered({ ...o, text }, result.messageId, result.personId);
        });
      }
    } catch (error) {
      if (!(error instanceof IgError)) {
        // Our own fault after the call went out. We cannot be sure, so treat it as unknown.
        this.db.tx(() => this.markUnknown(o, new IgError('unsure').plain));
        throw error;
      }
      const requeue = "UPDATE outbox SET status = 'queued', attempted_at = NULL, tries = tries - 1, waiting = ? WHERE id = ?";
      this.db.tx(() => {
        if (error.kind === 'unsure') this.markUnknown(o, error.plain);
        // A refusal can look like an account problem and really be about one person. Give up on it after a few tries so it cannot hold up the rest.
        else if (REFUSALS.has(error.kind) && o.refusals >= 2) this.failed(o, error.plain);
        else if (ACCOUNT_WIDE.has(error.kind)) {
          this.db.run(requeue, `Waiting: ${error.plain}`, o.id);
          if (REFUSALS.has(error.kind)) this.db.run('UPDATE outbox SET refusals = refusals + 1 WHERE id = ?', o.id);
        }
        // tries above zero means the owner pressed "send again" on an unknown one, and the first had arrived after all.
        else if (error.kind === 'already_replied' && o.tries > 0) this.delivered(o, null, null);
        else if (error.kind === 'bad_request' && o.kind === 'private_reply' && (o.button || link) && !plain) {
          this.db.run('UPDATE accounts SET plain_private = 1 WHERE id = ?', account.id);
          this.db.run(requeue, null, o.id);
        } else {
          if (plain) this.db.run('UPDATE accounts SET plain_private = 0 WHERE id = ?', account.id);
          this.failed(o, error.plain);
        }
      });
      this.log('warn', `message ${o.id} (${o.kind})`, error);
      if (ACCOUNT_WIDE.has(error.kind)) throw error;
    }
  }

  private onlyPublic(runId: number): boolean {
    return !this.db.get("SELECT 1 AS x FROM outbox WHERE run_id = ? AND kind <> 'public_reply'", runId);
  }

  private delivered(o: Outbox, messageId: string | null, personId: string | null): void {
    const now = this.clock.now();
    const live = o.mode === 'live';
    this.db.run('UPDATE outbox SET status = ?, reason = NULL, waiting = NULL, message_id = ?, attempted_at = COALESCE(attempted_at, ?) WHERE id = ?', live ? 'sent' : 'would_send', messageId, now, o.id);
    let contactId = o.contact_id;
    if (live && contactId && o.kind !== 'public_reply') {
      if (personId) contactId = setPersonId(this.db, contactId, personId);
      const { at } = this.db.get<{ at: number }>('SELECT attempted_at AS at FROM outbox WHERE id = ?', o.id)!;
      this.db.run('INSERT OR IGNORE INTO messages (account_id, id, contact_id, direction, text, created_at, processed, outbox_id) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
        o.account_id, messageId ?? `local-${o.id}`, contactId, 'out', o.text, at, o.id);
      this.touch(contactId, 'out', o.text, at);
      if (o.reason) this.db.run('UPDATE contacts SET needs_you = NULL WHERE id = ? AND needs_you = ?', contactId, o.reason);
    }
    const run = o.run_id ? this.db.get<Run>('SELECT * FROM runs WHERE id = ?', o.run_id) : undefined;
    if (!run) return;
    // The public "check your messages" reply waits until the message has really gone, so it is never untrue.
    const on = this.db.get("SELECT * FROM automations WHERE id = ? AND status = 'on'", run.automation_id);
    if (o.kind === 'private_reply' && on && contactId && readAutomation(on).config.publicReply.on) this.queuePublic(run, getContact(this.db, contactId), readAutomation(on));
    if (o.purpose === 'final' || (o.purpose === 'public' && run.status === 'active' && this.onlyPublic(run.id))) {
      if (run.status === 'active') this.finish(run, 'done', null);
      this.event(run, 'finished');
    }
  }

  private failed(o: Outbox, reason: string): void {
    this.db.run("UPDATE outbox SET status = 'failed', reason = ?, waiting = NULL WHERE id = ?", reason, o.id);
    if (o.kind === 'dm' && o.mode === 'live') this.needsYou(o.contact_id, reason);
    const run = o.run_id ? this.db.get<Run>('SELECT * FROM runs WHERE id = ?', o.run_id) : undefined;
    if (!run || run.status !== 'active' || (o.kind === 'public_reply' && !this.onlyPublic(run.id))) return;
    this.finish(run, 'failed', reason);
    // Nothing reached them, so a new comment from the same person may try again.
    if (o.kind !== 'dm') this.db.run('UPDATE runs SET person_key = NULL WHERE id = ?', run.id);
  }

  private cancelled(o: Outbox, reason: string): void {
    this.db.run("UPDATE outbox SET status = 'cancelled', reason = ?, waiting = NULL WHERE id = ?", reason, o.id);
    const run = o.run_id ? this.db.get<Run>("SELECT * FROM runs WHERE id = ? AND status = 'active'", o.run_id) : undefined;
    if (!run || (o.kind === 'public_reply' && !this.onlyPublic(run.id))) return;
    this.finish(run, 'stopped', reason);
    if (o.kind !== 'dm') this.db.run('UPDATE runs SET person_key = NULL WHERE id = ?', run.id);
    else if (o.mode === 'live') this.needsYou(o.contact_id, 'Is waiting for an answer that was stopped.');
  }

  private markUnknown(o: Outbox, reason: string): void {
    this.db.run("UPDATE outbox SET status = 'unknown', reason = ?, waiting = NULL WHERE id = ?", reason, o.id);
    if (o.kind !== 'public_reply') this.needsYou(o.contact_id, reason);
  }

  /** Drops everything waiting to go out, so nothing old is released later in a burst. */
  private dropQueue(accountId: number | null, automationId: number | null, reason: string): void {
    const scope = [accountId, accountId, automationId, automationId];
    for (const o of this.db.all<Outbox>("SELECT * FROM outbox WHERE status = 'queued' AND (? IS NULL OR account_id = ?) AND (? IS NULL OR automation_id = ?)", ...scope)) this.cancelled(o, reason);
    for (const run of this.db.all<Run>("SELECT * FROM runs WHERE status = 'active' AND step = 'checking' AND (? IS NULL OR account_id = ?) AND (? IS NULL OR automation_id = ?)", ...scope)) {
      this.finish(run, 'stopped', reason);
      if (run.mode === 'live') this.needsYou(run.contact_id, 'Is waiting for an answer that was stopped.');
    }
  }

  // ---------------------------------------------------------------- the owner's switches

  setMode(accountId: number, mode: Mode): void {
    const now = this.clock.now();
    this.db.tx(() => {
      this.db.run('UPDATE accounts SET mode = ? WHERE id = ?', mode, accountId);
      this.dropQueue(accountId, null, 'You switched between test and live before this went out.');
      this.db.run("UPDATE automations SET effective_from = ? WHERE account_id = ? AND status = 'on'", now, accountId);
      rescan(this.db, accountId);
    });
  }

  pause(automationId: number, status: 'paused' | 'archived'): void {
    this.db.tx(() => {
      switchOff(this.db, this.clock.now(), automationId, status);
      this.dropQueue(null, automationId, 'The automation was paused before this went out.');
    });
  }

  remove(automationId: number): void {
    this.db.tx(() => {
      this.dropQueue(null, automationId, 'The automation was deleted before this went out.');
      deleteAutomation(this.db, automationId);
    });
  }

  stopEverything(): void {
    this.db.tx(() => {
      this.db.set('stopped_at', String(this.clock.now()));
      this.dropQueue(null, null, 'You pressed Stop before this went out.');
    });
  }

  startAgain(): void {
    const now = this.clock.now();
    this.db.tx(() => {
      this.db.run("DELETE FROM settings WHERE key = 'stopped_at'");
      this.db.run("UPDATE automations SET effective_from = ? WHERE status = 'on'", now);
      for (const { id } of this.db.all<{ id: number }>('SELECT id FROM accounts')) rescan(this.db, id);
    });
  }

  /** How many comments from the last few days would be answered if the owner includes them. Reads only. */
  async countEarlier(automationId: number, days: number): Promise<{ comments: number; people: number; posts: number; complete: boolean }> {
    const a = getAutomation(this.db, automationId);
    const account = this.account(a.account_id)!;
    const ig = account.token_state === 'ok' ? this.o.instagram(account) : null;
    if (!ig) throw new Plain('This account needs a new token first.');
    const since = this.clock.now() - days * DAY;
    const posts = a.config.trigger.scope === 'post' && a.config.trigger.mediaId ? [a.config.trigger.mediaId] : [];
    if (a.config.trigger.scope === 'any') {
      await this.refreshPosts(account, ig);
      posts.push(...this.db.all<{ id: string }>('SELECT id FROM media WHERE account_id = ? AND gone = 0 AND comments_count IS NOT 0 ORDER BY posted_at DESC LIMIT ?', account.id, POSTS_WATCHED).map((p) => p.id));
    }
    const people = new Set<string>();
    let comments = 0;
    let complete = true;
    for (const post of posts) {
      let after: string | null = null;
      for (let page = 0; ; page++) {
        if (page === 20) { complete = false; break; }
        const { items, next } = await ig.comments(post, after);
        for (const c of items) {
          if (c.at < since || this.isUs(account, c.fromId, c.username)) continue;
          if (matchKeyword(c.text, a.config.trigger.match, a.config.trigger.keywords) === null) continue;
          if (this.db.get('SELECT 1 AS x FROM runs WHERE account_id = ? AND comment_id = ? AND mode = ?', account.id, c.id, account.mode)) continue;
          comments++;
          people.add(c.fromId ?? c.username ?? c.id);
        }
        if (!next || (items.length && items.every((c) => c.at < since))) break;
        after = next;
      }
    }
    return { comments, people: a.config.oncePerPerson ? people.size : comments, posts: posts.length, complete };
  }

  /** A reply typed by the owner. Throws a plain reason if Instagram would not allow it. */
  manualReply(contactId: number, text: string, clientKey: string): number {
    const now = this.clock.now();
    const person = getContact(this.db, contactId);
    const before = this.db.get<{ id: number }>('SELECT id FROM outbox WHERE client_key = ? AND contact_id = ?', clientKey, contactId);
    if (before) return before.id;
    const clean = text.replace(/\r\n?/g, '\n').trim();
    if (!clean) throw new Plain('Write something first.');
    if (byteLength(clean) > 1000) throw new Plain('That is too long. Instagram allows about 1,000 characters, fewer with emoji.');
    const why = this.whyNoReply(this.account(person.account_id)!, person);
    if (why) throw new Plain(why, 409);
    return this.db.tx(() => {
      const { id } = this.db.run("INSERT INTO outbox (account_id, contact_id, kind, purpose, mode, text, created_at, client_key) VALUES (?, ?, 'dm', 'manual', 'live', ?, ?, ?)", person.account_id, person.id, clean, now, clientKey);
      this.db.run('UPDATE contacts SET unread = 0, needs_you = NULL WHERE id = ?', person.id);
      return id;
    });
  }

  whyNoReply(account: Account, person: Contact): string | null {
    if (account.token_state === 'broken') return 'This account needs a new token before it can send.';
    if (this.stopped()) return 'Everything is stopped. Press Start again first.';
    if (account.mode === 'test') return 'This account is in test mode, so nothing can be sent. Switch it to live in Settings.';
    if (!person.last_inbound_at) return 'They have not written to you yet. Instagram only allows a message after they do.';
    if (this.clock.now() - person.last_inbound_at > REPLY_WINDOW) return 'Their last message was more than 24 hours ago. Instagram does not allow a reply until they write again.';
    if (!person.igsid) return 'Instagram has not told us how to reach this person.';
    return null;
  }

  /** The owner looked in the Instagram app and tells us what happened to a message we were unsure about. */
  resolveUnknown(outboxId: number, what: 'arrived' | 'again'): void {
    this.db.tx(() => {
      const o = this.db.get<Outbox>("SELECT * FROM outbox WHERE id = ? AND status = 'unknown'", outboxId);
      if (!o) throw new Plain('That message has already been sorted out.', 409);
      if (what === 'arrived') this.delivered(o, null, null);
      else {
        if (this.stopped() || this.account(o.account_id)!.mode !== 'live') throw new Plain('This account is not sending right now, so it cannot be sent again.', 409);
        this.db.run("UPDATE outbox SET status = 'queued', reason = NULL, attempted_at = NULL WHERE id = ?", o.id);
      }
      if (o.contact_id) this.db.run('UPDATE contacts SET needs_you = NULL WHERE id = ?', o.contact_id);
    });
  }
}
