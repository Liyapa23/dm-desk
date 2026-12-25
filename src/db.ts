import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY, ig_user_id TEXT NOT NULL UNIQUE, username TEXT NOT NULL, name TEXT,
  mode TEXT NOT NULL DEFAULT 'test' CHECK (mode IN ('test','live')),
  connected_at INTEGER NOT NULL,
  token_state TEXT NOT NULL DEFAULT 'ok' CHECK (token_state IN ('ok','broken')),
  token_saved_at INTEGER NOT NULL, token_error TEXT,
  cap_private_hour INTEGER NOT NULL DEFAULT 200, cap_dm_hour INTEGER NOT NULL DEFAULT 300,
  cap_public_hour INTEGER NOT NULL DEFAULT 60, cap_day INTEGER NOT NULL DEFAULT 1500,
  last_check_at INTEGER, next_messages_at INTEGER NOT NULL DEFAULT 0, next_posts_at INTEGER NOT NULL DEFAULT 0,
  backoff_until INTEGER NOT NULL DEFAULT 0, backoff_n INTEGER NOT NULL DEFAULT 0, slow INTEGER NOT NULL DEFAULT 1,
  last_error TEXT, last_error_at INTEGER, plain_private INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE media (
  id TEXT NOT NULL, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  caption TEXT, type TEXT, permalink TEXT, posted_at INTEGER, comments_count INTEGER, seen_count INTEGER,
  next_check_at INTEGER NOT NULL DEFAULT 0, full_scan INTEGER NOT NULL DEFAULT 1, scan_cursor TEXT,
  last_new_at INTEGER, gone INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (account_id, id)
) STRICT;
CREATE TABLE automations (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','on','paused','archived')),
  config TEXT NOT NULL, effective_from INTEGER, bound_media_id TEXT, turn INTEGER NOT NULL DEFAULT 0, note TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE contacts (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  igsid TEXT, comment_user_id TEXT, username TEXT, name TEXT, follows INTEGER, email TEXT, profile_at INTEGER,
  opted_out_at INTEGER, automation_id INTEGER, last_inbound_at INTEGER, last_message_at INTEGER, last_preview TEXT,
  last_direction TEXT, unread INTEGER NOT NULL DEFAULT 0, needs_you TEXT, created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX contacts_igsid ON contacts(account_id, igsid) WHERE igsid IS NOT NULL;
CREATE INDEX contacts_username ON contacts(account_id, username);
CREATE INDEX contacts_recent ON contacts(account_id, last_message_at);
CREATE TABLE contact_tags (
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, tag TEXT NOT NULL, PRIMARY KEY (contact_id, tag)
) STRICT;
CREATE TABLE comments (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id TEXT NOT NULL, media_id TEXT NOT NULL,
  contact_id INTEGER, username TEXT, text TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (account_id, id)
) STRICT;
-- One row per decision to act (or to deliberately not act) on a comment or message.
CREATE TABLE runs (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  automation_id INTEGER, contact_id INTEGER, mode TEXT NOT NULL, comment_id TEXT, message_id TEXT, person_key TEXT,
  keyword TEXT, step TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','done','skipped','failed','stopped','needs_you')),
  note TEXT, follow_ok INTEGER NOT NULL DEFAULT 0, follow_asks INTEGER NOT NULL DEFAULT 0,
  email_ok INTEGER NOT NULL DEFAULT 0, email_asks INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX runs_comment ON runs(account_id, comment_id, mode) WHERE comment_id IS NOT NULL;
CREATE UNIQUE INDEX runs_message ON runs(account_id, message_id, mode) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX runs_person ON runs(person_key) WHERE person_key IS NOT NULL;
CREATE INDEX runs_contact ON runs(contact_id, status);
CREATE INDEX runs_automation ON runs(automation_id, mode);
-- Everything we send is written here first.
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  run_id INTEGER, automation_id INTEGER, contact_id INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('public_reply','private_reply','dm')), purpose TEXT NOT NULL,
  comment_id TEXT, mode TEXT NOT NULL CHECK (mode IN ('test','live')), text TEXT NOT NULL, button TEXT, link TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','sending','sent','would_send','failed','unknown','cancelled')),
  reason TEXT, waiting TEXT, created_at INTEGER NOT NULL,
  attempted_at INTEGER, message_id TEXT, tries INTEGER NOT NULL DEFAULT 0, refusals INTEGER NOT NULL DEFAULT 0, client_key TEXT UNIQUE
) STRICT;
CREATE UNIQUE INDEX outbox_one_private ON outbox(account_id, comment_id) WHERE kind = 'private_reply' AND mode = 'live';
CREATE UNIQUE INDEX outbox_one_public ON outbox(account_id, comment_id) WHERE kind = 'public_reply' AND mode = 'live';
CREATE INDEX outbox_queue ON outbox(account_id, status, kind, id);
CREATE INDEX outbox_contact ON outbox(contact_id);
CREATE INDEX outbox_attempted ON outbox(account_id, attempted_at);
CREATE TABLE threads (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (account_id, id)
) STRICT;
CREATE TABLE messages (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id TEXT NOT NULL,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  text TEXT, attachment TEXT, created_at INTEGER NOT NULL, processed INTEGER NOT NULL DEFAULT 1, outbox_id INTEGER,
  PRIMARY KEY (account_id, id)
) STRICT;
CREATE INDEX messages_thread ON messages(contact_id, created_at);
CREATE INDEX messages_todo ON messages(account_id, created_at) WHERE processed = 0;
CREATE TABLE events (
  id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  automation_id INTEGER, contact_id INTEGER, run_id INTEGER, mode TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL
) STRICT;
CREATE INDEX events_automation ON events(automation_id, mode, kind);
CREATE TABLE reads (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, hour INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (account_id, hour)
) STRICT;
-- After "delete this person's data" only a one-way fingerprint stays, so they are not messaged again by accident.
CREATE TABLE erased (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, fingerprint TEXT NOT NULL,
  at INTEGER NOT NULL, opted_out INTEGER NOT NULL, PRIMARY KEY (account_id, fingerprint)
) STRICT;
CREATE TABLE web_sessions (hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT;
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
`;

type Row = Record<string, any>;

/** A thin wrapper: cached statements, plain-object rows, and transactions that may be nested. */
export class Db {
  raw: DatabaseSync;
  private cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private depth = 0;

  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000; PRAGMA secure_delete = ON;');
    const { user_version: version } = this.raw.prepare('PRAGMA user_version').get() as Row;
    if (version > 2) throw new Error('This data was made by a newer version of DM Desk.');
    if (version === 0) this.tx(() => this.raw.exec(`${SCHEMA} PRAGMA user_version = 2;`));
    // Tokens used to run out after 60 days. The kind Meta gives now does not, so the dates went.
    if (version === 1) this.tx(() => this.raw.exec(`ALTER TABLE accounts DROP COLUMN token_expires_at; ALTER TABLE accounts DROP COLUMN token_exact;
      ALTER TABLE accounts DROP COLUMN token_next_refresh_at; PRAGMA user_version = 2;`));
  }

  private prepare(sql: string) {
    let statement = this.cache.get(sql);
    if (!statement) this.cache.set(sql, (statement = this.raw.prepare(sql)));
    return statement;
  }

  get<T = Row>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.prepare(sql).get(...args) as T | undefined;
  }

  all<T = Row>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.prepare(sql).all(...args) as T[];
  }

  run(sql: string, ...args: SQLInputValue[]): { changes: number; id: number } {
    const result = this.prepare(sql).run(...args);
    return { changes: Number(result.changes), id: Number(result.lastInsertRowid) };
  }

  tx<T>(work: () => T): T {
    if (this.depth > 0) return work();
    this.raw.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const result = work();
      this.raw.exec('COMMIT');
      return result;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    } finally {
      this.depth--;
    }
  }

  setting(key: string): string | null {
    return this.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)?.value ?? null;
  }

  set(key: string, value: string): void {
    this.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  close(): void {
    this.cache.clear();
    this.raw.close();
  }
}
