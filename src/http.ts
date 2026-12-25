import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import type { Clock } from './clock.ts';
import { DAY, HOUR, MINUTE, SECOND } from './clock.ts';
import type { Bind } from './config.ts';
import type { Db } from './db.ts';
import type { Log } from './log.ts';
import { Plain } from './types.ts';

const BODY_LIMIT = 64 * 1024;
const SESSION = 30 * DAY;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};
/** The only files anyone can fetch without signing in. */
const OPEN = new Set(['/login.html', '/styles.css', '/js/login.js', '/js/theme.js', '/icon.svg', '/icon.png', '/rays-light.svg', '/rays-dark.svg', '/app.webmanifest']);
const PAGES = new Set(['/', '/automations', '/inbox', '/people', '/tryout', '/settings']);

export interface Request { params: Record<string, string>; query: URLSearchParams; body: any }
export type Answer = { json?: unknown; file?: { name: string; type: string; text: string } };
export type Route = [method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, handler: (r: Request) => Answer | unknown | Promise<unknown>];

/**
 * Slows down guessing. Every request can reach us through one local proxy, so all callers look alike and an address
 * in a forwarded header could be made up. The count is therefore shared by everyone. People already signed in are not affected.
 */
export class LoginThrottle {
  private failures = 0;
  private lastAt = 0;
  private lockedUntil = 0;
  private clock: Clock;
  constructor(clock: Clock) { this.clock = clock; }

  waitMs(): number {
    return Math.max(0, this.lockedUntil - this.clock.now());
  }
  failed(): void {
    const now = this.clock.now();
    if (now - this.lastAt > 6 * HOUR) this.failures = 0;
    this.lastAt = now;
    if (++this.failures >= 5) this.lockedUntil = now + Math.min(15 * MINUTE, 30 * SECOND * 2 ** (this.failures - 5));
  }
  passed(): void {
    this.failures = 0;
    this.lockedUntil = 0;
  }
}

const hash = (text: string) => createHash('sha256').update(text).digest();

export interface WebOptions { db: Db; clock: Clock; log: Log; origins: Map<string, string>; accessKey: string; publicDir: string; routes: Route[] }

export class Web {
  private o: WebOptions;
  private files = new Map<string, { body: Buffer; type: string; etag: string }>();
  private routes: { method: string; pattern: RegExp; handler: Route[2] }[];
  private servers: Server[] = [];
  private retries = new Set<NodeJS.Timeout>();
  throttle: LoginThrottle;

  constructor(options: WebOptions) {
    this.o = options;
    this.throttle = new LoginThrottle(options.clock);
    // Every file is read once at start and served by exact name, so no request can reach any other file.
    for (const entry of readdirSync(options.publicDir, { recursive: true, withFileTypes: true })) {
      const type = TYPES[extname(entry.name)];
      if (!entry.isFile() || !type || entry.name.startsWith('.')) continue;
      const path = join(entry.parentPath, entry.name);
      const body = readFileSync(path);
      this.files.set(`/${path.slice(options.publicDir.length).replace(/^\/+/, '')}`, { body, type, etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 20)}"` });
    }
    this.routes = options.routes.map(([method, path, handler]) => ({
      method, handler, pattern: new RegExp(`^${path.replace(/[.]/g, '\\.').replace(/:(\w+)/g, '(?<$1>[0-9a-fA-F-]{1,40})')}$`),
    }));
  }

