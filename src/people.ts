import { createHmac, randomBytes } from 'node:crypto';
import type { Db } from './db.ts';
import { Plain, type Contact } from './types.ts';

export interface Who { igsid?: string | null; username?: string | null }

function salt(db: Db): string {
  let value = db.setting('erase_salt');
  if (!value) db.set('erase_salt', (value = randomBytes(32).toString('hex')));
  return value;
}

function fingerprints(db: Db, who: { igsid?: string | null; comment_user_id?: string | null; username?: string | null }): string[] {
  const keys = [who.igsid && `id:${who.igsid}`, who.comment_user_id && `id:${who.comment_user_id}`, who.username && `name:${who.username.toLowerCase()}`];
  return [...new Set(keys.filter(Boolean) as string[])].map((k) => createHmac('sha256', salt(db)).update(k).digest('hex'));
}

export function erasedRecord(db: Db, accountId: number, who: Who): { at: number; opted_out: number } | null {
  let found = null as { at: number; opted_out: number } | null;
  for (const print of fingerprints(db, who)) {
    const row = db.get<{ at: number; opted_out: number }>('SELECT at, opted_out FROM erased WHERE account_id = ? AND fingerprint = ?', accountId, print);
    if (row && (!found || row.at > found.at || row.opted_out)) found = row;
  }
  return found;
}

export function getContact(db: Db, id: number): Contact {
  const row = db.get<Contact>('SELECT * FROM contacts WHERE id = ?', id);
  if (!row) throw new Plain('That person is no longer in DM Desk.', 404);
  return row;
}

