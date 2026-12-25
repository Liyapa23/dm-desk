import type { Db } from './db.ts';
import { Plain, type Automation, type AutomationConfig, type Mode } from './types.ts';
import { LIMITS, blankConfig, byteLength, fill, normalise, safeLink } from '../public/js/shared.js';

const PLACEHOLDER_ROOM = 40; // names are filled in later, so leave space for one
const str = (v: unknown, max = 4000) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').slice(0, max).trim() : '');
const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

/** Keeps only the fields we know, with the right types. It does not judge whether the automation is complete. */
export function tidyConfig(input: any): AutomationConfig {
  const type = pick(input?.trigger?.type, ['comment', 'dm'] as const, 'comment');
  const base = blankConfig(type) as AutomationConfig;
  const list = (v: unknown, max: number, len: number) => [...new Set((Array.isArray(v) ? v : []).map((k) => str(k, len)).filter(Boolean))].slice(0, max);
  const t = input?.trigger ?? {};
  return {
    trigger: {
      type,
      scope: pick(t.scope, ['post', 'any', 'next'] as const, 'post'),
      mediaId: typeof t.mediaId === 'string' && /^\d{1,40}$/.test(t.mediaId) ? t.mediaId : null,
      match: pick(t.match, ['word', 'contains', 'exact', 'any'] as const, 'word'),
      keywords: list(t.keywords, LIMITS.keywords, 80),
    },
    publicReply: { on: type === 'comment' && input?.publicReply?.on === true, variants: list(input?.publicReply?.variants ?? base.publicReply.variants, LIMITS.variants, 1000) },
    opening: { on: input?.opening?.on === true, text: str(input?.opening?.text ?? base.opening.text), button: str(input?.opening?.button ?? base.opening.button, 80) },
    follow: {
      on: input?.follow?.on === true, text: str(input?.follow?.text ?? base.follow.text),
      againText: str(input?.follow?.againText ?? base.follow.againText), button: str(input?.follow?.button ?? base.follow.button, 80),
    },
    email: {
      on: input?.email?.on === true, text: str(input?.email?.text ?? base.email.text),
      againText: str(input?.email?.againText ?? base.email.againText), sendAnyway: input?.email?.sendAnyway !== false,
    },
    final: {
      on: input?.final?.on === true, text: str(input?.final?.text ?? base.final.text),
      linkLabel: str(input?.final?.linkLabel ?? base.final.linkLabel, 80), linkUrl: str(input?.final?.linkUrl, 2100),
    },
    oncePerPerson: input?.oncePerPerson !== false,
    tag: str(input?.tag, 40),
  };
}

