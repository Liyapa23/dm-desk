// A stand-in for graph.facebook.com that runs on this Mac. Used by the tests and for trying the app by hand.
// It keeps the rules that matter: one private message per comment, the 24 hour window, 7 day old comments,
// profiles only after someone has written, paging, and the errors Instagram really returns.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';

export interface FakePerson { id: string; username: string; name: string; follows: boolean; blocked?: boolean; privacy?: boolean }
interface FakeComment { id: string; mediaId: string; person: FakePerson | null; text: string; at: number; deleted?: boolean; replied?: boolean; ours?: string }
interface FakeMessage { id: string; from: string; to: string; text: string; at: number }
export interface FakePost { id: string; caption: string; type: string; at: number; deleted?: boolean }
export interface FakeAccount {
  id: string; username: string; name: string; token: string; expired?: boolean; tester?: boolean;
  posts: FakePost[]; comments: FakeComment[]; messages: FakeMessage[]; people: Map<string, FakePerson>; permissions: Set<string>;
}
export interface Sent { account: string; kind: 'private' | 'dm' | 'public'; to: string; text: string; button: string | null; link: string | null; at: number }
type Fault = { match: (method: string, path: string) => boolean; act: (res: ServerResponse) => void; left: number };

const DAY = 86_400_000;
const iso = (at: number) => new Date(Math.floor(at / 1000) * 1000).toISOString().replace('.000Z', '+0000');

export class FakeInstagram {
  accounts: FakeAccount[] = [];
  sent: Sent[] = [];
  calls: { method: string; path: string; at: number }[] = [];
  usage: string | null = null;
  refuseButtonsInFirstMessage = false;
  dropSender = false;
  hideCommenterId = false;
  threadIdsDiffer = false;
  sharesNothing = false;
  now: () => number;
  private faults: Fault[] = [];
  private server: Server | null = null;
  private n = 1000;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  async start(port = 0): Promise<string> {
    this.server = createServer((req, res) => void this.handle(req, res).catch((e) => { res.statusCode = 500; res.end(String(e)); }));
    await new Promise<void>((done) => this.server!.listen(port, '127.0.0.1', done));
    return this.url;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise((done) => this.server?.close(done));
  }

  // ---- setting the scene
  private id(): string { return `1789${String(this.n++).padStart(12, '0')}`; }

  addAccount(username: string, name = username): FakeAccount {
    const account: FakeAccount = {
      id: this.id(), username, name, token: `EAAfake${username.replace(/\W/g, '')}${'x'.repeat(40)}${this.n}`,
      posts: [], comments: [], messages: [], people: new Map(), permissions: new Set(['basic', 'comments', 'messages']),
    };
    this.accounts.push(account);
    return account;
  }

  post(a: FakeAccount, caption = 'A post', at = this.now(), type = 'VIDEO'): FakePost {
    const post = { id: this.id(), caption, type, at };
    a.posts.push(post);
    return post;
  }

  person(a: FakeAccount, username: string, name = username, follows = true): FakePerson {
    const existing = a.people.get(username);
    if (existing) return existing;
    const person = { id: this.id(), username, name, follows };
    a.people.set(username, person);
    return person;
  }

  comment(a: FakeAccount, post: FakePost, who: FakePerson | null, text: string, at = this.now()): FakeComment {
    const comment: FakeComment = { id: this.id(), mediaId: post.id, person: who, text, at };
    a.comments.push(comment);
    return comment;
  }

  say(a: FakeAccount, who: FakePerson, text: string, at = this.now()): FakeMessage {
    const message = { id: `m_${this.id()}`, from: who.id, to: a.id, text, at };
    a.messages.push(message);
    return message;
  }

