import { api, button, dialog, fill, h, many, picker, section, shortDate, sign, toast, toggle } from './dom.js';
import { commentScreen, messageScreen } from './instagram.js';
import { LIMITS, blankConfig, byteLength, fill as fillIn } from './shared.js';
import { accountOf, connectFirst, currentAccount, go, refresh, short, store } from './store.js';
import { switchOn } from './automations.js';

const TYPES = { VIDEO: 'Reel', REELS: 'Reel', IMAGE: 'Photo', CAROUSEL_ALBUM: 'Carousel' };
const PERSON = { name: 'Jamie', username: 'jamie.okafor' };

/** The editor for a new automation (saved === null) or an existing one. */
export async function editor(saved, onsaved) {
  if (!store.state.accounts.length) return { title: 'New automation', el: connectFirst() };
  let accountId = saved?.accountId ?? currentAccount().id;
  let name = saved?.name ?? '';
  const c = saved ? structuredClone(saved.config) : blankConfig('comment');
  let dirty = false;
  let view = 'first';
  let wrong = [];
  let tried = Boolean(saved?.problems.length);
  let posts = [];

  const form = h('div', null);
  const seeHere = h('div', { class: 'see' });
  const saveSaid = h('span', { class: 'grow' });
  const savebar = h('div', { class: 'savebar glass' });

  // ---- keeping track
  const changed = () => {
    dirty = true;
    store.leaving = () => new Promise((answer) => {
      let ok = false;
      const d = dialog('Leave without saving?', h('p', null, 'The changes you made here have not been saved.'), [['Leave', async () => { ok = true; }]]);
      d.el.addEventListener('close', () => answer(ok));
    });
    drawSave(); drawSee();
    clearTimeout(checking);
    checking = setTimeout(check, 350);
  };
  let checking;
  const check = async () => {
    try { wrong = (await api('POST', '/automations/problems', { config: c })).problems; } catch { return; }
    drawWrong(); drawSave();
  };
  const spots = new Map();
  /** A place under a field where its problem is said, once the owner has tried to save or switch on. */
  const spot = (field) => { const el = h('div', { class: 'wrong', role: 'alert', hidden: true }); spots.set(field, [...(spots.get(field) ?? []), el]); return el; };
  const drawWrong = () => {
    for (const [field, els] of spots) for (const el of els) {
      const found = tried && wrong.find((w) => w.field === field);
      el.hidden = !found;
      if (found) fill(el, sign('failed'), h('span', null, found.text));
    }
  };

  // ---- the parts
  const box = (value, onchange, props = {}) => h('textarea', { class: 'in', rows: '3', value, oninput: (e) => { onchange(e.target.value); changed(); }, ...props });
  const input = (value, onchange, props = {}) => h('input', { class: 'in', value, oninput: (e) => { onchange(e.target.value); changed(); }, ...props });
  const field = (label, control, hint, ...more) => h('label', { class: 'f' }, h('span', { class: 'lab' }, label), control, hint && h('span', { class: 'hint' }, hint), ...more);
  const message = (label, get, set, spotName, hint) => {
    const area = box(get(), set);
    const left = h('span', { class: 'hint' });
    const count = () => { const n = LIMITS.textBytes - byteLength(area.value); left.textContent = n < 200 ? `${Math.max(0, n)} left. Instagram allows about 1,000 characters.` : ''; };
    area.addEventListener('input', count); count();
    const put = h('button', { type: 'button', class: 'chip', onclick: () => { area.setRangeText('{first_name}', area.selectionStart, area.selectionEnd, 'end'); area.dispatchEvent(new Event('input')); area.focus(); } }, 'Add first name');
    return h('div', { class: 'f' }, h('label', null, h('span', { class: 'lab' }, label), area), h('div', { class: 'row gap-s' }, put, left), hint && h('p', { class: 'hint' }, hint), spotName && spot(spotName));
  };
  const optional = (part, title, hint, inside, draws) => {
    const body = h('div', { class: 'inner', hidden: !part.on }, inside());
    return h('div', { class: 'plate block' }, toggle(title, hint, part.on, (on) => { part.on = on; body.hidden = !on; if (on && draws) view = draws; changed(); }), body, spot(part === c.final ? 'actions' : ''));
  };

  const keywords = () => {
    const el = h('div', { class: 'in tokens' });
    const typed = h('input', { 'aria-label': 'Add a keyword', maxlength: '60', enterkeyhint: 'done' });
    const addTyped = () => {
      const fresh = typed.value.split(',').map((w) => w.trim()).filter((w) => w && !c.trigger.keywords.some((k) => k.toLowerCase() === w.toLowerCase()));
      typed.value = '';
      if (!fresh.length) return;
      c.trigger.keywords = [...c.trigger.keywords, ...fresh].slice(0, LIMITS.keywords);
      draw(); changed();
    };
    typed.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTyped(); typed.focus(); }
      if (e.key === 'Backspace' && !typed.value && c.trigger.keywords.length) { c.trigger.keywords = c.trigger.keywords.slice(0, -1); draw(); changed(); typed.focus(); }
    });
    typed.addEventListener('blur', addTyped);
    const draw = () => { typed.placeholder = c.trigger.keywords.length ? 'Add another' : 'For example GUIDE'; fill(el, c.trigger.keywords.map((k) => h('span', { class: 'chip' }, k, h('button', { type: 'button', 'aria-label': `Remove ${k}`, onclick: () => { c.trigger.keywords = c.trigger.keywords.filter((x) => x !== k); draw(); changed(); } }, '\u00d7'))), typed); };
    draw();
    el.addEventListener('click', (e) => { if (e.target === el) typed.focus(); });
    return el;
  };

  const postPicker = () => {
    const el = h('div', { class: 'posts' });
    const said = h('p', { class: 'hint' });
    let all = false;
    const showAll = button('Show all', () => { all = true; draw(); }, 'line');
    const draw = () => {
      const chosen = posts.find((p) => p.id === c.trigger.mediaId);
      const some = all ? posts : [...new Set([...(chosen ? [chosen] : []), ...posts])].slice(0, 6);
      fill(el, some.map((p) => h('button', { type: 'button', class: 'post', 'aria-pressed': String(p.id === c.trigger.mediaId), onclick: () => { c.trigger.mediaId = p.id; draw(); changed(); } },
        h('span', { class: 'caps' }, `${TYPES[p.type] ?? 'Post'} \u00b7 ${shortDate(p.at)}`), h('p', null, p.caption || 'No caption'), h('span', { class: 'caps' }, p.comments === null ? ' ' : many(p.comments, 'comment')))));
      showAll.hidden = all || posts.length <= 6;
      fill(said, posts.length ? '' : 'No posts found on this account yet. Publish one first, or choose \u201cThe next post\u201d.');
    };
    const load = async (fresh) => { posts = (await api('GET', `/accounts/${accountId}/posts${fresh ? '?fresh=1' : ''}`)).posts; draw(); drawSee(); };
    void load(false).catch((e) => fill(said, e.message));
    return h('div', { class: 'gap' }, el, said, h('div', { class: 'row gap-s' }, button('Look for new posts', () => load(true), 'line'), showAll), spot('post'));
  };

  const trigger = () => {
    const t = c.trigger;
    const comment = t.type === 'comment';
    const inside = h('div', null);
    const draw = () => fill(inside,
      comment && h('div', { class: 'f' }, h('span', { class: 'lab' }, 'Which post'), picker([['post', 'One post'], ['any', 'Any post'], ['next', 'The next post']], t.scope, (v) => { t.scope = v; draw(); changed(); }, 'pick', 'Which post'),
        t.scope === 'any' && h('p', { class: 'hint' }, 'Watches your 50 most recent posts and reels.'), t.scope === 'next' && h('p', { class: 'hint' }, 'It waits, then watches the first thing you publish after switching this on. Stories do not count.'), t.scope === 'post' && postPicker()),
      h('div', { class: 'f gap' }, h('span', { class: 'lab' }, comment ? 'Which comments' : 'Which messages'), picker([['word', 'Has the word'], ['contains', 'Contains'], ['exact', 'Is exactly'], ...(comment ? [['any', 'Every comment']] : [])], t.match, (v) => { t.match = v; draw(); changed(); }, 'pick', 'How to match'),
        t.match !== 'any' && h('div', { class: 'gap-s' }, keywords()), h('p', { class: 'hint' }, { word: 'Capitals, punctuation and emoji do not matter. \u201cguide\u201d matches \u201cGuide!!\u201d but not \u201cguidelines\u201d.', contains: 'Matches anywhere, even inside a longer word.', exact: 'The whole comment must be the keyword and nothing else.', any: 'Everyone who comments gets an answer.' }[t.match]), spot('keywords'), spot('match')));
    draw();
    return h('div', { class: 'plate block' },
      h('div', { class: 'f' }, h('span', { class: 'lab' }, 'Start when someone'), picker([['comment', 'Comments'], ['dm', 'Sends a message']], t.type, (v) => {
        const fresh = blankConfig(v);
        Object.assign(t, { type: v, scope: 'post', mediaId: null, match: t.match === 'any' ? 'word' : t.match });
        c.publicReply.on = fresh.publicReply.on; c.opening.on = fresh.opening.on;
        drawForm(); changed();
      }, 'pick', 'Start when')), !comment && h('p', { class: 'hint' }, 'Replies to your stories count too, if Instagram includes them in your messages.'), h('div', { class: 'gap' }, inside));
  };

  const variants = () => {
    const el = h('div', null);
    const draw = () => fill(el, c.publicReply.variants.map((v, i) => h('div', { class: 'variant' }, h('span', { class: 'no', 'aria-hidden': 'true' }, String(i + 1)), input(v, (x) => { c.publicReply.variants[i] = x; }, { 'aria-label': `Public reply ${i + 1}`, maxlength: String(LIMITS.commentChars), onfocus: () => { if (view !== 'comment') { view = 'comment'; } shownVariant = i; drawSee(); } }),
      c.publicReply.variants.length > 1 && h('button', { type: 'button', class: 'btn line', 'aria-label': `Remove reply ${i + 1}`, onclick: () => { c.publicReply.variants.splice(i, 1); shownVariant = 0; draw(); changed(); } }, '\u00d7'))),
    c.publicReply.variants.length < LIMITS.variants && button('Add another', () => { c.publicReply.variants.push(''); shownVariant = c.publicReply.variants.length - 1; draw(); changed(); el.querySelectorAll('input')[shownVariant].focus(); }, 'line'),
    h('p', { class: 'hint' }, 'They take turns, so your comments do not all look the same. Posted only after the private message has gone.'), spot('public'));
    draw();
    return el;
  };
  let shownVariant = 0;

  const drawForm = () => {
    spots.clear();
    const comment = c.trigger.type === 'comment';
    let no = 0;
    const accounts = store.state.accounts;
    fill(form,
      h('div', { class: 'plate block' }, field('Name', input(name, (v) => { name = v; }, { placeholder: 'Only you see this', maxlength: '80' })),
        !saved && accounts.length > 1 && h('div', { class: 'f gap' }, h('span', { class: 'lab' }, 'Instagram account'), picker(accounts.map((a) => [a.id, a.username]), accountId, (v) => { accountId = v; c.trigger.mediaId = null; posts = []; drawForm(); changed(); }, 'pick', 'Instagram account'))),
      section(++no, 'When'), trigger(),
      comment && [section(++no, 'Public reply'), optional(c.publicReply, 'Reply under their comment', 'Everyone can see this one.', variants, 'comment')],
      section(++no, 'Opening message'), optional(c.opening, 'Ask them to tap first', comment ? 'Instagram allows one private message for each comment. Once they tap or reply, you can send more for 24 hours.' : 'Usually not needed, because they have already written to you.',
        () => [message('Message', () => c.opening.text, (v) => { c.opening.text = v; }, 'opening', comment ? 'Instagram tells us their name only after they reply, so for new people it is left out here.' : ''), field('Tap button', input(c.opening.button, (v) => { c.opening.button = v; }, { maxlength: String(LIMITS.labelChars) }), 'Up to 20 characters. On a computer Instagram hides the button, so typing \u201cyes\u201d works as well.')], 'messages'),
      section(++no, 'Follow check'), optional(c.follow, 'Ask them to follow first', 'Checked with Instagram after they tap. If they do not follow yet, they are asked again, three times at most.',
        () => [message('Message', () => c.follow.text, (v) => { c.follow.text = v; }, 'follow'), message('If they do not follow yet', () => c.follow.againText, (v) => { c.follow.againText = v; }), field('Tap button', input(c.follow.button, (v) => { c.follow.button = v; }, { maxlength: String(LIMITS.labelChars) }))], 'messages'),
      section(++no, 'Email address'), optional(c.email, 'Ask for their email', 'Checked for mistakes and saved under People. Anyone who has already given one is not asked again.',
        () => [message('Message', () => c.email.text, (v) => { c.email.text = v; }, 'email'), message('If it does not look right', () => c.email.againText, (v) => { c.email.againText = v; }), h('div', { class: 'gap' }, toggle('Send the final message anyway', 'If they have not given a proper address after being asked twice.', c.email.sendAnyway, (v) => { c.email.sendAnyway = v; changed(); }))], 'messages'),
      section(++no, 'Final message'), optional(c.final, 'Send what they came for', 'Text with a link button under it.',
        () => [message('Message', () => c.final.text, (v) => { c.final.text = v; }, 'final'), field('Link', input(c.final.linkUrl, (v) => { c.final.linkUrl = v; }, { type: 'url', inputmode: 'url', placeholder: 'https://', autocapitalize: 'none', spellcheck: 'false' }), 'Leave empty for a message without a link.', spot('link')), field('Link button', input(c.final.linkLabel, (v) => { c.final.linkLabel = v; }, { maxlength: String(LIMITS.labelChars) }))], 'messages'),
      section(++no, 'Rules'), h('div', { class: 'plate block' }, toggle('Once for each person', 'Someone who comments five times still gets one conversation.', c.oncePerPerson, (v) => { c.oncePerPerson = v; changed(); }),
        h('div', { class: 'gap' }, field('Tag', input(c.tag, (v) => { c.tag = v; }, { maxlength: '40', placeholder: 'For example guide' }), 'Added to everyone who comes through here, so you can find them under People.'))));
    drawWrong();
  };

  // ---- what it will look like
  const screen = () => {
    const account = accountOf(accountId).username;
    const said = c.trigger.keywords[0] ?? (c.trigger.match === 'any' ? 'Love this' : 'Your keyword');
    const post = posts.find((p) => p.id === c.trigger.mediaId);
    if (view === 'comment' && c.trigger.type === 'comment') {
      return commentScreen({ account, username: PERSON.username, comment: said, caption: post?.caption, reply: c.publicReply.on ? fillIn(c.publicReply.variants[shownVariant] ?? c.publicReply.variants[0] ?? '', { username: PERSON.username }) : null });
    }
    const thread = [];
    // Instagram only gives us a name once the person has written or tapped, so the first message after a comment goes without it.
    const us = (text, extra = {}) => thread.push({ from: 'us', text: fillIn(text, thread.some((m) => m.from === 'them') ? PERSON : { username: PERSON.username }) || '\u2026', ...extra });
    const them = (text) => thread.push({ from: 'them', text });
    if (c.trigger.type === 'dm') them(said);
    const tapped = (b, more) => { if (more) them(b || '\u2026'); };
    if (c.opening.on) { us(c.opening.text, { button: c.opening.button || '\u2026' }); tapped(c.opening.button, c.follow.on || c.email.on || c.final.on); }
    if (c.follow.on) { us(c.follow.text, { button: c.follow.button || '\u2026' }); tapped(c.follow.button, c.email.on || c.final.on); }
    if (c.email.on) { us(c.email.text); if (c.final.on) them('jamie@example.com'); }
    if (c.final.on) us(c.final.text, { link: c.final.linkUrl ? { label: c.final.linkLabel || '\u2026' } : null });
    const answered = thread.findIndex((m) => m.from === 'us');
    return messageScreen({ account, thread: view === 'first' && answered >= 0 ? thread.slice(0, answered + 1) : thread, fromComment: c.trigger.type === 'comment' });
  };
  const views = () => [...(c.trigger.type === 'comment' ? [['comment', 'Comment']] : []), ['first', 'First message'], ['messages', 'Whole chat']];
  const seeParts = (redraw) => [h('div', { class: 'row' }, h('span', { class: 'caps' }, 'What they see'), picker(views(), view, (v) => { view = v; redraw(); }, 'pick', 'Which screen')), screen()];
  const drawSee = () => fill(seeHere, seeParts(drawSee));
  const openSee = () => {
    const inside = h('div', { class: 'see' });
    const d = dialog('What they see', inside, [], 'sheet');
    const draw = () => { fill(inside, h('div', { class: 'row glass seebar' }, picker(views(), view, (v) => { view = v; draw(); }, 'pick', 'Which screen'), button('Done', d.close, 'ink')), screen()); };
    draw();
  };

  // ---- saving
  const save = async () => {
    const body = { accountId, name: name.trim() || suggestName(c), config: c };
    const answer = saved ? await api('PUT', `/automations/${saved.id}`, body) : await api('POST', '/automations', body);
    dirty = false; store.leaving = null; name = answer.name; wrong = answer.problems;
    const first = !saved;
    saved = answer;
    if (first) history.replaceState(null, '', `/automations/${answer.id}`);
    drawWrong(); drawSave();
    await onsaved?.(answer);
    return true;
  };
  const drawSave = () => fill(savebar, fill(saveSaid, wrong.length && tried ? `${many(wrong.length, 'thing')} to finish` : dirty ? 'Not saved yet' : saved ? 'Saved' : 'New automation'),
    button('Preview', openSee, 'only-narrow'),
    button('Save', async () => { await save(); toast(wrong.length ? 'Saved. It needs a little more before it can be switched on.' : 'Saved.'); if (!onsaved) await go(`/automations/${saved.id}`, true); }, dirty || !saved ? '' : 'line'),
    saved?.status !== 'on' && !onsaved && button('Switch on', async () => {
      tried = true; await check();
      if (wrong.length) { toast(wrong[0].text); document.querySelector('.wrong:not([hidden])')?.scrollIntoView({ block: 'center' }); return; }
      await save(); await refresh();
      await go(`/automations/${saved.id}`, true); // already saved, so cancelling the next question leaves it on its own page
      await switchOn(saved, () => go(`/automations/${saved.id}`, true));
    }, 'ink'));

  drawForm(); drawSee(); drawSave();
  if (saved) await check();
  const el = h('div', { class: 'edit' }, h('div', { class: 'stack' }, form, savebar), seeHere);
  return { title: saved ? saved.name : 'New automation', el: saved ? el : h('div', { class: 'main' }, h('div', { class: 'head' }, h('h1', null, 'New automation')), el), done: () => { clearTimeout(checking); },
    save: async () => { tried = true; await check(); if (wrong.length) { toast(wrong[0].text); document.querySelector('.wrong:not([hidden])')?.scrollIntoView({ block: 'center' }); return false; } return dirty ? save() : true; } };
}
const suggestName = (c) => (c.trigger.keywords[0] ? short(c.trigger.keywords[0], 30) : c.trigger.match === 'any' ? 'Every comment' : 'Untitled');