  async listen(binds: Bind[]): Promise<void> {
    for (const [index, bind] of binds.entries()) {
      const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000, maxHeaderSize: 16_384 }, (req, res) => void this.handle(req, res));
      this.servers.push(server);
      const open = () => server.listen(bind.port, bind.host.replace(/^\[|\]$/g, ''));
      await new Promise<void>((done, fail) => {
        server.once('listening', () => { this.o.log('info', `open on http://${bind.host}:${bind.port}`); done(); });
        server.on('error', (error: NodeJS.ErrnoException) => {
          // A second address may not exist yet just after the Mac starts, so keep trying. The first one must work.
          if (index > 0 && error.code === 'EADDRNOTAVAIL') {
            const timer = setTimeout(() => { this.retries.delete(timer); open(); }, 15_000);
            this.retries.add(timer);
            done();
          } else fail(new Error(`Could not open ${bind.host}:${bind.port} (${error.code}).`));
        });
        open();
      });
    }
  }

  async close(): Promise<void> {
    for (const timer of this.retries) clearTimeout(timer);
    await Promise.all(this.servers.map((server) => new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); })));
  }

  // ---------------------------------------------------------------- one request

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
      res.setHeader('Cache-Control', 'no-store');
      await this.route(req, res);
    } catch (error) {
      if (error instanceof Plain) return this.json(res, error.status, { error: error.message });
      this.o.log('error', `${req.method} request failed`, error);
      if (!res.headersSent) this.json(res, 500, { error: 'Something went wrong in DM Desk. Try again, and look at the log if it keeps happening.' });
      else res.destroy();
    }
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Only addresses we were told about are answered. Forwarded headers are never read.
    const host = (req.headers.host ?? '').toLowerCase();
    const origin = this.o.origins.get(host);
    if (!origin) return this.text(res, 421, 'This address is not set up for DM Desk.');
    const secure = origin.startsWith('https:');

    let url: URL;
    try { url = new URL(req.url ?? '/', origin); } catch { return this.text(res, 400, 'Bad address.'); }
    const path = url.pathname;
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (!reading) this.checkSameOrigin(req, origin);

    if (path === '/api/login' && req.method === 'POST') return this.login(req, res, secure);
    const file = this.files.get(path);
    if (reading && file && OPEN.has(path) && path !== '/login.html') return this.file(req, res, file);

    const signedIn = this.signedIn(req, secure);
    if (reading && (path === '/login' || path === '/login.html')) {
      if (!signedIn) return this.file(req, res, this.files.get('/login.html')!);
      return this.redirect(res, '/');
    }
    if (!signedIn) {
      if (path.startsWith('/api/') || !reading) return this.json(res, 401, { error: 'Please sign in again.' });
      return this.redirect(res, '/login');
    }
    if (path === '/api/logout' && req.method === 'POST') {
      this.o.db.run('DELETE FROM web_sessions WHERE hash = ?', signedIn);
      res.setHeader('Set-Cookie', this.cookie('', secure, 0));
      return this.json(res, 200, { ok: true });
    }
    if (!path.startsWith('/api/')) {
      if (!reading) return this.json(res, 405, { error: 'Not allowed.' });
      const page = PAGES.has(path) || /^\/(automations|inbox)\/(new|\d{1,12})$/.test(path) ? this.files.get('/index.html') : path === '/index.html' ? undefined : file;
      return page ? this.file(req, res, page) : this.text(res, 404, 'There is nothing at this address.');
    }

    for (const { method, pattern, handler } of this.routes) {
      const match = method === req.method ? pattern.exec(path) : null;
      if (!match) continue;
      const body = reading ? null : await this.readBody(req);
      const answer = await handler({ params: { ...match.groups }, query: url.searchParams, body }) as Answer | undefined;
      if (answer?.file) {
        res.setHeader('Content-Type', answer.file.type);
        res.setHeader('Content-Disposition', `attachment; filename="${answer.file.name}"`);
        res.end(answer.file.text);
        return;
      }
      return this.json(res, 200, answer?.json ?? { ok: true });
    }
    return this.json(res, 404, { error: 'There is nothing at this address.' });
  }

  /** Three separate signs that a change came from our own page: the origin, the browser's own label, and a header other sites cannot add. */
  private checkSameOrigin(req: IncomingMessage, origin: string): void {
    const site = req.headers['sec-fetch-site'];
    const json = /^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '');
    if (req.headers.origin?.toLowerCase() !== origin || (site !== undefined && site !== 'same-origin') || req.headers['x-dmdesk'] !== '1' || !json) {
      throw new Plain('That request did not come from this page, so it was refused.', 403);
    }
  }

  private async readBody(req: IncomingMessage): Promise<any> {
    if (Number(req.headers['content-length'] ?? 0) > BODY_LIMIT) throw new Plain('That is too large.', 413);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > BODY_LIMIT) throw new Plain('That is too large.', 413);
      chunks.push(chunk as Buffer);
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch { /* answered below */ }
    throw new Plain('That request could not be read.');
  }

  // ---------------------------------------------------------------- signing in

  private async login(req: IncomingMessage, res: ServerResponse, secure: boolean): Promise<void> {
    const { key } = await this.readBody(req);
    const wait = this.throttle.waitMs();
    if (wait > 0) {
      res.setHeader('Retry-After', String(Math.ceil(wait / 1000)));
      const minutes = Math.ceil(wait / MINUTE);
      throw new Plain(`Too many wrong keys. Try again in ${minutes === 1 ? 'a minute' : `${minutes} minutes`}.`, 429);
    }
    const given = typeof key === 'string' ? key.trim().toLowerCase().replace(/[\s-]+/g, '') : '';
    // Both sides are hashed first, so the comparison always takes the same time whatever was typed.
    if (!timingSafeEqual(hash(given), hash(this.o.accessKey.toLowerCase().replace(/[\s-]+/g, '')))) {
      this.throttle.failed();
      throw new Plain('That is not the access key.', 401);
    }
    this.throttle.passed();
    const token = randomBytes(32).toString('base64url');
    const now = this.o.clock.now();
    this.o.db.run('INSERT INTO web_sessions (hash, created_at, expires_at) VALUES (?, ?, ?)', hash(token).toString('hex'), now, now + SESSION);
    res.setHeader('Set-Cookie', this.cookie(token, secure, SESSION / 1000));
    this.json(res, 200, { ok: true });
  }

  /** Over the private https address the cookie is Secure and carries the __Host- prefix. Plain http on this Mac cannot use either. */
  private cookie(value: string, secure: boolean, seconds: number): string {
    return `${secure ? '__Host-dmdesk' : 'dmdesk'}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure ? '; Secure' : ''}`;
  }

  private signedIn(req: IncomingMessage, secure: boolean): string | null {
    const name = secure ? '__Host-dmdesk' : 'dmdesk';
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [key, value] = part.trim().split('=');
      if (key !== name || !value) continue;
      const digest = hash(value).toString('hex');
      if (this.o.db.get('SELECT 1 AS x FROM web_sessions WHERE hash = ? AND expires_at > ?', digest, this.o.clock.now())) return digest;
    }
    return null;
  }

  // ---------------------------------------------------------------- answering

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  }

  private text(res: ServerResponse, status: number, body: string): void {
    res.statusCode = status;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(body);
  }

  private redirect(res: ServerResponse, to: string): void {
    res.statusCode = 303;
    res.setHeader('Location', to);
    res.end();
  }

  private file(req: IncomingMessage, res: ServerResponse, file: { body: Buffer; type: string; etag: string }): void {
    res.setHeader('Content-Type', file.type);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', file.etag);
    if (req.headers['if-none-match'] === file.etag) { res.statusCode = 304; res.end(); return; }
    res.end(req.method === 'HEAD' ? undefined : file.body);
  }
}
