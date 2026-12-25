import { api, button, dialog, doing, fill, h, icon, picker, sign, toast, until, when } from './dom.js';
import { accountOf, chooseAccount, go, link, onState, refresh, store } from './store.js';
import { home } from './home.js';
import { automation, automations } from './automations.js';
import { editor } from './editor.js';
import { inbox } from './inbox.js';
import { people } from './people.js';
import { tryout } from './tryout.js';
import { settings } from './settings.js';

const NAV = [['/', 'Home', 'home'], ['/automations', 'Automations', 'automations'], ['/inbox', 'Inbox', 'inbox'], ['/people', 'People', 'people'], ['/tryout', 'Try it out', null], ['/settings', 'Settings', 'settings']];
const PAGES = [
  [/^\/$/, home], [/^\/automations$/, automations], [/^\/automations\/new$/, () => editor(null)], [/^\/automations\/(\d+)$/, automation],
  [/^\/inbox(?:\/(\d+))?$/, inbox], [/^\/people$/, people], [/^\/tryout$/, tryout], [/^\/settings$/, settings],
];

const side = h('nav', { class: 'side glass', 'aria-label': 'Pages' });
const bar = h('div', { class: 'bar' });
const banner = h('div', { hidden: true });
const page = h('main', { id: 'main', class: 'main', tabindex: '-1' });
const tabs = h('nav', { class: 'tabs glass', 'aria-label': 'Pages' });
let current = { el: page };
let turn = 0;

const isAt = (href) => (href === '/' ? location.pathname === '/' : location.pathname.startsWith(href));
const count = (href, s) => (href === '/' ? s.needs : href === '/inbox' ? s.inboxNeeds || s.unread : 0);

function frame(s) {
  const badge = (href) => count(href, s) > 0 && h('span', { class: 'badge' }, String(count(href, s)), h('span', { class: 'sr' }, href === '/' ? ' need you' : ' to look at'));
  const shown = store.account ? [accountOf(store.account)] : s.accounts;
  const last = Math.max(0, ...shown.map((a) => a.lastCheck ?? 0));
  const next = Math.min(...shown.map((a) => a.nextCheck ?? Infinity));
  fill(side, h('div', { class: 'word' }, 'DM Desk'),
    h('div', { class: 'nav' }, NAV.map(([href, name]) => link(href, { 'aria-current': isAt(href) ? 'page' : null }, name, badge(href)))),
    s.accounts.length > 0 && h('div', { class: 'foot' },
      h('div', { class: 'frow' }, h('span', { class: 'caps' }, 'Checked'), h('span', null, when(last, s.now))),
      h('div', { class: 'frow' }, h('span', { class: 'caps' }, 'Next'), h('span', null, s.stopped ? 'stopped' : Number.isFinite(next) ? until(next, s.now) : 'not running')),
      h('div', { class: 'frow' }, h('span', { class: 'caps' }, 'Sending'), h('span', null, s.stopped ? 'stopped' : shown.every((a) => a.mode === 'test') ? 'test mode' : shown.some((a) => a.mode === 'test') ? 'some live' : 'live'))));
  fill(tabs, NAV.filter(([, , i]) => i).map(([href, name, i]) => link(href, { 'aria-current': isAt(href) ? 'page' : null }, icon(i), name, badge(href))));
  fill(bar, h('div', { class: 'topbar glass' }, s.accounts.length > 1
    ? picker([[null, 'All accounts'], ...s.accounts.map((a) => [a.id, a.username])], store.account, (id) => { chooseAccount(id); frame(store.state); show(); }, 'seg', 'Account')
    : h('span', { class: 'name' }, s.accounts[0] ? `@${s.accounts[0].username}` : 'DM Desk')),
  s.accounts.length > 0 && (s.stopped ? button('Start again', startAgain, 'ink') : button([sign('needs'), 'Stop'], stopAll, 'glass', { title: 'Stop everything that is automatic, straight away' })));
  banner.hidden = !s.stopped;
  if (s.stopped) fill(banner, h('div', { class: 'plate notice black' }, h('div', { class: 'grow' }, h('b', null, 'Everything is stopped'), h('p', { class: 'small' }, `Since ${when(s.stopped, s.now)}. Nothing is sent and nothing is waiting to be sent.`)), button('Start again', startAgain)));
}
async function stopAll() {
  await api('POST', '/stop');
  await refresh();
  toast('Stopped. Nothing more will be sent.');
}
function startAgain() {
  dialog('Start again?', h('p', null, 'Your automations carry on with comments and messages that arrive from now. Anything that came in while everything was stopped will not be answered automatically.'),
    [['Start again', async () => { await api('POST', '/start'); await refresh(); toast('Started.'); show(); }]]);
}

async function show() {
  const mine = ++turn;
  current.done?.();
  const path = location.pathname;
  for (const [pattern, make] of PAGES) {
    const match = pattern.exec(path);
    if (!match) continue;
    let made;
    try { made = await make(match[1] ? Number(match[1]) : null); } catch (error) {
      made = { title: 'Something went wrong', el: h('div', { class: 'plate empty' }, h('h2', null, 'This page could not be opened'), h('p', null, error.message), button('Try again', show, 'ink')) };
    }
    if (mine !== turn) { made.done?.(); return; }
    current = made;
    fill(page, banner, made.el);
    document.title = `${made.title} \u00b7 DM Desk`;
    frame(store.state);
    return;
  }
  void go('/', true);
}

addEventListener('page', () => { scrollTo(0, 0); void show(); });
let here = location.pathname;
addEventListener('popstate', async () => {
  if (store.leaving) {
    const to = location.pathname;
    history.pushState(null, '', here);
    if (!(await store.leaving())) return;
    store.leaving = null;
    history.replaceState(null, '', to);
  }
  void show();
});
addEventListener('page', () => { here = location.pathname; });
addEventListener('beforeunload', (e) => { if (store.leaving) e.preventDefault(); });

async function beat() {
  if (document.hidden) return;
  try { await refresh(); await current.refresh?.(); } catch { /* the next beat tries again */ }
}

document.getElementById('app').append(h('div', { class: 'shell' }, side, h('div', { class: 'main' }, bar, page)), tabs);
onState(frame);
await doing(null, refresh);
if (store.state) await show();
else fill(page, h('div', { class: 'plate empty' }, h('h2', null, 'DM Desk did not answer'), h('p', null, 'Check that the Mac is on and connected, then try again.'), button('Try again', () => location.reload(), 'ink')));
setInterval(beat, 8000);
document.addEventListener('visibilitychange', beat);
