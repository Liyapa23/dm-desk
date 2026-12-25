import { api, button, dialog, fill, h, many, shortDate, sign, toast } from './dom.js';
import { connectFirst, go, refresh, scope, store } from './store.js';

let search = '';
let tag = '';
let emailOnly = false;

export async function people() {
  if (!store.state.accounts.length) return { title: 'People', el: connectFirst() };
  const plate = h('div', { class: 'plate' });
  const total = h('p', { class: 'small', role: 'status' });
  const tags = h('select', { class: 'in pill-in', 'aria-label': 'Show a tag', onchange: (e) => { tag = e.target.value; void draw(); } });
  const more = h('div', { class: 'row' });
  const save = h('a', { class: 'btn ink', download: '' }, 'Save as spreadsheet');
  const query = (extra = {}) => scope({ ...(search && { search }), ...(tag && { tag }), ...(emailOnly && { email: '1' }), ...extra });
  let shown = [];
  const draw = async (from = 0) => {
    const d = await api('GET', `/people${query({ from })}`);
    shown = from ? [...shown, ...d.rows] : d.rows;
    fill(tags, h('option', { value: '' }, 'Every tag'), d.tags.map((t) => h('option', { value: t }, t)));
    tags.value = tag; tags.hidden = !d.tags.length;
    save.href = `/api/people.csv${query()}`;
    save.hidden = !d.total;
    fill(total, many(d.total, 'person', 'people'));
    fill(more, shown.length < d.total && button('Show more', () => draw(shown.length)));
    const filtered = search || tag || emailOnly;
    if (!shown.length) return fill(plate, h('div', { class: 'empty' }, h('h2', null, filtered ? 'Nobody matches' : 'No people yet'), h('p', null, filtered ? 'Try fewer filters.' : 'Everyone who comments a keyword or writes to you is listed here, with their email if they gave it. Make an automation to start.')));
    fill(plate, h('table', { class: 'table' }, h('thead', null, h('tr', null, ['Person', 'Email', 'Came from', 'Tags', 'Since'].map((t) => h('th', { class: 'caps', scope: 'col' }, t)))),
      h('tbody', null, shown.map((p) => h('tr', { tabindex: '0', onclick: () => open(p), onkeydown: (e) => { if (e.key === 'Enter') open(p); } },
        h('td', null, h('b', null, p.name || `@${p.username ?? 'someone'}`), p.name && p.username && h('div', { class: 'small' }, `@${p.username}`), p.opted_out_at && h('div', { class: 'small row' }, sign('paused'), 'Asked to stop')),
        h('td', null, p.email), h('td', null, p.source, store.state.accounts.length > 1 && h('div', { class: 'small' }, `@${p.account}`)), h('td', null, p.tags.length > 0 && h('div', { class: 'row' }, p.tags.map((t) => h('span', { class: 'chip' }, t)))), h('td', { class: 'num' }, shortDate(p.created_at)))))));
  };
  const open = (p) => personDialog(p, () => draw(), () => draw());
  await draw();
  let typing;
  return { title: 'People', el: h('div', { class: 'main' }, h('div', { class: 'head' }, h('div', null, h('h1', null, 'People'), total), h('div', { class: 'row' }, save)),
    h('div', { class: 'row filters' }, h('input', { class: 'in pill-in', type: 'search', placeholder: 'Name or email', 'aria-label': 'Find by name or email', value: search, oninput: (e) => { search = e.target.value; clearTimeout(typing); typing = setTimeout(draw, 250); } }), tags,
      h('label', { class: 'row chip pickme' }, h('input', { type: 'checkbox', checked: emailOnly, onchange: (e) => { emailOnly = e.target.checked; void draw(); } }), 'With an email')), plate, more) };
}

/** One person: their details, tags, and removing everything held about them. */
export function personDialog(p, then, gone) {
  let tags = [...p.tags];
  const out = p.opted_out_at ?? p.optedOut;
  const chips = h('div', { class: 'in tokens' });
  const typed = h('input', { 'aria-label': 'Add a tag', placeholder: 'Add a tag', maxlength: '40' });
  const add = () => { const t = typed.value.trim(); typed.value = ''; if (t && !tags.includes(t)) { tags.push(t); draw(); } };
  typed.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); typed.focus(); } });
  const draw = () => fill(chips, tags.map((t) => h('span', { class: 'chip' }, t, h('button', { type: 'button', 'aria-label': `Remove ${t}`, onclick: () => { tags = tags.filter((x) => x !== t); draw(); } }, '\u00d7'))), typed);
  draw();
  const who = p.username ? `@${p.username}` : p.name ?? 'this person';
  const d = dialog(p.name || who, [
    h('dl', { class: 'kv' }, h('dt', null, 'Instagram'), h('dd', null, who), h('dt', null, 'Email'), h('dd', null, p.email ?? 'Not given'), h('dt', null, 'Follows you'), h('dd', null, p.follows === null || p.follows === undefined ? 'Not checked' : p.follows ? 'Yes, when last checked' : 'Not when last checked'), p.source && [h('dt', null, 'Came from'), h('dd', null, p.source)]),
    h('div', { class: 'gap' }, h('span', { class: 'lab' }, 'Tags'), chips),
    out && h('div', { class: 'gap' }, h('p', { class: 'small' }, 'They asked for messages to stop. Only undo this if they have told you they want them again.'), h('div', { class: 'gap-s' }, button('Allow messages again', async () => { await api('POST', `/people/${p.id}/allow`); d.close(); toast('Automatic messages can reach them again.'); await then(); }))),
    h('div', { class: 'gap row' }, !location.pathname.startsWith('/inbox/') && button('Open conversation', () => { d.close(); return go(`/inbox/${p.id}`); }), button('Delete their data', () => { d.close(); dialog(`Delete everything about ${who}?`, [
      h('p', null, 'Their name, email, tags, comments and messages are removed from DM Desk for good. The conversation on Instagram itself stays.'), h('p', { class: 'small gap' }, 'Daily safety copies are kept for 14 days, so the last trace goes after that. If they asked for messages to stop, that is remembered in a form that does not name them.')],
    [['Delete for good', async () => { await api('DELETE', `/people/${p.id}`); await refresh(); toast('Deleted.'); await gone(); }]]); }, 'line')),
  ], [['Save', async () => { add(); await api('PUT', `/people/${p.id}/tags`, { tags }); toast('Saved.'); await then(); }]]);
}
