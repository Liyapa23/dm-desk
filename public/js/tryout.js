import { api, button, doing, fill, h, picker, sign, toggle } from './dom.js';
import { commentScreen, messageScreen } from './instagram.js';
import { accountOf, connectFirst, currentAccount, go, short, store } from './store.js';

/** Pretend to be a follower. The real rules run on a throwaway copy, so nothing here reaches Instagram. */
export async function tryout() {
  if (!store.state.accounts.length) return { title: 'Try it out', el: connectFirst() };
  const asked = Number(new URLSearchParams(location.search).get('automation')) || null;
  const all = (await api('GET', '/automations')).automations.filter((a) => a.status !== 'archived');
  let one = all.find((a) => a.id === asked) ?? null;
  let accountId = one?.accountId ?? currentAccount().id;
  let kind = one?.config.trigger.type ?? 'comment';
  let mediaId = one?.config.trigger.mediaId ?? '';
  let text = one?.config.trigger.keywords[0] ?? '';
  let follows = !one?.config.follow.on;
  let posts = [];
  let result = null;
  let view = 'messages';

  const form = h('div', { class: 'plate block' });
  const side = h('div', { class: 'see' });
  const outcome = h('div', { class: 'stack' });

  const loadPosts = async () => { try { posts = (await api('GET', `/accounts/${accountId}/posts`)).posts; } catch { posts = []; } drawForm(); };
  const drawForm = () => {
    const mine = all.filter((a) => a.accountId === accountId);
    const start = h('button', { class: 'btn ink big' }, result ? 'Start again' : 'See what happens');
    fill(form, h('form', { onsubmit: (e) => { e.preventDefault(); void doing(start, async () => {
      result = await api('POST', '/tryout', { accountId, kind, text, mediaId: mediaId || null, follows, automationId: one?.id ?? null });
      view = 'messages'; start.textContent = 'Start again'; draw(); outcome.scrollIntoView({ block: 'nearest' });
    }); } },
    store.state.accounts.length > 1 && h('div', { class: 'f' }, h('span', { class: 'lab' }, 'Instagram account'), picker(store.state.accounts.map((a) => [a.id, a.username]), accountId, (v) => { accountId = v; one = null; mediaId = ''; void loadPosts(); }, 'pick', 'Instagram account')),
    h('label', { class: 'f' }, h('span', { class: 'lab' }, 'Test'), h('select', { class: 'in', value: one ? String(one.id) : '', onchange: (e) => { one = all.find((a) => a.id === Number(e.target.value)) ?? null; if (one) { kind = one.config.trigger.type; mediaId = one.config.trigger.mediaId ?? ''; text = one.config.trigger.keywords[0] ?? text; } drawForm(); } },
      h('option', { value: '' }, 'Everything that is on'), mine.map((a) => h('option', { value: String(a.id) }, `Only \u201c${a.name}\u201d${a.status === 'on' ? '' : ', not on yet'}`)))),
    h('div', { class: 'f' }, h('span', { class: 'lab' }, 'Pretend someone'), picker([['comment', 'Comments'], ['dm', 'Sends a message']], kind, (v) => { kind = v; drawForm(); }, 'pick', 'Pretend someone')),
    kind === 'comment' && h('label', { class: 'f' }, h('span', { class: 'lab' }, 'On this post'), h('select', { class: 'in', value: mediaId, onchange: (e) => { mediaId = e.target.value; } }, h('option', { value: '' }, 'The post the automation watches'), posts.map((p) => h('option', { value: p.id }, short(p.caption, 60))))),
    h('label', { class: 'f' }, h('span', { class: 'lab' }, 'They write'), h('input', { class: 'in', value: text, maxlength: '900', placeholder: 'Guide please!!', oninput: (e) => { text = e.target.value; } })),
    h('div', { class: 'f' }, toggle('They already follow you', 'Change this halfway through to test the follow check.', follows, (v) => { follows = v; })),
    h('div', { class: 'gap' }, start)));
  };
  const say = (words) => doing(null, async () => { result = await api('POST', `/tryout/${result.id}/say`, { text: words, follows }); view = 'messages'; draw(); });
  const draw = () => {
    const account = accountOf(accountId).username;
    if (!result) {
      fill(outcome, h('p', { class: 'small pad' }, 'Nothing here reaches Instagram and nothing is saved. You can tap and type in the phone as if you were them.'));
      return fill(side, h('div', { class: 'row' }, h('span', { class: 'caps' }, 'Their phone')), messageScreen({ account, thread: [] }));
    }
    const comment = result.kind === 'comment';
    fill(outcome, h('div', { class: 'plate tile' }, sign(result.automation ? (result.waiting ? 'draft' : 'running') : 'put_away'), h('div', { class: 'txt' }, h('b', null, result.outcome),
      h('span', { class: 'small' }, result.automation ? `\u201c${result.automation.name}\u201d answered${result.automation.keyword ? `, because of the word \u201c${result.automation.keyword}\u201d` : ''}.${result.email ? ` Email saved: ${result.email}` : ''}` : result.notes.map((n) => h('span', { class: 'note' }, n))))));
    fill(side, h('div', { class: 'row' }, h('span', { class: 'caps' }, 'Their phone'), comment && picker([['comment', 'Comment'], ['messages', 'Messages']], view, (v) => { view = v; draw(); }, 'pick', 'Which screen')),
      view === 'comment' && comment ? commentScreen({ account, username: result.username, comment: result.text, reply: result.publicReply, caption: posts.find((p) => p.id === result.mediaId)?.caption })
        : messageScreen({ account, thread: result.thread, fromComment: comment, onsay: result.thread.length ? say : undefined }));
  };
  drawForm(); draw(); await loadPosts();
  return { title: 'Try it out', el: h('div', { class: 'main' }, h('div', { class: 'head' }, h('div', null, h('h1', null, 'Try it out'), h('p', { class: 'small' }, 'Pretend to be a follower and see exactly what would happen.')), one && button('Back to the automation', () => go(`/automations/${one.id}`))),
    h('div', { class: 'edit try' }, h('div', { class: 'stack' }, form, outcome), side)) };
}
