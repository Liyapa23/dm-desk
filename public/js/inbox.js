import { api, button, doing, fill, h, icon, picker, quote, sign, state, toast, when } from './dom.js';
import { connectFirst, go, link, refresh, scope, short, store } from './store.js';
import { resolveButtons, sentState } from './home.js';
import { personDialog } from './people.js';

let show = 'all';
let search = '';

export async function inbox(id) {
  if (!store.state.accounts.length) return { title: 'Inbox', el: connectFirst() };
  const list = h('div', { class: 'plate list' });
  const talk = h('section', { class: 'plate talk', 'aria-label': 'Conversation' });
  const drawList = async () => {
    const all = (await api('GET', `/inbox${scope({ show, search })}`)).conversations;
    fill(list, all.length ? all.map((c) => {
      const theirs = c.direction === 'in' && c.preview;
      const [mark, said] = c.needsYou ? ['needs', 'Needs you'] : c.optedOut ? ['paused', 'Asked to stop'] : c.run ? [c.run.status === 'active' ? 'draft' : 'running', c.run.name ? `${c.run.mode === 'test' ? 'Test, ' : ''}${c.run.name}` : 'Automation'] : ['draft', 'Not automatic'];
      return link(`/inbox/${c.id}`, { class: `conv ${c.unread ? 'new' : ''}`, 'aria-current': c.id === id ? 'true' : null }, h('b', { class: 'one' }, c.name || `@${c.username ?? 'someone'}`), h('time', null, when(c.at, store.state.now)),
        h('span', { class: theirs ? 'voice one' : 'small one' }, theirs ? quote(c.preview) : c.outText ?? c.preview ?? ''), h('span'), h('span', { class: 'one' }, state(mark, short(said, 28))));
    }) : h('p', { class: 'pad small' }, search ? 'Nobody by that name.' : show === 'all' ? 'No conversations yet. They appear here when someone messages you, or when an automation answers a comment.' : 'Nothing here. You are up to date.'));
  };

  let draft = '';
  let seen = '';
  const drawTalk = async (force = false) => {
    if (!id) return fill(talk, h('div', { class: 'empty' }, h('h2', null, 'Choose a conversation'), h('p', null, 'You can read the whole thread and answer yourself within 24 hours of their last message.')));
    const c = await api('GET', `/inbox/${id}`);
    const now = JSON.stringify([c.thread, c.cannotReply, c.needsYou, c.optedOut, c.runs]);
    if (!force && now === seen) return;
    seen = now;
    const lines = h('div', { class: 'lines' }, c.thread.length ? c.thread.map((m) => bubble(m, () => drawTalk(true))) : h('p', { class: 'small' }, 'Nothing has been said yet.'));
    const run = c.runs[0];
    const box = h('textarea', { class: 'in', rows: '1', placeholder: 'Write a reply', 'aria-label': 'Write a reply', value: draft, oninput: (e) => { draft = e.target.value; } });
    let key = crypto.randomUUID();
    const send = h('button', { class: 'btn ink big' }, 'Send');
    fill(talk,
      h('header', null, h('a', { class: 'btn line only-phone', href: '/inbox', 'aria-label': 'Back to all conversations', onclick: (e) => { e.preventDefault(); void go('/inbox'); } }, icon('back')),
        h('div', { class: 'txt' }, h('b', null, c.name || `@${c.username ?? 'someone'}`), h('span', { class: 'small' }, [c.name && c.username && `@${c.username}`, `on @${c.account}`, c.email].filter(Boolean).join(' \u00b7 '))),
        button('Details', () => personDialog({ ...c, source: run?.name, opted_out_at: c.optedOut }, async () => { await refresh(); await drawList(); await drawTalk(true); }, () => go('/inbox')))),
      (c.needsYou || run || c.optedOut) && h('div', { class: 'notes' },
        c.needsYou ? [sign('needs'), h('span', { class: 'txt small' }, c.needsYou), button('Done with this', async () => { await api('POST', `/inbox/${id}/handled`); await refresh(); await drawList(); await drawTalk(true); })]
          : c.optedOut ? [sign('paused'), h('span', { class: 'txt small' }, 'They asked for messages to stop, so nothing automatic goes to them. You can still answer yourself if they write.')]
            : [sign(run.status === 'active' ? 'draft' : 'running'), h('span', { class: 'txt small' }, `${run.name ?? 'A deleted automation'}${run.mode === 'test' ? ', in test mode' : ''}. ${stepWords(run)}`)]),
      lines,
      h('div', { class: 'write' }, c.cannotReply ? h('p', { class: 'small row' }, sign('paused'), h('span', { class: 'txt' }, c.cannotReply))
        : h('form', { onsubmit: (e) => { e.preventDefault(); void doing(send, async () => {
          if (!box.value.trim()) return box.focus();
          const answer = await api('POST', `/inbox/${id}/reply`, { text: box.value, clientKey: key });
          key = crypto.randomUUID(); draft = '';
          if (answer.status === 'failed') toast(`Not sent. ${answer.reason}`); else if (answer.status === 'queued') toast(answer.waiting ?? 'It goes out with the next check.');
          await refresh(); await drawTalk(true); await drawList();
        }); } }, box, send), !c.cannotReply && h('p', { class: 'hint' }, `You can answer until ${when(c.replyUntil, c.replyUntil + 60_000).replace('1 min ago', new Intl.DateTimeFormat('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(c.replyUntil))}.`)));
    lines.scrollTop = lines.scrollHeight;
    if (c.unread) { await api('POST', `/inbox/${id}/read`); void refresh(); void drawList(); }
  };
  await Promise.all([drawList(), drawTalk()]);
  requestAnimationFrame(() => { const l = talk.querySelector('.lines'); if (l) l.scrollTop = l.scrollHeight; });

  let typing;
  const find = h('input', { class: 'in pill-in', type: 'search', placeholder: 'Find someone', 'aria-label': 'Find someone', value: search, oninput: (e) => { search = e.target.value; clearTimeout(typing); typing = setTimeout(drawList, 250); } });
  return { title: 'Inbox', refresh: async () => { await drawList(); if (id) await drawTalk(); }, el: h('div', { class: `mail ${id ? 'open' : ''}` },
    h('div', { class: 'left stack' }, h('div', { class: 'head' }, h('h1', null, 'Inbox')), picker([['all', 'All'], ['needs', 'Needs you'], ['unread', 'Unread']], show, (v) => { show = v; void drawList(); }, 'pick', 'Show'), find, list), talk) };
}

