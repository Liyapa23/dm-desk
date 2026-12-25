import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apiRoutes } from './api.ts';
import { realClock, HOUR, type Clock } from './clock.ts';
import { loadConfig, type Config } from './config.ts';
import { Db } from './db.ts';
import { Engine } from './engine.ts';
import { Web } from './http.ts';
import { InstagramClient, type Instagram } from './instagram.ts';
import { consoleLog, type Log } from './log.ts';
import { loadAccessKey, lockHome, privateDir, TokenStore } from './secrets.ts';
import { Simulator } from './simulator.ts';
import type { Account } from './types.ts';
import { dailyBackup, tidy } from './upkeep.ts';

export interface Running { web: Web; engine: Engine; db: Db; keyPath: string; stop: () => Promise<void> }

export async function startDesk(config: Config, options: { clock?: Clock; log?: Log; checking?: boolean } = {}): Promise<Running> {
  const clock = options.clock ?? realClock;
  const log = options.log ?? consoleLog;
  process.umask(0o077);
  const home = privateDir(config.home);
  const unlock = lockHome(home);
  try {
    const access = loadAccessKey(home);
    const tokens = new TokenStore(home);
    const db = new Db(join(home, 'dmdesk.sqlite'));

    // One client for each token, so the spacing between conversation calls carries over from check to check.
    const clients = new Map<number, { token: string; client: InstagramClient }>();
    const common = { base: config.graphBase, version: config.graphVersion, clock };
    const instagram = (account: Account): Instagram | null => {
      const token = tokens.get(account.ig_user_id);
      if (!token) return null;
      const have = clients.get(account.id);
      if (have?.token === token) return have.client;
      const client = new InstagramClient({ ...common, token, igUserId: account.ig_user_id, onCall: () => engine.noteCall(account.id), onUsage: (percent, wait) => engine.noteUsage(account.id, percent, wait) });
      clients.set(account.id, { token, client });
      return client;
    };
    const connect = (token: string) => new InstagramClient({ ...common, token, igUserId: null });

    const engine = new Engine({ db, clock, log, instagram });
    const unsure = engine.recover();
    if (unsure) log('warn', `${unsure} message(s) were being sent when DM Desk last stopped. They are marked for you to check.`);

    const web = new Web({
      db, clock, log, origins: config.origins, accessKey: access.key, publicDir: join(import.meta.dirname, '..', 'public'),
      routes: apiRoutes({ db, clock, tokens, engine, connect, instagram, simulator: new Simulator(db, clock) }),
    });

    const upkeep = () => {
      try { dailyBackup(db, home, clock); tidy(db, clock); } catch (error) { log('error', 'daily upkeep failed', error); }
    };
    upkeep();
    const timer = setInterval(upkeep, HOUR);
    await web.listen(config.binds);
    if (options.checking !== false) engine.start();
    if (access.created) log('info', `a new access key was made. Read it with: cat "${access.path}"`);

    let stopping: Promise<void> | null = null;
    const stop = () => (stopping ??= (async () => {
      clearInterval(timer);
      await web.close();
      await engine.stop();
      db.close();
      unlock();
    })());
    return { web, engine, db, keyPath: access.path, stop };
  } catch (error) {
    unlock();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const desk = await startDesk(loadConfig());
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void desk.stop().then(() => process.exit(0)));
  } catch (error) {
    consoleLog('error', 'DM Desk could not start', error);
    process.exit(1);
  }
}
