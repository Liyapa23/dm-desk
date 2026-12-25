// Small helpers. Everything on the page is made of elements and text nodes, so words from Instagram can never turn into markup.

const PROPERTIES = new Set(['value', 'checked', 'disabled', 'selected', 'hidden', 'required', 'readOnly', 'open']);

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (PROPERTIES.has(key)) el[key] = value;
    else if (value !== false) el.setAttribute(key, value === true ? '' : value);
  }
  add(el, children);
  if (tag === 'select' && props?.value !== undefined) el.value = props.value;
  return el;
}
function add(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === '') continue;
    if (Array.isArray(child)) add(el, child);
    else el.append(child instanceof Node ? child : String(child));
  }
}
export function fill(el, ...children) { el.replaceChildren(); add(el, children); return el; }

const NS = 'http://www.w3.org/2000/svg';
function svg(cls, shapes) {
  const el = document.createElementNS(NS, 'svg');
  el.setAttribute('class', cls);
  el.setAttribute('viewBox', cls === 'sign' ? '0 0 16 16' : '0 0 24 24');
  el.setAttribute('aria-hidden', 'true');
  for (const [tag, attributes] of shapes) {
    const shape = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attributes)) shape.setAttribute(k, v);
    el.append(shape);
  }
  return el;
}
const ring = ['circle', { cx: 8, cy: 8, r: 6.25, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }];
const SIGNS = {
  needs: [['rect', { x: 2, y: 2, width: 12, height: 12 }]],
  failed: [['path', { d: 'M8 1.5 15 14H1z' }]],
  running: [['circle', { cx: 8, cy: 8, r: 7 }]],
  testing: [ring, ['path', { d: 'M8 1.75a6.25 6.25 0 0 1 0 12.5z' }]],
  draft: [ring],
  paused: [['rect', { x: 3.5, y: 2, width: 3, height: 12 }], ['rect', { x: 9.5, y: 2, width: 3, height: 12 }]],
  put_away: [['rect', { x: 2, y: 7, width: 12, height: 2 }]],
};
export const sign = (name) => svg('sign', SIGNS[name]);

const p = (...lines) => lines.map((d) => ['path', { d }]);
const ICONS = {
  home: p('M4 11 12 4l8 7v8.5a.5.5 0 0 1-.5.5H15v-6H9v6H4.5a.5.5 0 0 1-.5-.5z'), automations: p('M4 6h16M4 12h16M4 18h10'),
  inbox: p('M4 5h16v11H10l-4 4v-4H4z'), people: p('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20c.8-3.6 3.7-5.5 7.5-5.5s6.7 1.9 7.5 5.5'), settings: p('M4 8h9M17 8h3M4 16h3M11 16h9M15 6v4M9 14v4'),
  back: p('M15 4 7 12l8 8'), phone: p('M6 3.5h3l1.5 4.5-2 1.5a12 12 0 0 0 6 6l1.5-2 4.5 1.5v3A2.5 2.5 0 0 1 18 20.5 14.5 14.5 0 0 1 3.5 6 2.5 2.5 0 0 1 6 3.5z'),
  video: p('M4 6.5h11.5v11H4zM15.5 10.5 21 7.5v9l-5.5-3z'), camera: p('M4 8h3.5L9 5.5h6L16.5 8H20v11H4zM12 16.5a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z'),
  mic: p('M12 14.5a3 3 0 0 0 3-3v-5a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zM6 11.5a6 6 0 0 0 12 0M12 17.5v3'), picture: p('M4 4.5h16v15H4zM4 16l5-5 4.5 4.5L16 13l4 4M15.5 9h.01'),
  sticker: p('M12 20.5A8.5 8.5 0 1 1 20.5 12c-5 0-8.5 3.5-8.5 8.5zM8.5 10h.01M15 9.5h.01'), heart: p('M12 20S3.5 15 3.5 9A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8.5 2c0 6-8.5 11-8.5 11z'),
};
export const icon = (name) => svg('icon', ICONS[name]);

