// What every page shares: the accounts, which one is being looked at, and moving between pages.
import { api, button, dialog, h, toast } from './dom.js';

export const store = { state: null, account: null, leaving: null };
const listeners = new Set();
export const onState = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export async function refresh() {
  store.state = await api('GET', '/state');
  store.drift = Date.now() - store.state.now;
  if (store.account && !store.state.accounts.some((a) => a.id === store.account)) store.account = null;
  for (const fn of listeners) fn(store.state);
  return store.state;
}
export function chooseAccount(id) {
  store.account = id;
  try { localStorage.setItem('account', id ?? ''); } catch { /* private window */ }
}
try { store.account = Number(localStorage.getItem('account')) || null; } catch { /* private window */ }

export const accountOf = (id) => store.state.accounts.find((a) => a.id === id);
/** The account a new thing belongs to when none has been picked. */
export const currentAccount = () => accountOf(store.account) ?? store.state.accounts[0];
export const scope = (extra = {}) => { const q = new URLSearchParams({ ...(store.account ? { account: store.account } : {}), ...extra }).toString(); return q ? `?${q}` : ''; };

export async function go(path, replace = false) {
  if (store.leaving && !(await store.leaving())) return;
  store.leaving = null;
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  dispatchEvent(new Event('page'));
}
export const link = (href, props, ...children) => h('a', { href, onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); void go(href); }, ...props }, ...children);

/** A bar at the side of a ticket that names the brand, so accounts can be told apart without colour. */
export function spine(accountId) {
  if (store.state.accounts.length < 2) return null;
  const index = store.state.accounts.findIndex((a) => a.id === accountId);
  return h('span', { class: `spine b${index % 4}`, title: `@${accountOf(accountId)?.username}` }, h('span', null, (accountOf(accountId)?.username ?? '').split(/[._]/)[0].slice(0, 9)));
}
export const spined = () => (store.state.accounts.length > 1 ? 'sp' : '');

export async function goLive(account) {
  const info = await api('GET', `/accounts/${account.id}/golive`);
  const list = info.automations;
  dialog(`Go live on @${info.username}?`, [
    h('p', null, 'From now on real messages will be sent to real people. Only comments and messages that arrive after this moment count.'),
    h('p', { class: 'caps gap' }, list.length ? `${list.length} will start` : 'Nothing will start yet'),
    list.length ? h('ul', { class: 'list' }, list.map((a) => h('li', { class: 'item' }, h('b', null, a.name), h('div', { class: 'small' }, listens(a))))) : h('p', { class: 'small' }, 'No automation is on for this account. Switch one on when you are ready.'),
    h('p', { class: 'small gap' }, `At most ${info.caps.cap_private_hour} first messages an hour and ${info.caps.cap_day.toLocaleString('en-GB')} of everything in a day. You can change this in Settings.`),
  ], [['Go live', async () => { await api('POST', `/accounts/${account.id}/mode`, { mode: 'live', confirm: info.username }); await refresh(); toast(`@${info.username} is live.`); dispatchEvent(new Event('page')); }]]);
}
export async function goTest(account) {
  await api('POST', `/accounts/${account.id}/mode`, { mode: 'test' });
  await refresh();
  toast(`@${account.username} is back in test mode. Nothing will be sent.`);
  dispatchEvent(new Event('page'));
}

export function listens(a) {
  const t = a.config.trigger;
  const words = t.match === 'any' ? 'Any comment' : t.keywords.length ? t.keywords.map((k) => `\u201c${k}\u201d`).join(', ') : 'No keyword yet';
  if (t.type === 'dm') return `${words} in a message`;
  if (t.scope === 'any') return `${words} on any post`;
  if (t.scope === 'next') return a.post ? `${words} on \u201c${short(a.post.caption)}\u201d` : `${words} on the next post you publish`;
  return `${words} on ${a.post?.caption ? `\u201c${short(a.post.caption)}\u201d` : 'one post'}`;
}
export const short = (text, n = 44) => { const t = [...String(text ?? '').replace(/\s+/g, ' ').trim()]; return t.length > n ? `${t.slice(0, n).join('').trim()}\u2026` : t.join('') || 'a post without words'; };

export function status(a) {
  if (a.status === 'on') return a.waitingForPost ? ['draft', 'Waiting for your next post'] : a.mode === 'live' ? ['running', 'On'] : ['testing', 'On, test mode'];
  return { draft: ['draft', 'Not on yet'], paused: ['paused', 'Paused'], archived: ['put_away', 'Archived'] }[a.status];
}
export const connectFirst = () => h('div', { class: 'plate empty' }, h('h2', null, 'Connect an Instagram account first'), h('p', null, 'It takes about ten minutes, once for each account. Settings shows the steps.'), button('Open Settings', () => go('/settings'), 'ink'));
