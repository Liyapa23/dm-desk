import type { Clock } from './clock.ts';
import { DAY } from './clock.ts';
import type { Db } from './db.ts';
import type { Engine } from './engine.ts';
import { IgError, type Instagram } from './instagram.ts';
import type { Route } from './http.ts';
import type { TokenStore } from './secrets.ts';
import type { Simulator } from './simulator.ts';
import { connectAccount, describeAccount, removeAccount, setCaps } from './accounts.ts';
import { createAutomation, getAutomation, problems, readAutomation, results, switchOn, tidyConfig, updateAutomation } from './automations.ts';
import { addTag, erasePerson, getContact, listPeople, peopleCsv, type PeopleFilter } from './people.ts';
import { Plain, type Account, type Automation, type Mode } from './types.ts';

export interface ApiTools { db: Db; clock: Clock; tokens: TokenStore; engine: Engine; simulator: Simulator; connect: (token: string) => Instagram; instagram: (a: Account) => Instagram | null }

const number = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) throw new Plain('That request could not be read.');
  return n;
};
const optional = (v: string | null): number | null => (v ? number(v) : null);

export function apiRoutes(t: ApiTools): Route[] {
  const { db, clock, engine } = t;
  const account = (id: number): Account => {
    const row = db.get<Account>('SELECT * FROM accounts WHERE id = ?', id);
    if (!row) throw new Plain('That account is not connected.', 404);
    return row;
  };
  /** Instagram trouble during something the owner asked for becomes a plain sentence. */
  const asking = async <T>(work: Promise<T>): Promise<T> => {
    try { return await work; } catch (error) {
      if (error instanceof IgError) throw new Plain(error.plain, 502);
      throw error;
    }
  };
  const posts = (accountId: number) => db.all('SELECT id, caption, type, permalink, posted_at AS at, comments_count AS comments, gone FROM media WHERE account_id = ? AND posted_at IS NOT NULL ORDER BY posted_at DESC LIMIT 60', accountId);
  const describe = (a: Automation) => {
    const mode = account(a.account_id).mode;
    const postId = a.config.trigger.scope === 'next' ? a.bound_media_id : a.config.trigger.scope === 'post' ? a.config.trigger.mediaId : null;
    return {
      id: a.id, accountId: a.account_id, name: a.name, status: a.status, config: a.config, since: a.effective_from, note: a.note, updatedAt: a.updated_at,
      problems: problems(a.config), mode, results: results(db, a.id, mode),
      post: postId ? db.get('SELECT id, caption, type, permalink, posted_at AS at FROM media WHERE account_id = ? AND id = ?', a.account_id, postId) ?? { id: postId, caption: null } : null,
      waitingForPost: a.config.trigger.scope === 'next' && a.status === 'on' && !a.bound_media_id,
    };
  };
  const filter = (q: URLSearchParams): PeopleFilter => ({ account: optional(q.get('account')), search: (q.get('search') ?? '').slice(0, 100), tag: (q.get('tag') ?? '').slice(0, 40), emailOnly: q.get('email') === '1' });
  const accounts = () => db.all<Account>('SELECT * FROM accounts ORDER BY id').map((a) => describeAccount(db, engine, clock, a));

  return [
    ['GET', '/api/state', () => {
      const needs = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM contacts WHERE needs_you IS NOT NULL")!.n;
      const unsure = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE status = 'unknown' AND kind = 'public_reply'")!.n;
      const list = accounts();
      const upkeep = list.filter((a) => a.token.state !== 'ok').length + db.get<{ n: number }>("SELECT COUNT(*) AS n FROM automations WHERE status = 'on' AND note IS NOT NULL")!.n;
      return { json: { now: clock.now(), stopped: engine.stopped() ? Number(db.setting('stopped_at')) : null, accounts: list, needs: needs + unsure + upkeep, inboxNeeds: needs, unread: db.get<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE unread > 0')!.n } };
    }],

    ['GET', '/api/home', ({ query }) => {
      const id = optional(query.get('account'));
      const people = db.all(`SELECT c.id, c.account_id AS accountId, c.username, c.name, c.needs_you AS reason, c.last_preview AS said, c.last_direction AS direction, c.last_message_at AS at
        FROM contacts c WHERE c.needs_you IS NOT NULL AND (? IS NULL OR c.account_id = ?) ORDER BY c.last_message_at DESC LIMIT 20`, id, id);
      const unsure = db.all(`SELECT o.id, o.account_id AS accountId, o.text, o.reason, o.attempted_at AS at, c.username FROM outbox o LEFT JOIN contacts c ON c.id = o.contact_id
        WHERE o.status = 'unknown' AND o.kind = 'public_reply' AND (? IS NULL OR o.account_id = ?) ORDER BY o.id DESC LIMIT 20`, id, id);
      const automations = db.all("SELECT * FROM automations WHERE status IN ('on','paused') AND (? IS NULL OR account_id = ?) ORDER BY status, updated_at DESC", id, id).map(readAutomation).map(describe);
      const activity = db.all(`SELECT o.id, o.account_id AS accountId, o.kind, o.purpose, o.text, o.status, o.mode, o.reason, o.waiting, COALESCE(o.attempted_at, o.created_at) AS at, o.contact_id AS contactId, c.username,
          (SELECT m.text FROM comments m WHERE m.account_id = o.account_id AND m.id = o.comment_id) AS comment
        FROM outbox o LEFT JOIN contacts c ON c.id = o.contact_id WHERE (? IS NULL OR o.account_id = ?) AND o.status <> 'cancelled' ORDER BY o.id DESC LIMIT 12`, id, id);
      const midnight = new Date(clock.now()); midnight.setHours(0, 0, 0, 0);
      const today = db.get(`SELECT COUNT(CASE WHEN status = 'sent' THEN 1 END) AS sent, COUNT(CASE WHEN status = 'would_send' THEN 1 END) AS wouldSend FROM outbox
        WHERE COALESCE(attempted_at, created_at) >= ? AND (? IS NULL OR account_id = ?)`, midnight.getTime(), id, id);
      return { json: { people, unsure, automations, activity, today } };
    }],

    // ---- accounts
    ['POST', '/api/accounts', async ({ body }) => ({ json: { ids: await connectAccount(t, body.token, null) } })],
    ['POST', '/api/accounts/:id/token', async ({ params, body }) => { account(number(params.id)); await connectAccount(t, body.token, number(params.id)); }],
    ['DELETE', '/api/accounts/:id', async ({ params }) => { await removeAccount(t, number(params.id)); }],
    ['PUT', '/api/accounts/:id/caps', ({ params, body }) => { account(number(params.id)); setCaps(db, number(params.id), body); }],
    ['POST', '/api/accounts/:id/check', async ({ params }) => {
      const a = account(number(params.id));
      if (a.token_state === 'broken') throw new Plain('This account needs a new token first.');
      if (a.backoff_until > clock.now()) throw new Plain('Instagram asked us to wait, so this account is resting. It carries on by itself.');
      db.run('UPDATE accounts SET next_messages_at = 0, next_posts_at = 0 WHERE id = ?', a.id);
      await engine.runAccount(a.id);
    }],
    ['GET', '/api/accounts/:id/golive', ({ params }) => {
      const a = account(number(params.id));
      const list = db.all("SELECT * FROM automations WHERE account_id = ? AND status = 'on' ORDER BY name", a.id).map(readAutomation).map(describe);
      return { json: { username: a.username, automations: list, caps: describeAccount(db, engine, clock, a).caps } };
    }],
    ['POST', '/api/accounts/:id/mode', ({ params, body }) => {
      const a = account(number(params.id));
      if (body.mode !== 'live' && body.mode !== 'test') throw new Plain('Choose test or live.');
      if (body.mode === 'live' && body.confirm !== a.username) throw new Plain('Going live needs your confirmation.');
      if (a.mode !== body.mode) engine.setMode(a.id, body.mode as Mode);
    }],
    ['GET', '/api/accounts/:id/posts', async ({ params, query }) => {
      const a = account(number(params.id));
      if (query.get('fresh') === '1' || !posts(a.id).length) {
        const ig = a.token_state === 'ok' ? t.instagram(a) : null;
        if (ig) await asking(engine.refreshPosts(a, ig));
      }
      return { json: { posts: posts(a.id) } };
    }],

    // ---- automations
    ['GET', '/api/automations', ({ query }) => {
      const id = optional(query.get('account'));
      return { json: { automations: db.all("SELECT * FROM automations WHERE (? IS NULL OR account_id = ?) ORDER BY CASE status WHEN 'on' THEN 0 WHEN 'paused' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, updated_at DESC", id, id).map(readAutomation).map(describe) } };
    }],
    ['POST', '/api/automations', ({ body }) => ({ json: describe(getAutomation(db, createAutomation(db, clock.now(), number(body.accountId), body.name, body.config))) })],
    ['POST', '/api/automations/problems', ({ body }) => ({ json: { problems: problems(tidyConfig(body.config)) } })],
    ['GET', '/api/automations/:id', ({ params, query }) => {
      const a = getAutomation(db, number(params.id));
      const mode = query.get('mode');
      const out = describe(a);
      return { json: mode === 'live' || mode === 'test' ? { ...out, results: results(db, a.id, mode) } : out };
    }],
    ['PUT', '/api/automations/:id', ({ params, body }) => ({ json: describe(updateAutomation(db, clock.now(), number(params.id), body.name, body.config)) })],
    ['DELETE', '/api/automations/:id', ({ params }) => { engine.remove(number(params.id)); }],
    ['POST', '/api/automations/:id/on', ({ params, body }) => ({ json: describe(switchOn(db, clock.now(), number(params.id), body.days ?? 0)) })],
    ['POST', '/api/automations/:id/pause', ({ params }) => { engine.pause(number(params.id), 'paused'); }],
    ['POST', '/api/automations/:id/archive', ({ params }) => { engine.pause(number(params.id), 'archived'); }],
    ['POST', '/api/automations/:id/unarchive', ({ params }) => { engine.pause(number(params.id), 'paused'); }],
    ['POST', '/api/automations/:id/duplicate', ({ params }) => {
      const a = getAutomation(db, number(params.id));
      return { json: { id: createAutomation(db, clock.now(), a.account_id, `${a.name.slice(0, 74)} copy`, a.config) } };
    }],
    ['GET', '/api/automations/:id/earlier', async ({ params, query }) => {
      const days = number(query.get('days'));
      if (days < 1 || days > 7) throw new Plain('You can go back at most 7 days.');
      const a = getAutomation(db, number(params.id));
      const wrong = problems(a.config);
      if (wrong.length) throw new Plain(wrong[0].text);
      return { json: await asking(engine.countEarlier(a.id, days)) };
    }],

    // ---- inbox
    ['GET', '/api/inbox', ({ query }) => {
      const id = optional(query.get('account'));
      const show = query.get('show') ?? 'all';
      const search = `%${(query.get('search') ?? '').slice(0, 100).toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
      const rows = db.all(`SELECT * FROM (SELECT c.id, c.account_id AS accountId, c.username, c.name, c.unread, c.needs_you AS needsYou, c.opted_out_at AS optedOut, c.last_inbound_at AS lastInbound,
          c.last_preview AS preview, c.last_direction AS direction,
          MAX(COALESCE(c.last_message_at, 0), COALESCE((SELECT MAX(created_at) FROM outbox o WHERE o.contact_id = c.id), 0)) AS at,
          (SELECT o.text FROM outbox o WHERE o.contact_id = c.id ORDER BY o.id DESC LIMIT 1) AS outText, (SELECT o.status FROM outbox o WHERE o.contact_id = c.id ORDER BY o.id DESC LIMIT 1) AS outStatus,
          (SELECT json_object('status', r.status, 'step', r.step, 'mode', r.mode, 'name', a.name) FROM runs r LEFT JOIN automations a ON a.id = r.automation_id WHERE r.contact_id = c.id ORDER BY r.id DESC LIMIT 1) AS run
        FROM contacts c WHERE (? IS NULL OR c.account_id = ?) AND lower(COALESCE(c.username,'') || ' ' || COALESCE(c.name,'')) LIKE ? ESCAPE '\\'
          AND (? <> 'needs' OR c.needs_you IS NOT NULL) AND (? <> 'unread' OR c.unread > 0)) WHERE at > 0 ORDER BY at DESC LIMIT 200`, id, id, search, show, show);
      return { json: { conversations: rows.map((r) => ({ ...r, run: r.run ? JSON.parse(r.run) : null })) } };
    }],
    ['GET', '/api/inbox/:id', ({ params }) => {
      const c = getContact(db, number(params.id));
      const a = account(c.account_id);
      const messages = db.all(`SELECT m.id, m.direction, m.text, m.attachment, m.created_at AS at, o.purpose, o.button, o.link FROM messages m LEFT JOIN outbox o ON o.id = m.outbox_id WHERE m.contact_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT 200`, c.id)
        .map((m) => ({ type: 'message', from: m.direction === 'in' ? 'them' : 'us', text: m.text, attachment: m.attachment, at: m.at, automatic: Boolean(m.purpose) && m.purpose !== 'manual', button: m.button, link: m.link ? JSON.parse(m.link) : null, status: m.direction === 'out' ? 'sent' : null }));
      const others = db.all("SELECT id, kind, purpose, text, button, link, status, reason, waiting, mode, COALESCE(attempted_at, created_at) AS at FROM outbox WHERE contact_id = ? AND NOT (kind <> 'public_reply' AND status = 'sent') ORDER BY id DESC LIMIT 100", c.id)
        .map((o) => ({ type: o.kind === 'public_reply' ? 'public' : 'message', from: 'us', outboxId: o.id, text: o.text, button: o.button, link: o.link ? JSON.parse(o.link) : null, at: o.at, automatic: o.purpose !== 'manual', status: o.status, reason: o.reason, waiting: o.waiting }));
      const comments = db.all('SELECT m.id, m.text, m.created_at AS at, p.caption, p.permalink FROM comments m LEFT JOIN media p ON p.id = m.media_id AND p.account_id = m.account_id WHERE m.contact_id = ? AND m.text IS NOT NULL ORDER BY m.created_at DESC LIMIT 50', c.id)
        .map((m) => ({ type: 'comment', from: 'them', text: m.text, at: m.at, caption: m.caption, permalink: m.permalink }));
      const order: Record<string, number> = { comment: 0, message: 1, public: 2 };
      const runs = db.all("SELECT r.id, r.status, r.step, r.note, r.mode, r.created_at AS at, a.name, a.id AS automationId, a.status AS automationStatus FROM runs r LEFT JOIN automations a ON a.id = r.automation_id WHERE r.contact_id = ? ORDER BY r.id DESC LIMIT 5", c.id);
      return { json: {
        id: c.id, accountId: c.account_id, account: a.username, mode: a.mode, username: c.username, name: c.name, email: c.email, follows: c.follows === null ? null : c.follows === 1, optedOut: c.opted_out_at,
        needsYou: c.needs_you, unread: c.unread, tags: db.all<{ tag: string }>('SELECT tag FROM contact_tags WHERE contact_id = ? ORDER BY tag', c.id).map((r) => r.tag), runs,
        cannotReply: engine.whyNoReply(a, c), replyUntil: c.last_inbound_at ? c.last_inbound_at + DAY : null,
        thread: [...comments, ...messages, ...others].sort((x, y) => x.at - y.at || order[x.type] - order[y.type]),
      } };
    }],
    ['POST', '/api/inbox/:id/reply', async ({ params, body }) => {
      const id = number(params.id);
      const outboxId = engine.manualReply(id, String(body.text ?? ''), String(body.clientKey ?? '').slice(0, 80) || `r${clock.now()}`);
      // Send it now instead of waiting for the next check. If a check is already running, the next one will take it.
      const accountId = getContact(db, id).account_id;
      await engine.runAccount(accountId);
      let row = db.get('SELECT status, reason, waiting FROM outbox WHERE id = ?', outboxId);
      if (row?.status === 'queued' && !row.waiting) { await engine.runAccount(accountId); row = db.get('SELECT status, reason, waiting FROM outbox WHERE id = ?', outboxId); }
      return { json: row };
    }],
    ['POST', '/api/inbox/:id/read', ({ params }) => { db.run('UPDATE contacts SET unread = 0 WHERE id = ?', number(params.id)); }],
    ['POST', '/api/inbox/:id/handled', ({ params }) => { db.run('UPDATE contacts SET needs_you = NULL, unread = 0 WHERE id = ?', number(params.id)); }],
    ['POST', '/api/outbox/:id/resolve', ({ params, body }) => {
      if (body.what !== 'arrived' && body.what !== 'again') throw new Plain('That request could not be read.');
      engine.resolveUnknown(number(params.id), body.what);
    }],

    // ---- people
    ['GET', '/api/people', ({ query }) => ({ json: {
      ...listPeople(db, filter(query), 100, optional(query.get('from')) ?? 0),
      tags: db.all<{ tag: string }>('SELECT DISTINCT t.tag FROM contact_tags t JOIN contacts c ON c.id = t.contact_id WHERE (? IS NULL OR c.account_id = ?) ORDER BY t.tag LIMIT 200', optional(query.get('account')), optional(query.get('account'))).map((r) => r.tag),
    } })],
    ['GET', '/api/people.csv', ({ query }) => ({ file: { name: `people-${new Date(clock.now()).toISOString().slice(0, 10)}.csv`, type: 'text/csv; charset=utf-8', text: peopleCsv(db, filter(query)) } })],
    ['PUT', '/api/people/:id/tags', ({ params, body }) => {
      const c = getContact(db, number(params.id));
      if (!Array.isArray(body.tags) || body.tags.length > 20) throw new Plain('Up to 20 tags are allowed.');
      db.tx(() => { db.run('DELETE FROM contact_tags WHERE contact_id = ?', c.id); for (const tag of body.tags) addTag(db, c.id, String(tag)); });
    }],
    ['POST', '/api/people/:id/allow', ({ params }) => { db.run('UPDATE contacts SET opted_out_at = NULL WHERE id = ?', getContact(db, number(params.id)).id); }],
    ['DELETE', '/api/people/:id', ({ params }) => { erasePerson(db, clock.now(), number(params.id)); }],

    // ---- try it out, stop and start
    ['POST', '/api/tryout', async ({ body }) => ({ json: await t.simulator.begin({ accountId: number(body.accountId), kind: body.kind === 'dm' ? 'dm' : 'comment', text: body.text, mediaId: typeof body.mediaId === 'string' ? body.mediaId : null, follows: body.follows, onlyAutomation: body.automationId ? number(body.automationId) : null }) })],
    ['POST', '/api/tryout/:id/say', async ({ params, body }) => ({ json: await t.simulator.say(params.id, body.text, body.follows) })],
    ['POST', '/api/stop', () => { engine.stopEverything(); }],
    ['POST', '/api/start', () => { if (engine.stopped()) engine.startAgain(); }],
  ];
}
