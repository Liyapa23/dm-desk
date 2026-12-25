import type { Clock } from './clock.ts';
import { HOUR } from './clock.ts';
import type { Db } from './db.ts';
import type { Engine } from './engine.ts';
import { IgError, type Instagram } from './instagram.ts';
import { guardSecret } from './log.ts';
import type { TokenStore } from './secrets.ts';
import { Plain, type Account } from './types.ts';

export interface AccountTools { db: Db; clock: Clock; tokens: TokenStore; connect: (token: string) => Instagram; engine: Engine }

/**
 * Checks a pasted token with Instagram and saves every account it covers. New accounts always start in test mode.
 * With "expected", the token is a replacement: it must cover that account, and accounts we do not know yet are left out.
 */
export async function connectAccount(t: AccountTools, pasted: unknown, expected: number | null): Promise<number[]> {
  const token = typeof pasted === 'string' ? pasted.replace(/\s+/g, '') : '';
  guardSecret(token);
  if (!/^[A-Za-z0-9_-]{20,8000}$/.test(token)) throw new Plain('That does not look like an Instagram token. Copy the whole thing from Meta\'s page and paste it again.');
  let covered;
  try {
    covered = await t.connect(token).accounts();
  } catch (error) {
    if (!(error instanceof IgError)) throw error;
    throw new Plain(error.kind === 'token' ? 'Instagram did not accept that token. Generate a new one and paste the whole thing.' : error.plain);
  }
  if (!covered.length) throw new Plain('That token works, but no Instagram account was shared with it. Generate it again and choose the account when Meta asks which ones to share.');
  const known = (igId: string) => t.db.get<Account>('SELECT * FROM accounts WHERE ig_user_id = ?', igId);
  if (expected !== null && !covered.some((c) => known(c.id)?.id === expected)) {
    throw new Plain(`That token belongs to ${covered.map((c) => `@${c.username}`).join(', ')}, which is a different account.`);
  }
  const now = t.clock.now();
  const ids: number[] = [];
  for (const { id, username, name } of covered) {
    const before = known(id);
    if (!before && expected !== null) continue;
    t.tokens.set(id, token);
    if (before) {
      t.db.run(`UPDATE accounts SET username = ?, name = ?, token_state = 'ok', token_error = NULL, token_saved_at = ?,
        backoff_until = 0, backoff_n = 0, last_error = NULL, last_error_at = NULL, next_messages_at = 0 WHERE id = ?`, username, name, now, before.id);
      ids.push(before.id);
    } else ids.push(t.db.run('INSERT INTO accounts (ig_user_id, username, name, connected_at, token_saved_at) VALUES (?, ?, ?, ?, ?)', id, username, name, now, now).id);
  }
  return ids;
}

export async function removeAccount(t: AccountTools, id: number): Promise<void> {
  const account = t.db.get<Account>('SELECT * FROM accounts WHERE id = ?', id);
  if (!account) throw new Plain('That account is already gone.', 404);
  await t.engine.forgetAccount(id);
  t.tokens.remove(account.ig_user_id);
}

const CAPS = {
  cap_private_hour: [1, 700, 'First messages an hour'], cap_dm_hour: [1, 2000, 'Messages an hour'],
  cap_public_hour: [1, 300, 'Public replies an hour'], cap_day: [1, 10_000, 'Everything in a day'],
} as const;

export function setCaps(db: Db, id: number, input: any): void {
  for (const [column, [low, high, label]] of Object.entries(CAPS)) {
    const value = input?.[column];
    if (!Number.isInteger(value) || value < low || value > high) throw new Plain(`${label} must be a whole number from ${low} to ${high.toLocaleString('en-GB')}.`);
  }
  db.run('UPDATE accounts SET cap_private_hour = ?, cap_dm_hour = ?, cap_public_hour = ?, cap_day = ? WHERE id = ?', input.cap_private_hour, input.cap_dm_hour, input.cap_public_hour, input.cap_day, id);
}

/** What the page may know about an account. Built field by field so a new column can never leak by accident. */
export function describeAccount(db: Db, engine: Engine, clock: Clock, a: Account) {
  const now = clock.now();
  const used = engine.usage(a.id);
  return {
    id: a.id, username: a.username, name: a.name, mode: a.mode, connectedAt: a.connected_at,
    token: { state: a.token_state, problem: a.token_error, savedAt: a.token_saved_at },
    lastCheck: a.last_check_at,
    nextCheck: a.token_state === 'broken' ? null : Math.max(a.next_messages_at, a.backoff_until, now),
    waitingUntil: a.backoff_until > now ? a.backoff_until : null, slow: a.slow > 1,
    lastError: a.last_error, lastErrorAt: a.last_error_at,
    caps: { cap_private_hour: a.cap_private_hour, cap_dm_hour: a.cap_dm_hour, cap_public_hour: a.cap_public_hour, cap_day: a.cap_day },
    used: { private: used.private_reply, dm: used.dm, public: used.public_reply, day: used.day },
    callsThisHour: db.get<{ n: number }>('SELECT n FROM reads WHERE account_id = ? AND hour = ?', a.id, Math.floor(now / HOUR))?.n ?? 0,
    queued: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND status = 'queued'", a.id)!.n,
    on: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automations WHERE account_id = ? AND status = 'on'", a.id)!.n,
  };
}
