// Draws Instagram's own comment and message screens, at the size they have on a phone. The view is the follower's:
// our messages arrive on the left in grey, their taps and answers are on the right.
import { h, icon } from './dom.js';

const letter = (name) => (name || '?').replace(/^@/, '').slice(0, 1);
const face = (name, size = '', me = false) => h('span', { class: `ig-av ${size} ${me ? 'me' : ''}`, 'aria-hidden': 'true' }, letter(name));

/** Highlights @names the way Instagram does. */
const words = (text) => String(text).split(/(@[\w.]+)/).map((part) => (/^@[\w.]+$/.test(part) ? h('span', { class: 'ig-at' }, part) : part));

export function commentScreen({ account, username, comment, reply, caption }) {
  const row = (name, time, text, cls = '', me = false) => h('div', { class: `ig-c ${cls}` }, face(name, cls ? 'xs' : '', me),
    h('div', { class: 't' }, h('div', { class: 'u' }, name, h('span', null, time)), h('p', null, words(text)), h('span', { class: 'r' }, 'Reply')), icon('heart'));
  return h('div', { class: 'phone', role: 'img', 'aria-label': `Comment preview. ${username}: ${comment}. ${reply ? `${account} replies: ${reply}` : 'No public reply.'}` },
    h('div', { class: 'ig-sheet' },
      h('div', { class: 'ig-photo' }, h('p', null, h('b', null, `${account} `), caption || 'Your post')),
      h('div', { class: 'ig-comments' }, h('div', { class: 'grab' }), h('h4', null, 'Comments'),
        h('div', { class: 'ig-cs' }, row(username, '1m', comment), reply && row(account, 'now', reply, 're', true)),
        h('div', { class: 'ig-emo', 'aria-hidden': 'true' }, ['❤️', '🙌', '🔥', '👏', '😢', '😍', '😮', '😂'].map((e) => h('span', null, e))),
        h('div', { class: 'ig-say', 'aria-hidden': 'true' }, face(username), h('span', null, `Add a comment for ${account}`)))));
}

/**
 * thread: [{from:'us'|'them', text, button, link}]. When `onsay` is given the screen can be used:
 * the tap button works and so does the box at the bottom.
 */
export function messageScreen({ account, name, thread, fromComment, onsay }) {
  const last = thread.at(-1);
  const list = h('div', { class: 'ig-thread' },
    h('div', { class: 'ig-card' }, face(account, 'xl', true), h('b', null, name || account), h('div', null, `${account} \u00b7 Instagram`), h('span', { class: 'go' }, 'View profile')),
    h('div', { class: 'ig-when' }, fromComment ? 'Replied to your comment' : 'Today'),
    thread.map((m, i) => (m.from === 'them'
      ? h('div', { class: 'ig-m me' }, h('div', { class: 'b' }, m.text))
      : h('div', { class: 'ig-m' }, thread[i + 1]?.from === 'us' ? h('span', { class: 'ig-gap' }) : face(account, 's', true),
        m.link ? h('div', { class: 'b card' }, h('p', null, m.text), h('span', { class: 'lk' }, m.link.label)) : h('div', { class: 'b' }, m.text)))));
  const quick = last?.from === 'us' && last.button
    ? h('div', { class: 'ig-qr' }, onsay ? h('button', { type: 'button', class: 'q', onclick: () => onsay(last.button) }, last.button) : h('span', { class: 'q' }, last.button)) : null;
  const box = onsay ? h('input', { 'aria-label': 'Reply as this person', placeholder: 'Message\u2026', maxlength: '900', enterkeyhint: 'send' }) : null;
  const write = h(onsay ? 'form' : 'div', { class: 'ig-write', onsubmit: (e) => { e.preventDefault(); if (box.value.trim()) onsay(box.value); } },
    h('span', { class: 'cam' }, icon('camera')), box ?? h('span', { class: 'ph' }, 'Message\u2026'),
    onsay ? h('button', { class: 'send' }, 'Send') : [icon('mic'), icon('picture'), icon('sticker')]);
  const el = h('div', { class: 'phone', role: onsay ? 'group' : 'img', 'aria-label': `Message preview. ${thread.map((m) => `${m.from === 'us' ? account : 'They say'}: ${m.text}`).join('. ')}` },
    h('div', { class: 'ig-top' }, icon('back'), face(account, '', true), h('div', { class: 'who' }, h('b', null, name || account), h('small', null, account)), icon('phone'), icon('video')),
    list, quick, write);
  requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
  return el;
}