/** Finds or adds a person. The id on a comment and the id in messages should be the same; the username covers the case where it is not. */
export function findPerson(db: Db, now: number, accountId: number, who: Who, from: 'comment' | 'message'): Contact {
  const name = who.username?.toLowerCase() ?? null;
  let row = who.igsid
    ? db.get<Contact>('SELECT * FROM contacts WHERE account_id = ? AND (igsid = ? OR comment_user_id = ?) ORDER BY igsid = ? DESC LIMIT 1', accountId, who.igsid, who.igsid, who.igsid)
    : undefined;
  if (!row && name) {
    row = db.get<Contact>(`SELECT * FROM contacts WHERE account_id = ? AND lower(username) = ?
      ${who.igsid ? 'AND (igsid IS NULL OR (igsid = comment_user_id AND last_inbound_at IS NULL))' : ''} ORDER BY id DESC LIMIT 1`, accountId, name);
  }
  if (!row) {
    const erased = erasedRecord(db, accountId, who);
    const { id } = db.run('INSERT INTO contacts (account_id, igsid, comment_user_id, username, opted_out_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      accountId, who.igsid ?? null, from === 'comment' ? who.igsid ?? null : null, who.username ?? null, erased?.opted_out ? erased.at : null, now);
    return getContact(db, id);
  }
  let id = row.id;
  if (from === 'message' && who.igsid && row.igsid !== who.igsid) id = setPersonId(db, id, who.igsid);
  if (who.username && row.username !== who.username) db.run('UPDATE contacts SET username = ? WHERE id = ?', who.username, id);
  return getContact(db, id);
}

/** Records the id Instagram uses for messaging someone. If another entry already has it, the two are the same person and are joined. */
export function setPersonId(db: Db, contactId: number, igsid: string): number {
  const me = getContact(db, contactId);
  if (me.igsid === igsid) return contactId;
  const other = db.get<Contact>('SELECT * FROM contacts WHERE account_id = ? AND igsid = ? AND id <> ?', me.account_id, igsid, contactId);
  if (!other) {
    db.run('UPDATE contacts SET igsid = ? WHERE id = ?', igsid, contactId);
    return contactId;
  }
  db.tx(() => {
    db.run("UPDATE OR IGNORE runs SET person_key = automation_id || ':' || ? || ':' || mode WHERE contact_id = ? AND person_key IS NOT NULL", String(other.id), contactId);
    for (const table of ['messages', 'runs', 'outbox', 'events', 'comments']) db.run(`UPDATE ${table} SET contact_id = ? WHERE contact_id = ?`, other.id, contactId);
    db.run('INSERT OR IGNORE INTO contact_tags (contact_id, tag) SELECT ?, tag FROM contact_tags WHERE contact_id = ?', other.id, contactId);
    db.run(`UPDATE contacts SET comment_user_id = COALESCE(comment_user_id, ?), username = COALESCE(username, ?), email = COALESCE(email, ?),
      opted_out_at = COALESCE(opted_out_at, ?), automation_id = COALESCE(automation_id, ?) WHERE id = ?`,
      me.comment_user_id, me.username, me.email, me.opted_out_at, me.automation_id, other.id);
    db.run('DELETE FROM contacts WHERE id = ?', contactId);
  });
  return other.id;
}

/**
 * Removes a person. Comment ids stay with nothing attached, because Instagram will keep showing us the comment
 * and without that note it would look new and be answered again.
 */
export function erasePerson(db: Db, now: number, id: number): void {
  const person = getContact(db, id);
  db.tx(() => {
    if (db.get("SELECT 1 AS x FROM outbox WHERE contact_id = ? AND status = 'sending'", id)) throw new Plain('A message to this person is going out right now. Try again in a moment.', 409);
    for (const print of fingerprints(db, person)) {
      db.run('INSERT INTO erased (account_id, fingerprint, at, opted_out) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at, opted_out = excluded.opted_out',
        person.account_id, print, now, person.opted_out_at ? 1 : 0);
    }
    db.run("UPDATE runs SET contact_id = NULL, person_key = NULL, message_id = NULL, keyword = NULL, note = 'Removed at your request.', status = CASE WHEN status = 'active' THEN 'stopped' ELSE status END WHERE contact_id = ?", id);
    db.run("UPDATE outbox SET contact_id = NULL, text = '', reason = NULL, message_id = NULL, client_key = NULL, status = CASE WHEN status IN ('queued','unknown') THEN 'cancelled' ELSE status END WHERE contact_id = ?", id);
    db.run('UPDATE comments SET contact_id = NULL, username = NULL, text = NULL WHERE contact_id = ? OR (account_id = ? AND lower(username) = ?)', id, person.account_id, person.username?.toLowerCase() ?? '');
    db.run('UPDATE events SET contact_id = NULL WHERE contact_id = ?', id);
    db.run('DELETE FROM contacts WHERE id = ?', id);
  });
}

export function addTag(db: Db, contactId: number, tag: string): void {
  const clean = tag.replace(/\s+/g, ' ').trim().slice(0, 40);
  if (clean) db.run('INSERT OR IGNORE INTO contact_tags (contact_id, tag) VALUES (?, ?)', contactId, clean);
}

export interface PeopleFilter { account?: number | null; search?: string; tag?: string; emailOnly?: boolean }

export function listPeople(db: Db, f: PeopleFilter, limit = 200, offset = 0) {
  const like = `%${(f.search ?? '').toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
  const where = `(? IS NULL OR c.account_id = ?) AND lower(COALESCE(c.username,'') || ' ' || COALESCE(c.name,'') || ' ' || COALESCE(c.email,'')) LIKE ? ESCAPE '\\'
    AND (? = '' OR EXISTS (SELECT 1 FROM contact_tags t WHERE t.contact_id = c.id AND t.tag = ?)) AND (? = 0 OR c.email IS NOT NULL)`;
  const args = [f.account ?? null, f.account ?? null, like, f.tag ?? '', f.tag ?? '', f.emailOnly ? 1 : 0];
  const total = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM contacts c WHERE ${where}`, ...args)!.n;
  const rows = db.all(`SELECT c.id, c.account_id, a.username AS account, c.username, c.name, c.email, c.follows, c.opted_out_at, c.created_at, c.last_message_at,
      (SELECT name FROM automations m WHERE m.id = c.automation_id) AS source,
      (SELECT json_group_array(tag) FROM contact_tags t WHERE t.contact_id = c.id) AS tags
    FROM contacts c JOIN accounts a ON a.id = c.account_id WHERE ${where} ORDER BY c.id DESC LIMIT ? OFFSET ?`, ...args, limit, offset)
    .map((r) => ({ ...r, tags: JSON.parse(r.tags) as string[] }));
  return { total, rows: rows as any[] };
}

/** A spreadsheet runs a cell that starts with = + - @ as a formula, so those get a leading apostrophe. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s\u0000-\u001f\u00a0\ufeff]*[=+\-@|%\uff1d\uff0b\uff0d\uff20]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function peopleCsv(db: Db, f: PeopleFilter): string {
  const day = (at: number | null) => (at ? new Date(at).toISOString().slice(0, 10) : '');
  const lines = [['Account', 'Username', 'Name', 'Email', 'Follows you', 'Tags', 'Came from', 'Asked to stop', 'First seen', 'Last message']];
  for (const p of listPeople(db, f, 1_000_000).rows) {
    lines.push([p.account, p.username, p.name, p.email, p.follows === null ? 'Not known' : p.follows ? 'Yes' : 'No', p.tags.join('; '), p.source,
      p.opted_out_at ? 'Yes' : 'No', day(p.created_at), day(p.last_message_at)]);
  }
  return `\ufeff${lines.map((l) => l.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