const stepWords = (r) => (r.status === 'active' ? { tap: 'Waiting for them to tap or reply.', follow: 'Waiting for them to follow and tap.', email: 'Waiting for their email address.' }[r.step] ?? 'Working on it.' : r.note ?? (r.status === 'done' ? 'Finished.' : 'Stopped.'));

function bubble(m, then) {
  if (m.type === 'comment') return h('div', { class: 'ln' }, h('div', { class: 'say voice' }, quote(m.text)), h('div', { class: 'meta' }, `Comment on \u201c${short(m.caption, 36)}\u201d \u00b7 ${when(m.at, store.state.now)}`));
  if (m.from === 'them') return h('div', { class: 'ln' }, h('div', { class: 'say voice' }, m.text ? quote(m.text) : `Sent ${m.attachment ?? 'something that cannot be shown here'}`), h('div', { class: 'meta' }, when(m.at, store.state.now)));
  const [mark, said] = sentState[m.status] ?? sentState.sent;
  const real = m.status === 'sent';
  return h('div', { class: `ln us ${real ? '' : 'not'}` }, h('div', { class: 'say' }, m.text, m.button && h('span', { class: 'extra' }, `Tap button: ${m.button}`), m.link && h('span', { class: 'extra' }, `Link: ${m.link.label}`)),
    h('div', { class: 'meta' }, !real && sign(mark), [m.type === 'public' ? 'Public reply' : m.automatic ? 'Automatic' : null, real ? null : said, when(m.at, store.state.now)].filter(Boolean).join(' \u00b7 '), (m.reason || m.waiting) && h('div', null, m.reason ?? m.waiting)),
    m.status === 'unknown' && h('div', { class: 'row gap-s right' }, resolveButtons(m.outboxId, then)));
}
