import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { Db } from '../src/db.ts';
import { Engine } from '../src/engine.ts';
import { InstagramClient } from '../src/instagram.ts';
import { TokenStore } from '../src/secrets.ts';
import { quietLog, type Log } from '../src/log.ts';
import type { Account, AutomationConfig, Outbox } from '../src/types.ts';
import { createAutomation, switchOn } from '../src/automations.ts';
import { blankConfig } from '../public/js/shared.js';
import { FakeInstagram, type FakeAccount, type FakePost } from './fake-instagram.ts';

export const START = Date.UTC(2026, 11, 25, 9, 0, 0);
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export class FakeClock {
  t = START;
  now = () => this.t;
  sleep = async (ms: number) => { this.t += ms; };
  forward(ms: number) { this.t += ms; }
}

export function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'dmdesk-test-'));
  after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends any[] ? T[K] : DeepPartial<T[K]>) : T[K] };

export function config(changes: DeepPartial<AutomationConfig> = {}): AutomationConfig {
  const base = blankConfig(changes.trigger?.type ?? 'comment') as any;
  base.trigger.keywords = ['guide'];
  base.final.linkUrl = 'https://example.com/guide';
  for (const [key, value] of Object.entries(changes)) base[key] = value && typeof value === 'object' && !Array.isArray(value) ? { ...base[key], ...value } : value;
  return base;
}

/** One account, one post, a pretend Instagram and a clock we move by hand. */
export async function world(options: { live?: boolean; log?: Log; home?: string } = {}) {
  const clock = new FakeClock();
  const fake = new FakeInstagram(clock.now);
  await fake.start();
  after(() => fake.stop());
  const ig: FakeAccount = fake.addAccount('northside.studio', 'Northside Studio');
  const post: FakePost = fake.post(ig, 'Comment GUIDE', START - HOUR);
  const home = options.home ?? tempHome();
  const tokens = new TokenStore(home);
  tokens.set(ig.id, ig.token);
  let db = new Db(join(home, 'dmdesk.sqlite'));
  after(() => { try { db.close(); } catch { /* closed by the test */ } });
  const { id: accountId } = db.run(`INSERT INTO accounts (ig_user_id, username, name, mode, connected_at, token_saved_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ig.id, ig.username, ig.name, options.live === false ? 'test' : 'live', clock.now(), clock.now());

  const build = (database: Db): Engine => {
    const engine: Engine = new Engine({
      db: database, clock, log: options.log ?? quietLog,
      instagram: (account: Account) => {
        const token = tokens.get(account.ig_user_id);
        return token ? new InstagramClient({
          base: fake.url, version: 'v27.0', token, igUserId: account.ig_user_id, clock, timeoutMs: 150,
          onCall: () => engine.noteCall(account.id), onUsage: (p, w) => engine.noteUsage(account.id, p, w),
        }) : null;
      },
    });
    return engine;
  };

  const w = {
    clock, fake, ig, post, home, tokens, accountId, db, engine: build(db),
    account: () => w.db.get<Account>('SELECT * FROM accounts WHERE id = ?', accountId)!,
    outbox: () => w.db.all<Outbox>('SELECT * FROM outbox ORDER BY id'),
    runs: () => w.db.all('SELECT * FROM runs ORDER BY id'),
    contact: (username: string) => w.db.get('SELECT * FROM contacts WHERE username = ?', username)!,
    automation: (changes: DeepPartial<AutomationConfig> = {}, days = 0) => {
      const c = config(changes);
      if (c.trigger.type === 'comment' && c.trigger.scope === 'post' && !c.trigger.mediaId) c.trigger.mediaId = post.id;
      const id = createAutomation(w.db, clock.now(), accountId, 'Guide', c);
      switchOn(w.db, clock.now(), id, days);
      return id;
    },
    /** Moves the clock on and runs a check. */
    check: async (ms = MIN) => { clock.forward(ms); await w.engine.tick(); },
    comment: (username: string, text = 'guide', at?: number) => fake.comment(ig, post, fake.person(ig, username), text, at),
    say: (username: string, text: string) => fake.say(ig, fake.person(ig, username), text),
    /** The process stops and starts again on the same data. */
    restart: () => {
      w.db.close();
      db = new Db(join(home, 'dmdesk.sqlite'));
      w.db = db;
      w.engine = build(db);
      return w.engine.recover();
    },
  };
  return w;
}