  /** The next matching calls fail in the given way. */
  fault(match: string | RegExp, act: 'timeout' | 'drop' | [number, { code?: number; error_subcode?: number; message?: string }, Record<string, string>?], times = 1): void {
    this.faults.push({
      match: (method, path) => (typeof match === 'string' ? `${method} ${path}`.includes(match) : match.test(`${method} ${path}`)), left: times,
      act: (res) => {
        if (act === 'timeout') return; // never answers
        if (act === 'drop') return void res.destroy();
        for (const [k, v] of Object.entries(act[2] ?? {})) res.setHeader(k, v);
        reply(res, act[0], { error: { type: 'IGApiException', fbtrace_id: 'Afake', message: 'Refused', ...act[1] } });
      },
    });
  }

  clearFaults(): void { this.faults = []; }

  // ---- answering
  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url!, 'http://fake');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString();
    const body = raw ? JSON.parse(raw) : {};
    const path = url.pathname.replace(/^\/v\d+\.\d+/, '');
    this.calls.push({ method: req.method!, path, at: this.now() });

    const fail = (status: number, code: number, message: string, sub?: number) => reply(res, status, { error: { message, type: 'IGApiException', code, ...(sub ? { error_subcode: sub } : {}), fbtrace_id: 'Afake' } });
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const [, first, second] = path.split('/');
    // One token can cover several accounts. The address says which one is meant, or names something that belongs to one of them.
    const covered = this.accounts.filter((x) => x.token === token);
    const owns = (x: FakeAccount) => [...x.posts, ...x.comments, ...x.messages, ...x.people.values()].some((o) => o.id === first || `t_${o.id}` === first);
    const a = covered.find((x) => x.id === first) ?? covered.find(owns) ?? covered[0];
    if (url.searchParams.has('access_token')) return reply(res, 400, { error: { message: 'A token must not be in the address', code: 100 } });
    if (a && this.usage) res.setHeader('x-business-use-case-usage', this.usage);

    const fault = this.faults.find((f) => f.left > 0 && f.match(req.method!, path));
    if (fault) { fault.left--; return fault.act(res); }
    // Echoes the token on purpose, to prove that nothing from Instagram's error text leaks out of the app.
    if (!a || a.expired) return fail(400, 190, `Error validating access token: ${token}`);
    if (a.tester === false) return fail(400, 100, `Unsupported request - method type: ${req.method!.toLowerCase()}`);

    if (first === 'me' && second === 'assigned_instagram_accounts') return this.page(res, url, this.sharesNothing ? [] : covered, 25, (x) => ({ id: x.id, username: x.username, name: x.name }));
    if (first === 'me') return fail(400, 100, 'Tried accessing nonexisting field on node type (BusinessIntegrationSystemUser)');
    if (['media', 'conversations', 'messages'].includes(second) && first !== a.id) return fail(400, 100, 'Object does not exist', 33);
    if (second === 'media') {
      const posts = a.posts.filter((p) => !p.deleted).sort((x, y) => y.at - x.at).slice(0, Number(url.searchParams.get('limit') ?? 25));
      return reply(res, 200, { data: posts.map((p) => ({ id: p.id, caption: p.caption, media_type: p.type, permalink: `https://www.instagram.com/p/${p.id}/`, timestamp: iso(p.at), comments_count: a.comments.filter((c) => c.mediaId === p.id && !c.deleted).length })) });
    }
    if (second === 'comments') {
      if (!a.permissions.has('comments')) return fail(403, 10, 'Application does not have permission for this action');
      const post = a.posts.find((p) => p.id === first);
      if (!post || post.deleted) return fail(400, 100, `Unsupported get request. Object with ID '${first}' does not exist`, 33);
      const list = a.comments.filter((c) => c.mediaId === first && !c.deleted).sort((x, y) => y.at - x.at || Number(y.id) - Number(x.id));
      return this.page(res, url, list, 50, (c) => ({
        id: c.id, text: c.text, timestamp: iso(c.at),
        ...(c.ours ? { username: a.username, from: { id: a.id, username: a.username } } : c.person ? { username: c.person.username, ...(this.hideCommenterId ? {} : { from: { id: c.person.id, username: c.person.username } }) } : {}),
      }));
    }
    if (second === 'replies' && req.method === 'POST') {
      const comment = a.comments.find((c) => c.id === first);
      if (!comment || comment.deleted) return fail(400, 100, 'Object does not exist', 33);
      const id = this.id();
      a.comments.push({ id, mediaId: 'reply', person: null, text: body.message, at: this.now(), ours: a.username });
      this.sent.push({ account: a.username, kind: 'public', to: comment.id, text: body.message, button: null, link: null, at: this.now() });
      return reply(res, 200, { id });
    }
    if (second === 'conversations' || second === 'messages' || first.startsWith('t_') || first.startsWith('m_')) {
      if (!a.permissions.has('messages')) return fail(403, 10, 'Application does not have permission for this action');
    }
    if (second === 'conversations') {
      const last = new Map<string, number>();
      for (const m of a.messages) { const other = m.from === a.id ? m.to : m.from; last.set(other, Math.max(last.get(other) ?? 0, m.at)); }
      return this.page(res, url, [...last].sort((x, y) => y[1] - x[1]), 25, ([person, at]) => ({ id: `t_${person}`, updated_time: iso(at) }));
    }
    if (first.startsWith('t_')) {
      const person = first.slice(2);
      const list = a.messages.filter((m) => m.from === person || m.to === person).sort((x, y) => y.at - x.at || a.messages.indexOf(y) - a.messages.indexOf(x));
      return reply(res, 200, { id: first, messages: { data: list.slice(0, 20).map((m) => (this.dropSender ? { id: m.id, created_time: iso(m.at) } : this.shape(a, m))) } });
    }
    if (first.startsWith('m_')) {
      const m = a.messages.find((x) => x.id === first);
      return m ? reply(res, 200, this.shape(a, m)) : fail(400, 100, 'This message has been deleted', 33);
    }
    if (second === 'messages' && req.method === 'POST') return this.receive(a, body, res, fail);
    if (!second) {
      const person = [...a.people.values()].find((p) => p.id === first);
      if (!person || person.blocked) return fail(400, 100, 'No matching user found', 2018001);
      if (!a.messages.some((m) => m.from === person.id)) return fail(400, 230, 'User consent is required to access user profile');
      return reply(res, 200, { id: person.id, name: person.name, username: person.username, is_user_follow_business: person.follows });
    }
    return fail(400, 100, 'Unknown path');
  }

  private shape(a: FakeAccount, m: FakeMessage) {
    const name = (id: string) => (id === a.id ? a.username : [...a.people.values()].find((p) => p.id === id)?.username);
    return { id: m.id, created_time: iso(m.at), from: { id: m.from, username: name(m.from) }, to: { data: [{ id: m.to, username: name(m.to) }] }, message: m.text };
  }

  private receive(a: FakeAccount, body: any, res: ServerResponse, fail: (s: number, c: number, m: string, sub?: number) => void): void {
    const template = body.message?.attachment?.payload;
    const text = template?.text ?? body.message?.text;
    const button = body.message?.quick_replies?.[0]?.title ?? null;
    const link = template?.buttons?.[0]?.url ?? null;
    if (!text || Buffer.byteLength(text) > 1000 || (template && [...text].length > 640)) return fail(400, 100, 'Invalid parameter');
    let person: FakePerson | undefined | null;
    let kind: 'private' | 'dm' = 'dm';
    if (body.recipient?.comment_id) {
      kind = 'private';
      const comment = a.comments.find((c) => c.id === body.recipient.comment_id);
      if (!comment || comment.deleted || this.now() - comment.at > 7 * DAY) return fail(400, 100, 'The comment is invalid for a private reply', 2534025);
      if (comment.replied) return fail(400, 10900, 'Activity already replied to');
      if (comment.person?.privacy) return fail(400, 10903, 'This user cannot reply to this activity');
      if (this.refuseButtonsInFirstMessage && (button || link)) return fail(400, 100, 'Invalid parameter');
      comment.replied = true;
      person = comment.person;
    } else {
      person = [...a.people.values()].find((p) => p.id === body.recipient?.id);
      if (!person || person.blocked) return fail(400, 551, 'This person isn\'t available right now.', 1545041);
      const last = Math.max(0, ...a.messages.filter((m) => m.from === person!.id).map((m) => m.at));
      if (this.now() - last > DAY) return fail(403, 10, 'This message is sent outside of allowed window.', 2534022);
    }
    const messageId = `m_${this.id()}`;
    if (person) a.messages.push({ id: this.threadIdsDiffer ? `m_other${this.n++}` : messageId, from: a.id, to: person.id, text, at: this.now() });
    this.sent.push({ account: a.username, kind, to: person?.username ?? '?', text, button, link, at: this.now() });
    reply(res, 200, { recipient_id: person?.id, message_id: messageId });
  }

  private page<T>(res: ServerResponse, url: URL, list: T[], fallback: number, shape: (row: T) => unknown): void {
    const size = Math.min(Number(url.searchParams.get('limit') ?? fallback), 50);
    const from = Number(Buffer.from(url.searchParams.get('after') ?? '', 'base64').toString() || 0);
    const slice = list.slice(from, from + size);
    const more = from + size < list.length;
    reply(res, 200, { data: slice.map(shape), ...(slice.length ? { paging: { cursors: { before: 'x', after: Buffer.from(String(from + size)).toString('base64') }, ...(more ? { next: 'https://graph.facebook.com/next' } : {}) } } : {}) });
  }
}

