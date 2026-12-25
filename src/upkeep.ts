import { existsSync, readdirSync, renameSync, rmSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import type { Clock } from './clock.ts';
import { DAY, HOUR } from './clock.ts';
import type { Db } from './db.ts';
import { privateDir } from './secrets.ts';

const KEEP = 14;

/** One copy of the database a day, the newest 14 kept. Tokens are not in the database, so they are not in the copies. */
export function dailyBackup(db: Db, home: string, clock: Clock): string | null {
  const folder = privateDir(join(home, 'backups'));
  const path = join(folder, `dmdesk-${new Date(clock.now()).toISOString().slice(0, 10)}.sqlite`);
  if (existsSync(path)) return null;
  const temp = `${path}.part`;
  rmSync(temp, { force: true });
  db.raw.prepare('VACUUM INTO ?').run(temp);
  chmodSync(temp, 0o600);
  renameSync(temp, path);
  const all = readdirSync(folder).filter((f) => /^dmdesk-\d{4}-\d\d-\d\d\.sqlite$/.test(f)).sort();
  for (const old of all.slice(0, -KEEP)) rmSync(join(folder, old));
  return path;
}

/** Drops things nobody needs any more. Comment ids are kept past Instagram's 7 days so nothing can look new again. */
export function tidy(db: Db, clock: Clock): void {
  const now = clock.now();
  db.tx(() => {
    db.run('DELETE FROM web_sessions WHERE expires_at < ?', now);
    db.run('DELETE FROM reads WHERE hour < ?', Math.floor((now - 2 * DAY) / HOUR));
    db.run('DELETE FROM comments WHERE created_at < ? AND contact_id IS NULL', now - 60 * DAY);
    db.run(`UPDATE runs SET status = 'stopped', step = 'finished', note = 'They did not reply within 30 days.', updated_at = ? WHERE status = 'active' AND updated_at < ?`, now, now - 30 * DAY);
  });
}
