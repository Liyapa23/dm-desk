import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { guardSecret } from './log.ts';

export function privateDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

export function writePrivate(path: string, text: string): void {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  const file = openSync(temp, 'wx', 0o600);
  try {
    writeSync(file, text);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(temp, path);
}

/** Tokens live in one private file, never in the database and never under public/. */
export class TokenStore {
  private path: string;
  private tokens: Record<string, string>;

  constructor(home: string) {
    this.path = join(privateDir(join(home, 'secrets')), 'tokens.json');
    this.tokens = existsSync(this.path) ? JSON.parse(readFileSync(this.path, 'utf8')) : {};
    if (existsSync(this.path)) chmodSync(this.path, 0o600);
    for (const token of Object.values(this.tokens)) guardSecret(token);
  }

  get(igUserId: string): string | null {
    return this.tokens[igUserId] ?? null;
  }

  set(igUserId: string, token: string): void {
    guardSecret(token);
    this.save({ ...this.tokens, [igUserId]: token });
  }

  remove(igUserId: string): void {
    const { [igUserId]: _gone, ...rest } = this.tokens;
    this.save(rest);
  }

  /** The file first, so what is in use is never ahead of what is saved. */
  private save(tokens: Record<string, string>): void {
    writePrivate(this.path, JSON.stringify(tokens));
    this.tokens = tokens;
  }
}

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

function newAccessKey(): string {
  // 30 characters from 31 symbols, about 148 bits, in groups that can be typed on a phone.
  let out = '';
  while (out.length < 30) for (const byte of randomBytes(40)) if (byte < 248 && out.length < 30) out += ALPHABET[byte % 31];
  return out.match(/.{5}/g)!.join('-');
}

export function loadAccessKey(home: string): { key: string; path: string; created: boolean } {
  const path = join(privateDir(join(home, 'secrets')), 'access-key.txt');
  let created = false;
  if (!existsSync(path)) {
    writePrivate(path, `${newAccessKey()}\n`);
    created = true;
  }
  chmodSync(path, 0o600);
  const key = readFileSync(path, 'utf8').trim();
  if (key.replace(/-/g, '').length < 20) throw new Error(`The access key in ${path} is too short. Delete the file and start again to get a new one.`);
  guardSecret(key);
  return { key, path, created };
}

/**
 * Two copies running on the same data could answer the same comment twice, so the running copy holds an
 * exclusive lock on a tiny file. macOS lets go of it by itself if the process dies.
 */
export function lockHome(home: string): () => void {
  const db = new DatabaseSync(join(home, 'running.lock'));
  try {
    db.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = DELETE; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;');
  } catch {
    db.close();
    throw new Error('DM Desk is already running with this data folder. Stop the other copy first.');
  }
  return () => db.close();
}