export async function api(method, path, body) {
  let answer;
  try {
    answer = await fetch(`/api${path}`, method === 'GET' ? undefined : { method, headers: { 'content-type': 'application/json', 'x-dmdesk': '1' }, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new Error('DM Desk did not answer. Check that the Mac is on and connected.');
  }
  if (answer.status === 401) { location.replace('/login'); throw new Error('Please sign in again.'); }
  const data = await answer.json().catch(() => ({}));
  if (!answer.ok) throw new Error(data.error ?? 'Something went wrong. Try again.');
  return data;
}

let toastTimer;
export function toast(text) {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
  const el = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(el);
  toastTimer = setTimeout(() => el.remove(), 4200);
}

/** Runs something the owner pressed: the button waits, and trouble is said in plain words. */
export async function doing(button, work) {
  if (button) button.disabled = true;
  try { return await work(); } catch (error) { toast(error.message); } finally { if (button) button.disabled = false; }
}
export const button = (label, onclick, cls = '', props = {}) => h('button', { type: 'button', class: `btn ${cls}`, onclick: (e) => doing(e.currentTarget, () => onclick(e)), ...props }, label);

/** A dialog. Each action is [label, work, class]; it closes when the work is done, and stays open with the reason if it fails. */
export function dialog(title, content, actions = [], cls = '') {
  const said = h('p', { class: 'wrong', role: 'alert', hidden: true });
  const close = () => { el.close(); el.remove(); };
  const el = h('dialog', { class: cls, 'aria-label': title, onclose: () => el.remove(), onclick: (e) => { if (e.target === el) close(); } },
    cls === 'sheet' ? content : h('div', { class: 'in-d' }, h('h2', null, title), content, said, h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'btn line', onclick: close }, actions.length ? 'Cancel' : 'Close'),
      actions.map(([label, work, kind = 'ink']) => h('button', { type: 'button', class: `btn ${kind}`, onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true; said.hidden = true;
        try { if ((await work()) !== false) close(); } catch (error) { fill(said, sign('failed'), error.message); said.hidden = false; }
        b.disabled = false;
      } }, label)))));
  document.body.append(el);
  el.showModal();
  return { el, close };
}

export const picker = (options, value, onpick, cls = 'pick', label = '') => {
  const el = h('div', { class: cls, role: 'group', 'aria-label': label || undefined });
  const draw = (now) => fill(el, options.map(([key, text]) => h('button', { type: 'button', 'aria-pressed': String(key === now), onclick: () => { draw(key); onpick(key); } }, text)));
  draw(value);
  return el;
};
export const toggle = (title, hint, checked, onchange, props = {}) => h('label', { class: 'switch' },
  h('input', { type: 'checkbox', role: 'switch', checked, onchange: (e) => onchange(e.target.checked), ...props }), h('span', { class: 'txt' }, h('b', null, title), hint && h('span', { class: 'small' }, hint)));
export const section = (no, title, end) => h('div', { class: 'sec' }, no && h('span', { class: 'no', 'aria-hidden': 'true' }, String(no).padStart(2, '0')), h('h2', { class: 'caps' }, title), end && h('span', { class: 'end' }, end));
export const state = (name, words) => h('span', { class: 'caps state' }, sign(name), words);
export const empty = (title, text, ...actions) => h('div', { class: 'plate empty' }, h('h2', null, title), h('p', null, text), h('div', { class: 'row', }, actions));
export const meter = (used, most) => { const b = h('b'); b.style.width = `${Math.min(100, most ? (used / most) * 100 : 0)}%`; return h('div', { class: 'meter' }, b); };

// ---- times, said the way people say them
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const long = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
export const longDate = (ms) => long.format(ms);
export const atTime = (ms) => clock.format(ms);
export const shortDate = (ms) => day.format(ms);
export function when(ms, now = Date.now()) {
  if (!ms) return 'never';
  const s = Math.round((now - ms) / 1000);
  if (s < 0) return until(ms, now);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (new Date(ms).toDateString() === new Date(now).toDateString()) return clock.format(ms);
  if (now - ms < 6 * 86_400_000) return `${new Intl.DateTimeFormat('en-GB', { weekday: 'short' }).format(ms)} ${clock.format(ms)}`;
  return day.format(ms);
}
export function until(ms, now = Date.now()) {
  const s = Math.round((ms - now) / 1000);
  if (s <= 5) return 'now';
  if (s < 90) return `in ${s} s`;
  if (s < 5400) return `in ${Math.round(s / 60)} min`;
  return `at ${when(ms, ms)}`.replace('just now', clock.format(ms));
}
export const many = (n, one, more = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : more}`;
export const quote = (text) => `\u201c${text}\u201d`;
