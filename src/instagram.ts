// The only file that talks to Instagram. Everything here is a documented call of
// "Instagram API with Unified Login" on graph.facebook.com, the only setup Meta offers to new apps.
import type { Clock } from './clock.ts';

export type Trouble =
  | 'token' | 'tester' | 'permission' | 'rate' | 'window' | 'comment_closed' | 'already_replied' | 'privacy'
  | 'person_gone' | 'messages_off' | 'consent' | 'missing' | 'bad_request' | 'offline' | 'unsure' | 'instagram_down';

const PLAIN: Record<Trouble, string> = {
  token: 'Instagram no longer accepts this account\'s token. Paste a new one in Settings.',
  tester: 'Instagram refused the token. This usually means the account has not accepted its tester invite yet. See step 3 of the setup guide.',
  permission: 'The token is missing a permission. Generate a new one and allow everything it asks for.',
  rate: 'Instagram asked us to slow down. DM Desk will wait and carry on by itself.',
  window: 'Instagram only allows a message within 24 hours of the person\'s last message to you.',
  comment_closed: 'Instagram would not open a message from this comment. It may be deleted, older than 7 days, or already answered.',
  already_replied: 'This comment has already had its one private message.',
  privacy: 'This person\'s privacy settings do not allow a message from a comment.',
  person_gone: 'This person cannot be messaged. The account may be closed, or they may have blocked you.',
  messages_off: 'Message access is switched off in the Instagram app. Turn on "Allow access to messages" for this account.',
  consent: 'Instagram shares this only after the person has messaged you.',
  missing: 'Instagram says this no longer exists.',
  bad_request: 'Instagram did not accept this message.',
  offline: 'Could not reach Instagram. DM Desk will try again.',
  unsure: 'The connection dropped while sending, so we cannot tell whether it arrived. It has not been sent again.',
  instagram_down: 'Instagram had a problem of its own. DM Desk will try again.',
};

export class IgError extends Error {
  kind: Trouble;
  plain: string;
  status: number;
  code: number | null;
  subcode: number | null;
  waitMs: number;

  constructor(kind: Trouble, info: { status?: number; code?: number | null; subcode?: number | null; waitMs?: number } = {}) {
    // The message is built from our own words and numbers only. Instagram's text can echo what was sent, so it is not kept.
    super(`Instagram: ${kind} (http ${info.status ?? 0}, code ${info.code ?? '-'}, sub ${info.subcode ?? '-'})`);
    this.name = 'IgError';
    this.kind = kind;
    this.plain = PLAIN[kind];
    this.status = info.status ?? 0;
    this.code = info.code ?? null;
    this.subcode = info.subcode ?? null;
    this.waitMs = info.waitMs ?? 0;
  }
}

export function classify(status: number, error: { message?: string; code?: number; error_subcode?: number } | undefined, sending: boolean): Trouble {
  const code = error?.code;
  const sub = error?.error_subcode;
  const text = error?.message ?? '';
  if (code === 190 || code === 102) return 'token';
  if (status === 429 || [4, 17, 32, 341, 613, 80002, 80006, 80007].includes(code ?? -1)) return 'rate';
  if (sub === 2534022 || /outside of allowed window/i.test(text)) return 'window';
  if (sub === 2534025) return 'comment_closed';
  if (code === 10900) return 'already_replied';
  if (code === 10903) return 'privacy';
  if (sub === 2534041 || /disabled access to Instagram Direct/i.test(text)) return 'messages_off';
  if (code === 551 || sub === 2534014 || sub === 2018001 || sub === 1545041) return 'person_gone';
  if (/consent/i.test(text)) return 'consent';
  if (code === 10 || code === 3 || (code !== undefined && code >= 200 && code <= 299)) return 'permission';
  if (code === 100 && /Unsupported request - method type/i.test(text)) return 'tester';
  if (code === 100 && sub === 33) return 'missing';
  if (status >= 500 || code === 1 || code === 2) return sending ? 'unsure' : 'instagram_down';
  if (status === 401) return 'token';
  if (status === 404) return 'missing';
  return 'bad_request';
}

export interface IgComment { id: string; text: string; at: number; username: string | null; fromId: string | null }
export interface IgMedia { id: string; caption: string | null; type: string | null; permalink: string | null; at: number | null; comments: number | null }
export interface IgMessage { id: string; at: number; fromId: string | null; fromName: string | null; toId: string | null; toName: string | null; text: string | null; attachment: string | null }
export interface IgThread { id: string; at: number }
export interface IgProfile { name: string | null; username: string | null; follows: boolean | null }
export type Recipient = { comment: string } | { person: string };
export interface Outgoing { text: string; button?: string | null; link?: { label: string; url: string } | null }

export interface Instagram {
  /** Every Instagram account the token covers. One token can cover several. */
  accounts(): Promise<{ id: string; username: string; name: string | null }[]>;
  media(limit: number): Promise<IgMedia[]>;
  comments(mediaId: string, after?: string | null): Promise<{ items: IgComment[]; next: string | null }>;
  threads(after?: string | null): Promise<{ items: IgThread[]; next: string | null }>;
  messages(threadId: string, known: (id: string) => boolean): Promise<IgMessage[]>;
  profile(personId: string): Promise<IgProfile>;
  replyToComment(commentId: string, text: string): Promise<{ id: string | null }>;
  send(to: Recipient, message: Outgoing): Promise<{ messageId: string | null; personId: string | null }>;
}