/** Everything that must be fixed before an automation may be switched on. Each entry names the field so the editor can point at it. */
export function problems(c: AutomationConfig): { field: string; text: string }[] {
  const out: { field: string; text: string }[] = [];
  const add = (field: string, text: string) => out.push({ field, text });
  const message = (field: string, name: string, text: string, max = LIMITS.textBytes) => {
    if (!text) return add(field, `Write the ${name}.`);
    if (!fill(text, {}).trim()) return add(field, `Add some words to the ${name}. It would be empty when we do not know the person's name.`);
    const room = /\{(first_name|username)\}/.test(text) ? PLACEHOLDER_ROOM : 0;
    if (byteLength(text) + room > LIMITS.textBytes) add(field, `The ${name} is too long. Instagram allows about 1,000 characters, fewer with emoji.`);
    else if ([...text].length + room > max) add(field, `The ${name} is too long for a message with a link button. Keep it under ${max - room} characters.`);
  };
  const label = (field: string, name: string, text: string) => {
    if (!text) add(field, `Write the ${name}.`);
    else if ([...text].length > LIMITS.labelChars) add(field, `The ${name} is too long. Instagram cuts it off after ${LIMITS.labelChars} characters.`);
  };

  if (c.trigger.type === 'comment' && c.trigger.scope === 'post' && !c.trigger.mediaId) add('post', 'Choose which post to watch.');
  if (c.trigger.type === 'dm' && c.trigger.match === 'any') add('match', 'A message automation needs a keyword, otherwise it would answer every message.');
  if (c.trigger.match !== 'any' && !c.trigger.keywords.length) add('keywords', 'Add at least one keyword.');
  if (c.trigger.match === 'contains' && c.trigger.keywords.some((k) => normalise(k).length === 1)) add('keywords', 'A one letter keyword with "contains" would match nearly every comment.');

  if (![c.publicReply, c.opening, c.follow, c.email, c.final].some((a) => a.on)) add('actions', 'Switch on at least one thing for it to do.');
  if (c.publicReply.on) {
    if (!c.publicReply.variants.length) add('public', 'Write at least one public reply.');
    if (c.publicReply.variants.some((v) => [...v].length > LIMITS.commentChars)) add('public', `Keep each public reply under ${LIMITS.commentChars} characters.`);
  }
  if (c.opening.on) { message('opening', 'opening message', c.opening.text); label('opening', 'tap label', c.opening.button); }
  if (c.follow.on) {
    if (c.trigger.type === 'comment' && !c.opening.on) add('opening', 'The follow check needs the opening message, because Instagram only tells us who follows you after they reply.');
    message('follow', 'follow message', c.follow.text); message('follow', 'second follow message', c.follow.againText); label('follow', 'follow tap label', c.follow.button);
  }
  if (c.email.on) { message('email', 'email question', c.email.text); message('email', 'second email question', c.email.againText); }
  if (c.opening.on && !c.follow.on && !c.email.on && !c.final.on) add('final', 'The opening message asks people to tap, so there must be something after it. Switch on the final message.');
  if (c.follow.on && !c.email.on && !c.final.on) add('final', 'After the follow check there must be something to send. Switch on the final message.');
  if (c.final.on) {
    const link = Boolean(c.final.linkUrl);
    message('final', 'final message', c.final.text, link ? LIMITS.buttonTextChars : LIMITS.textBytes);
    if (link) {
      if (!safeLink(c.final.linkUrl)) add('link', 'That link does not look right. It should start with https://');
      label('link', 'button label', c.final.linkLabel);
    }
  }
  return out;
}

export function readAutomation(row: any): Automation {
  return { ...row, config: JSON.parse(row.config) };
}

export function getAutomation(db: Db, id: number): Automation {
  const row = db.get('SELECT * FROM automations WHERE id = ?', id);
  if (!row) throw new Plain('That automation no longer exists.', 404);
  return readAutomation(row);
}

