import { homedir } from 'node:os';
import { join } from 'node:path';

export interface Bind { host: string; port: number }
export interface Config {
  home: string;
  binds: Bind[];
  /** Host header value to the one web origin allowed for it. Nothing else is answered. */
  origins: Map<string, string>;
  graphBase: string;
  graphVersion: string;
}

const LOCAL = new Set(['127.0.0.1', '[::1]', 'localhost']);

export function parseBinds(value: string): Bind[] {
  const binds = value.split(',').map((s) => s.trim()).filter(Boolean).map((entry) => {
    const match = entry.match(/^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/);
    const port = Number(match?.[2]);
    if (!match || port < 1 || port > 65535) throw new Error(`DMDESK_BIND has an address I cannot read: "${entry}". Use the form 127.0.0.1:8791`);
    if (match[1] === '0.0.0.0' || match[1] === '[::]') {
      throw new Error('DMDESK_BIND must name each address. Listening on every network at once is not allowed.');
    }
    return { host: match[1], port };
  });
  if (!binds.length) throw new Error('DMDESK_BIND is empty.');
  return binds;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const home = env.DMDESK_HOME || join(homedir(), 'Library', 'Application Support', 'DMDesk');
  const binds = parseBinds(env.DMDESK_BIND || '127.0.0.1:8791');
  const origins = new Map<string, string>();
  for (const { host, port } of binds) {
    for (const name of LOCAL.has(host) ? [host, 'localhost'] : [host]) origins.set(`${name}:${port}`.toLowerCase(), `http://${name}:${port}`.toLowerCase());
  }
  // The private address people really use, for example the one "tailscale serve" puts in front of this Mac.
  if (env.DMDESK_ORIGIN) {
    let url: URL;
    try { url = new URL(env.DMDESK_ORIGIN); } catch { throw new Error('DMDESK_ORIGIN must be a full address such as https://my-mac.example.ts.net:8444'); }
    if (!/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username) throw new Error('DMDESK_ORIGIN must be only an address and port, with nothing after it.');
    origins.set(url.host.toLowerCase(), url.origin.toLowerCase());
  }
  const graphBase = (env.DMDESK_GRAPH_BASE || 'https://graph.facebook.com').replace(/\/+$/, '');
  const target = new URL(graphBase);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname);
  if (!(target.protocol === 'https:' && target.hostname === 'graph.facebook.com') && !local) {
    throw new Error('DMDESK_GRAPH_BASE may only be graph.facebook.com, or an address on this Mac for tests.');
  }
  return { home, binds, origins, graphBase, graphVersion: env.DMDESK_GRAPH_VERSION || 'v27.0' };
}