/** Instagram uses ISO text with +0000 in some places and seconds in others. */
export function parseTime(value: unknown): number {
  if (typeof value === 'number' || /^\d{9,13}$/.test(String(value ?? ''))) {
    const n = Number(value);
    return n < 1e11 ? n * 1000 : n;
  }
  const at = Date.parse(String(value ?? '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  return Number.isFinite(at) ? at : 0;
}

const text = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, 8000) : null);
const id = (v: unknown): string | null => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 512) : null);
/** Ids go into web addresses, so anything that is not a plain id is refused. */
const safeId = (v: string): string => {
  if (!/^[A-Za-z0-9_=:.-]{1,512}$/.test(v) || v.includes('..')) throw new IgError('bad_request');
  return encodeURIComponent(v);
};

export interface ClientOptions {
  base: string; version: string; token: string; igUserId: string | null; clock: Clock;
  onCall?: () => void; onUsage?: (percent: number, waitMs: number) => void; timeoutMs?: number;
}

export class InstagramClient implements Instagram {
  private o: ClientOptions;
  private nextThreadCall = 0;

  constructor(options: ClientOptions) {
    this.o = options;
  }

  private async call(method: 'GET' | 'POST', path: string, params: Record<string, string>, body?: unknown): Promise<any> {
    const { base, token, onCall } = this.o;
    const sending = method === 'POST';
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const headers: Record<string, string> = { accept: 'application/json' };
    // Always the header. A token in a web address can end up in somebody's log.
    headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    onCall?.();
    let response: Response;
    let raw: string;
    try {
      response = await fetch(url, {
        method, headers, redirect: 'error', signal: AbortSignal.timeout(this.o.timeoutMs ?? 20_000),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      raw = await response.text();
    } catch (error: any) {
      const never = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'];
      const codes = [error?.cause?.code, ...(error?.cause?.errors ?? []).map((e: any) => e?.code)];
      // If we never got through to Instagram nothing was sent. Any other break in the middle is unknown.
      throw new IgError(sending && !codes.some((c) => never.includes(c)) ? 'unsure' : 'offline');
    }
    this.readUsage(response.headers);
    let json: any;
    try { json = JSON.parse(raw); } catch { json = undefined; }
    if (!response.ok || json?.error) {
      const retry = Number(response.headers.get('retry-after'));
      throw new IgError(classify(response.status, json?.error, sending), {
        status: response.status, code: json?.error?.code, subcode: json?.error?.error_subcode,
        waitMs: Number.isFinite(retry) && retry > 0 ? Math.min(retry, 86_400) * 1000 : 0,
      });
    }
    if (json === undefined || json === null) throw new IgError(sending ? 'unsure' : 'instagram_down', { status: response.status });
    return json;
  }

  /** Instagram reports how much of the allowance is used. The shape differs by header, so read any percentage found. */
  private readUsage(headers: Headers): void {
    let percent = 0;
    let waitMs = 0;
    const visit = (value: any): void => {
      if (!value || typeof value !== 'object') return;
      for (const [key, inner] of Object.entries(value)) {
        if (['call_count', 'total_time', 'total_cputime'].includes(key)) percent = Math.max(percent, Number(inner) || 0);
        else if (key === 'estimated_time_to_regain_access') waitMs = Math.max(waitMs, (Number(inner) || 0) * 60_000);
        else visit(inner);
      }
    };
    for (const name of ['x-app-usage', 'x-business-use-case-usage']) {
      const value = headers.get(name);
      if (value) try { visit(JSON.parse(value)); } catch { /* not ours to fix */ }
    }
    if (percent || waitMs) this.o.onUsage?.(percent, waitMs);
  }

  private get(path: string, params: Record<string, string> = {}): Promise<any> {
    return this.call('GET', `/${this.o.version}${path}`, params);
  }

  /** Conversations allow 2 calls a second. We stay at one every 0.6 seconds. */
  private async getThreaded(path: string, params: Record<string, string>): Promise<any> {
    const wait = this.nextThreadCall - this.o.clock.now();
    if (wait > 0) await this.o.clock.sleep(wait);
    this.nextThreadCall = this.o.clock.now() + 600;
    return this.get(path, params);
  }

  /** Asks for the fuller set of fields, and for the basic set if Instagram does not know one of them. */
  private async withFallback(ask: (fields: string) => Promise<any>, ...fields: string[]): Promise<any> {
    for (const [index, set] of fields.entries()) {
      try { return await ask(set); } catch (error) {
        if (!(error instanceof IgError) || error.kind !== 'bad_request' || index === fields.length - 1) throw error;
      }
    }
  }

  /** "me" means the token's own system user here, never the Instagram account, so every call names the account. */
  private get self(): string {
    if (!this.o.igUserId) throw new IgError('missing');
    return `/${safeId(this.o.igUserId)}`;
  }

  async accounts() {
    const found: { id: string; username: string; name: string | null }[] = [];
    let after: string | null = null;
    for (let page = 0; page < 10; page++) {
      const json: any = await this.withFallback((fields) => this.get('/me/assigned_instagram_accounts', { fields, limit: '50', ...(after ? { after } : {}) }), 'id,username,name', 'id,username');
      for (const row of rows(json)) if (id(row.id) && text(row.username)) found.push({ id: id(row.id)!, username: text(row.username)!, name: text(row.name) });
      after = nextCursor(json);
      if (!after) break;
    }
    return found;
  }

  async media(limit: number) {
    // Meta marks caption as "Facebook Login only" in one table, so do without it if it is refused.
    const json = await this.withFallback((fields) => this.get(`${this.self}/media`, { fields, limit: String(limit) }),
      'id,caption,media_type,permalink,timestamp,comments_count', 'id,media_type,permalink,timestamp,comments_count');
    return rows(json).map((m) => ({
      id: id(m.id)!, caption: text(m.caption), type: text(m.media_type), permalink: text(m.permalink),
      at: parseTime(m.timestamp) || null, comments: typeof m.comments_count === 'number' ? m.comments_count : null,
    })).filter((m) => m.id);
  }

  async comments(mediaId: string, after?: string | null) {
    const json = await this.get(`/${safeId(mediaId)}/comments`, {
      fields: 'id,text,timestamp,username,from{id,username}', limit: '50', ...(after ? { after } : {}),
    });
    const items = rows(json).map((c) => ({
      id: id(c.id)!, text: text(c.text) ?? '', at: parseTime(c.timestamp),
      username: text(c.from?.username) ?? text(c.username), fromId: id(c.from?.id),
    })).filter((c) => c.id && c.at);
    return { items, next: nextCursor(json) };
  }

  async threads(after?: string | null) {
    const json = await this.getThreaded(`${this.self}/conversations`, { platform: 'instagram', fields: 'id,updated_time', limit: '25', ...(after ? { after } : {}) });
    return { items: rows(json).map((t) => ({ id: id(t.id)!, at: parseTime(t.updated_time) })).filter((t) => t.id), next: nextCursor(json) };
  }

  async messages(threadId: string, known: (id: string) => boolean) {
    const path = `/${safeId(threadId)}`;
    const json = await this.withFallback((fields) => this.getThreaded(path, { fields }),
      'messages.limit(20){id,created_time,from,to,message,attachments}', 'messages.limit(20){id,created_time,from,to,message}', 'messages');
    const list: any[] = Array.isArray(json.messages?.data) ? json.messages.data.slice(0, 20) : [];
    const out: IgMessage[] = [];
    for (let row of list) {
      const messageId = id(row?.id);
      if (!messageId || known(messageId)) continue;
      // The documented way is one call per message. Used when the shorter way leaves the sender out.
      if (!row.from) row = await this.getThreaded(`/${safeId(messageId)}`, { fields: 'id,created_time,from,to,message' });
      const file = row.attachments?.data?.[0];
      out.push({
        id: messageId, at: parseTime(row.created_time), fromId: id(row.from?.id), fromName: text(row.from?.username),
        toId: id(row.to?.data?.[0]?.id), toName: text(row.to?.data?.[0]?.username), text: text(row.message),
        attachment: file ? (file.image_data ? 'photo' : file.video_data ? 'video' : 'attachment') : text(row.message) ? null : 'attachment',
      });
    }
    return out;
  }

  async profile(personId: string) {
    const json = await this.get(`/${safeId(personId)}`, { fields: 'name,username,is_user_follow_business' });
    return {
      name: text(json.name), username: text(json.username),
      follows: typeof json.is_user_follow_business === 'boolean' ? json.is_user_follow_business : null,
    };
  }

  async replyToComment(commentId: string, message: string) {
    const json = await this.call('POST', `/${this.o.version}/${safeId(commentId)}/replies`, {}, { message });
    return { id: id(json.id) };
  }

  async send(to: Recipient, message: Outgoing) {
    const recipient = 'comment' in to ? { comment_id: to.comment } : { id: to.person };
    let content: unknown;
    if (message.link) {
      content = { attachment: { type: 'template', payload: {
        template_type: 'button', text: message.text, buttons: [{ type: 'web_url', url: message.link.url, title: message.link.label }],
      } } };
    } else if (message.button) {
      content = { text: message.text, quick_replies: [{ content_type: 'text', title: message.button, payload: 'dmdesk_continue' }] };
    } else content = { text: message.text };
    const json = await this.call('POST', `/${this.o.version}${this.self}/messages`, {}, { recipient, message: content });
    return { messageId: id(json.message_id), personId: id(json.recipient_id) };
  }
}

const rows = (json: any): any[] => (Array.isArray(json?.data) ? json.data.filter((r: unknown) => r && typeof r === 'object') : []);
const nextCursor = (json: any): string | null => (json?.paging?.next ? text(json.paging?.cursors?.after) : null);