export function createAutomation(db: Db, now: number, accountId: number, name: string, config: unknown): number {
  if (!db.get('SELECT 1 AS x FROM accounts WHERE id = ?', accountId)) throw new Plain('Choose an account first.');
  return db.run('INSERT INTO automations (account_id, name, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    accountId, str(name, 80) || 'Untitled', JSON.stringify(tidyConfig(config)), now, now).id;
}

/**
 * Saves an edit. If what it listens for changes while it is on, it starts afresh from this moment,
 * so widening a keyword can never sweep up comments people left earlier.
 */
export function updateAutomation(db: Db, now: number, id: number, name: string, input: unknown): Automation {
  const current = getAutomation(db, id);
  const config = tidyConfig(input);
  if (current.status === 'on') {
    const wrong = problems(config);
    if (wrong.length) throw new Plain(`${wrong[0].text} Pause the automation first if you want to save unfinished changes.`);
  }
  const moved = JSON.stringify(config.trigger) !== JSON.stringify(current.config.trigger);
  db.tx(() => {
    db.run('UPDATE automations SET name = ?, config = ?, updated_at = ? WHERE id = ?', str(name, 80) || 'Untitled', JSON.stringify(config), now, id);
    if (moved) db.run('UPDATE automations SET bound_media_id = NULL, note = NULL, effective_from = CASE WHEN status = ? THEN ? ELSE NULL END WHERE id = ?', 'on', now, id);
    if (moved && current.status === 'on') rescan(db, current.account_id);
  });
  return getAutomation(db, id);
}

/** Makes the next check read each post from the top again instead of stopping at comments it has seen. */
export function rescan(db: Db, accountId: number): void {
  db.run('UPDATE media SET full_scan = 1, scan_cursor = NULL, next_check_at = 0 WHERE account_id = ?', accountId);
  db.run('UPDATE accounts SET next_posts_at = 0 WHERE id = ?', accountId);
}

export function switchOn(db: Db, now: number, id: number, days: number): Automation {
  const a = getAutomation(db, id);
  if (a.status === 'archived') throw new Plain('Take it out of the archive first.');
  if (a.status === 'on') throw new Plain('This automation is already on.');
  const wrong = problems(a.config);
  if (wrong.length) throw new Plain(wrong[0].text);
  if (!Number.isInteger(days) || days < 0 || days > 7) throw new Plain('You can go back at most 7 days.');
  const past = days > 0 && a.config.trigger.type === 'comment' && a.config.trigger.scope !== 'next';
  db.tx(() => {
    db.run("UPDATE automations SET status = 'on', effective_from = ?, bound_media_id = NULL, note = NULL, updated_at = ? WHERE id = ?", past ? now - days * 86_400_000 : now, now, id);
    rescan(db, a.account_id);
  });
  return getAutomation(db, id);
}

/** Marks it as off. The engine drops anything still waiting to go out. */
export function switchOff(db: Db, now: number, id: number, status: 'paused' | 'archived'): void {
  getAutomation(db, id);
  db.run('UPDATE automations SET status = ?, effective_from = NULL, updated_at = ? WHERE id = ?', status, now, id);
}

export function deleteAutomation(db: Db, id: number): void {
  getAutomation(db, id);
  // Runs stay, so the same comments are never answered again by another automation.
  db.run("UPDATE runs SET status = 'stopped', step = 'finished', note = 'The automation was deleted.' WHERE automation_id = ? AND status = 'active'", id);
  db.run('UPDATE runs SET person_key = NULL WHERE automation_id = ?', id);
  db.run('DELETE FROM automations WHERE id = ?', id);
}

export function results(db: Db, id: number, mode: Mode) {
  const counts = Object.fromEntries(db.all<{ kind: string; n: number }>(
    'SELECT kind, COUNT(DISTINCT run_id) AS n FROM events WHERE automation_id = ? AND mode = ? GROUP BY kind', id, mode).map((r) => [r.kind, r.n]));
  const sent = mode === 'live' ? 'sent' : 'would_send';
  const messages = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE automation_id = ? AND mode = ? AND kind IN ('dm','private_reply') AND status = ?", id, mode, sent)!.n;
  const replies = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE automation_id = ? AND mode = ? AND kind = 'public_reply' AND status = ?", id, mode, sent)!.n;
  const failures = db.all<{ reason: string; n: number; last: number }>(
    `SELECT COALESCE(reason, 'No reason was given.') AS reason, COUNT(*) AS n, MAX(COALESCE(attempted_at, created_at)) AS last
     FROM outbox WHERE automation_id = ? AND mode = ? AND status IN ('failed','unknown') GROUP BY reason ORDER BY n DESC`, id, mode);
  const skipped = db.all<{ reason: string; n: number }>(
    "SELECT COALESCE(note, 'Skipped.') AS reason, COUNT(*) AS n FROM runs WHERE automation_id = ? AND mode = ? AND status = 'skipped' GROUP BY note ORDER BY n DESC", id, mode);
  const waiting = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE automation_id = ? AND mode = ? AND status = 'queued'", id, mode)!.n;
  return {
    mode, matched: counts.matched ?? 0, messages, publicReplies: replies, taps: counts.tap ?? 0, follows: counts.follow ?? 0,
    followUnchecked: counts.follow_unchecked ?? 0, emails: counts.email ?? 0, finished: counts.finished ?? 0,
    failed: failures.reduce((n, f) => n + f.n, 0), failures, skipped, waiting,
  };
}
