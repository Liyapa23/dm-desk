import { api, button, dialog, fill, h, many, picker, section, shortDate, sign, state, toast } from './dom.js';
import { goLive, goTest, refresh, store } from './store.js';
import { health } from './home.js';

export async function settings() {
  const list = h('div', { class: 'stack' });
  const again = async () => { await refresh(); draw(); };
  const addTitle = h('div', null);
  const draw = () => {
    const s = store.state;
    fill(addTitle, section(s.accounts.length ? 2 : 1, s.accounts.length ? 'Add another account' : 'Connect an account'));
    fill(list, s.accounts.length > 0 && section(1, 'Instagram accounts'), s.accounts.map((a) => h('div', { class: 'plate' },
      h('div', { class: 'pad row' }, h('div', { class: 'txt' }, h('b', null, `@${a.username}`), h('span', { class: 'small' }, a.name && a.name !== a.username ? a.name : `Connected ${shortDate(a.connectedAt)}`)), state(a.mode === 'live' ? 'running' : 'testing', a.mode === 'live' ? 'Live' : 'Test mode')),
      a.token.state !== 'ok' && h('div', { class: 'notice line-top' }, sign('failed'), h('div', { class: 'grow' }, h('b', null, 'This account is disconnected'), h('p', { class: 'small' }, a.token.problem ?? 'Generate a new token on Meta\u2019s page and paste it here.')), button('Paste a new token', () => tokenDialog(a, again), 'ink')),
      h('div', { class: 'notice line-top' }, h('div', { class: 'grow' }, h('b', null, a.mode === 'live' ? 'Live: real people receive messages' : 'Test mode: nobody receives anything'), h('p', { class: 'small' }, a.mode === 'live' ? 'Going back to test mode drops anything still waiting to be sent.' : 'Going live starts everything that is on for this account. You see the list first.')),
        a.mode === 'live' ? button('Back to test mode', async () => { await goTest(a); draw(); }) : button('Go live', () => goLive(a), 'ink')),
      h('div', { class: 'notice line-top' }, h('div', { class: 'grow' }, h('b', null, `Token: added ${shortDate(a.token.savedAt)}`), h('p', { class: 'small' }, 'It does not run out. It stops if the account moves to another business portfolio or the app is removed there.')), button('Replace', () => tokenDialog(a, again), 'line')),
      h('div', { class: 'notice line-top' }, h('div', { class: 'grow' }, h('b', null, 'Limits'), h('p', { class: 'small' }, `${a.caps.cap_private_hour} first messages, ${a.caps.cap_dm_hour} messages and ${a.caps.cap_public_hour} public replies an hour. ${a.caps.cap_day.toLocaleString('en-GB')} in a day.`)), button('Change', () => capsDialog(a, again), 'line')),
      h('div', { class: 'pad row line-top' }, button('Check now', async () => { await api('POST', `/accounts/${a.id}/check`); await again(); toast('Checked.'); }), button('Disconnect', () => removeDialog(a, again), 'line')))));
  };
  draw();
  let theme = 'auto';
  try { theme = localStorage.getItem('theme') ?? 'auto'; } catch { /* private window */ }
  const field = h('input', { class: 'in', type: 'password', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'Paste the token here', 'aria-label': 'Instagram token' });
  const connect = button('Connect', async () => {
    if (!field.value.trim()) return field.focus();
    try { const { ids } = await api('POST', '/accounts', { token: field.value }); await again(); toast(`${store.state.accounts.filter((a) => ids.includes(a.id)).map((a) => `@${a.username} (${a.mode === 'live' ? 'live' : 'test mode'})`).join(', ')} connected.`); } finally { field.value = ''; }
  }, 'ink');
  const how = (no, title, text) => h('li', null, h('span', { class: 'no' }, String(no)), h('div', null, h('b', null, title), h('div', { class: 'small' }, text)));
  return { title: 'Settings', refresh: () => { draw(); }, el: h('div', { class: 'main' }, h('div', { class: 'head' }, h('h1', null, 'Settings')),
    h('div', { class: 'cols' }, h('div', null, list, addTitle, h('div', { class: 'plate block' }, h('div', { class: 'row nowrap' }, field, connect), h('p', { class: 'hint' }, 'The token is checked with Instagram, then kept in a private file on this Mac. It is never shown again. Do not send it to anyone.'),
        h('ol', { class: 'steps gap' }, how(1, 'Make the account professional', 'In the Instagram app: Settings, Account type and tools, Switch to professional account. It must also be public.'),
          how(2, 'Open Meta\u2019s developer page', ['Go to ', h('a', { href: 'https://developers.facebook.com/apps/', target: '_blank', rel: 'noreferrer' }, 'developers.facebook.com/apps'), ' and open your app, or create one. SETUP-INSTAGRAM.md in the DM Desk folder has every click.']),
          how(3, 'Generate the token', 'Under Use cases, Manage messaging & content on Instagram, API setup with Unified login: add the account and press Generate token. It is shown once. Copy it and paste it above.')))),
    h('div', null, section('', 'This app'), h('div', { class: 'plate' },
      h('div', { class: 'pad row' }, h('b', { class: 'txt' }, 'Colours'), picker([['auto', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']], theme, (v) => { try { if (v === 'auto') localStorage.removeItem('theme'); else localStorage.setItem('theme', v); } catch { /* private window */ } dispatchEvent(new Event('themechange')); }, 'pick', 'Colours')),
      h('div', { class: 'pad line-top' }, h('b', null, 'Where everything is kept'), h('p', { class: 'small' }, 'On this Mac only, in Library, Application Support, DMDesk. A safety copy is made every day and the last 14 are kept.')),
      h('div', { class: 'pad row line-top' }, h('div', { class: 'txt' }, h('b', null, 'This browser is signed in'), h('span', { class: 'small' }, 'For 30 days, then it asks for the access key again.')), button('Sign out', async () => { await api('POST', '/logout'); location.replace('/login'); }))),
    store.state.accounts.length > 0 && [section('', 'Health'), h('div', { class: 'stack' }, store.state.accounts.map((a) => health(a, store.state)))]))) };
}

function tokenDialog(a, then) {
  const field = h('input', { class: 'in', type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'New token', placeholder: 'Paste the new token' });
  dialog(`New token for @${a.username}`, [field, h('p', { class: 'hint' }, 'Generate it on Meta\u2019s page, in the same place as the first one. Automations and people stay as they are.')], [['Save', async () => { try { await api('POST', `/accounts/${a.id}/token`, { token: field.value }); } finally { field.value = ''; } await then(); toast('Connected.'); }]]);
}
function capsDialog(a, then) {
  const now = { ...a.caps };
  const row = (key, name, hint) => h('label', { class: 'f' }, h('span', { class: 'lab' }, name), h('input', { class: 'in', type: 'number', min: '1', value: String(now[key]), oninput: (e) => { now[key] = Number(e.target.value); } }), h('span', { class: 'hint' }, hint));
  dialog(`Limits for @${a.username}`, [h('p', { class: 'small' }, 'When a limit is reached, messages wait and go out later. Lower is safer for the account.'), row('cap_private_hour', 'First messages an hour', 'The private answer to a comment. Instagram itself allows 750.'), row('cap_dm_hour', 'Messages an hour', 'Everything after someone has tapped or written.'), row('cap_public_hour', 'Public replies an hour', 'Instagram does not publish a number for these. 60 is careful.'), row('cap_day', 'Everything in a day', 'All messages and replies together.')],
    [['Save', async () => { await api('PUT', `/accounts/${a.id}/caps`, now); await then(); toast('Saved.'); }]]);
}
function removeDialog(a, then) {
  dialog(`Disconnect @${a.username}?`, h('p', null, 'Its token, automations, people and conversations are removed from DM Desk for good. Nothing on Instagram changes. To keep everything and only stop sending, go back to test mode instead.'),
    [['Disconnect', async () => { await api('DELETE', `/accounts/${a.id}`); await then(); toast('Disconnected.'); }]]);
}