function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

// ---- run by hand: node test/fake-instagram.ts [port]
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fake = new FakeInstagram();
  const now = Date.now();
  const a = fake.addAccount('northside.studio', 'Northside Studio');
  a.token = `EAAfakenorthside${'0'.repeat(40)}`;
  const b = fake.addAccount('second.brand', 'Second Brand');
  b.token = `EAAfakesecond${'0'.repeat(40)}`;
  const guide = fake.post(a, 'The five numbers every founder should know before a first meeting. Comment GUIDE and we will send you the full sheet.', now - 5 * 3_600_000);
  fake.post(a, 'Behind the scenes from last week\'s filming day.', now - 3 * DAY, 'CAROUSEL_ALBUM');
  fake.post(a, 'What does a good first hire look like?', now - 9 * DAY, 'IMAGE');
  fake.post(a, 'Three questions to ask before you sign a term sheet.', now - 40 * DAY);
  fake.post(b, 'We are open again on Monday.', now - 2 * DAY, 'IMAGE');
  fake.comment(a, guide, fake.person(a, 'old.timer', 'Old Timer'), 'Guide please', now - 3 * 3_600_000);
  const url = await fake.start(Number(process.argv[2] ?? 8799));
  // A second small port lets you act as the public: curl 'localhost:8798/comment?who=jamie&text=guide'
  createServer((req, res) => {
    const q = new URL(req.url!, 'http://x');
    const account = fake.accounts.find((x) => x.username === (q.searchParams.get('account') ?? a.username))!;
    const who = fake.person(account, q.searchParams.get('who') ?? 'jamie.okafor', q.searchParams.get('name') ?? undefined, q.searchParams.get('follows') !== 'no');
    if (q.searchParams.has('follows')) who.follows = q.searchParams.get('follows') !== 'no';
    const text = q.searchParams.get('text') ?? 'guide';
    if (q.pathname === '/comment') fake.comment(account, account.posts[Number(q.searchParams.get('post') ?? 0)], who, text);
    if (q.pathname === '/say') fake.say(account, who, text);
    if (q.pathname === '/post') fake.post(account, text);
    reply(res, 200, { sent: fake.sent, calls: fake.calls.length });
  }).listen(Number(process.argv[3] ?? 8798), '127.0.0.1');
  console.log(`Pretend Instagram on ${url}\nTokens to paste:\n  ${a.token}\n  ${b.token}`);
}
