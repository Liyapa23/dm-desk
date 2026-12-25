import { api, button, dialog, empty, fill, h, many, picker, section, sign, state, toast, when } from './dom.js';
import { connectFirst, go, goLive, link, listens, refresh, scope, status, store } from './store.js';
import { card, runline } from './home.js';
import { editor } from './editor.js';

export async function automations() {
  const s = store.state;
  if (!s.accounts.length) return { title: 'Automations', el: connectFirst() };
  let show = 'current';
  const list = h('div', { class: 'stack' });
  const draw = async () => {
    const all = (await api('GET', `/automations${scope()}`)).automations;
    const some = all.filter((a) => (show === 'archived') === (a.status === 'archived'));
    fill(list, some.length ? some.map(card) : show === 'archived' ? empty('Nothing archived', 'Automations you have finished with can be archived. Their results are kept.')
      : empty('No automations yet', 'Choose a post and a keyword, write the message, and see it exactly as it will look on Instagram.', button('Make an automation', () => go('/automations/new'), 'ink')));
  };
  await draw();
  return { title: 'Automations', refresh: draw, el: h('div', { class: 'main' },
    h('div', { class: 'head' }, h('h1', null, 'Automations'), h('div', { class: 'row' }, picker([['current', 'Current'], ['archived', 'Archived']], show, (v) => { show = v; void draw(); }, 'pick', 'Show'),
      button('Try it out', () => go('/tryout')), button('New automation', () => go('/automations/new'), 'ink'))), list) };
}

export async function automation(id) {
  let a = await api('GET', `/automations/${id}`);
  let tab = a.status === 'draft' ? 'edit' : 'results';
  const holder = h('div', { class: 'main' });
  const head = h('div', { class: 'head' });
  let inner = null;

  const reload = async () => { a = await api('GET', `/automations/${id}`); drawHead(); };
  const drawHead = () => {
    const [mark, said] = status(a);
    fill(head, h('div', null, h('h1', null, a.name), h('p', { class: 'small row' }, state(mark, said), h('span', null, listens(a)))),
      h('div', { class: 'row' },
        a.status === 'on' && button([sign('paused'), 'Pause'], async () => { await api('POST', `/automations/${id}/pause`); await refresh(); await reload(); toast('Paused. Anything waiting to go out was dropped.'); if (tab === 'results') await results(); }),
        (a.status === 'draft' || a.status === 'paused') && button('Switch on', async () => { if (inner?.save && !(await inner.save())) return; await switchOn(a, async () => { await reload(); tab = 'results'; await draw(); }); }, 'ink'),
        a.status === 'archived' && button('Bring back', async () => { await api('POST', `/automations/${id}/unarchive`); await reload(); toast('Brought back, paused.'); }, 'ink'),
        button('More', more)));
  };
  const more = () => {
    const d = dialog(a.name, h('div', { class: 'stack' },
      button('Try it out', () => { d.close(); return go(`/tryout?automation=${id}`); }),
      button('Make a copy', async () => { const copy = await api('POST', `/automations/${id}/duplicate`); d.close(); toast('Copied. The copy is not on yet.'); return go(`/automations/${copy.id}`); }),
      a.status !== 'archived' && button('Archive', async () => { await api('POST', `/automations/${id}/archive`); d.close(); toast('Archived. It is off and its results are kept.'); store.leaving = null; return go('/automations'); }),
      button('Delete', () => { d.close(); dialog(`Delete \u201c${a.name}\u201d?`, h('p', null, 'The automation and its results go for good. The people and conversations stay. To keep the results, archive it instead.'),
        [['Delete', async () => { await api('DELETE', `/automations/${id}`); await refresh(); store.leaving = null; toast('Deleted.'); return go('/automations'); }]]); })));
  };

  let mode = null;
  const results = async () => {
    const d = mode ? await api('GET', `/automations/${id}?mode=${mode}`) : a = await api('GET', `/automations/${id}`);
    mode ??= d.results.mode;
    const r = d.results;
    const c = a.config;
    const live = r.mode === 'live';
    const big = (name, n, note) => h('div', null, h('div', { class: 'caps' }, name), h('div', { class: 'n' }, n.toLocaleString('en-GB')), note && h('div', { class: 'small' }, note));
    const share = (n, of) => (live && of ? `${Math.round((n / of) * 100)}% of people reached` : null);
    const reached = c.opening.on ? r.matched - r.skipped.reduce((n, x) => n + x.n, 0) : 0;
    fill(inner.el,
      a.note && h('div', { class: 'plate notice' }, sign('needs'), h('div', { class: 'grow' }, h('b', null, 'Look at this'), h('p', { class: 'small' }, a.note))),
      a.status === 'on' && a.mode === 'test' && h('div', { class: 'plate notice' }, sign('testing'), h('div', { class: 'grow' }, h('b', null, 'On, in test mode'), h('p', { class: 'small' }, 'It shows what it would have sent. Real people receive nothing, so nobody can tap or answer yet.')), button('Go live', () => goLive({ id: a.accountId }), 'ink')),
      h('section', { class: 'lead' }, h('div', { class: 'top' }, h('span', null, c.trigger.type === 'dm' ? 'Messages matched' : 'Comments matched'), h('span', { class: 'dim' }, live ? 'Messages sent' : 'Would have sent')),
        h('div', { class: 'bot' }, h('span', { class: `fig ${r.matched > 999 ? 'long' : ''}` }, String(r.matched)), h('span', { class: `fig dim ${r.messages > 999 ? 'long' : ''}` }, String(r.messages))),
        h('div', { class: 'foot' }, h('span', { class: 'caps' }, a.since && a.status === 'on' ? `Counting since ${when(a.since, store.state.now)}` : status(a)[1]), h('span', { class: 'caps' }, r.waiting ? `${r.waiting} waiting to go` : 'Nothing waiting'))),
      h('div', { class: 'row' }, picker([['live', 'Live'], ['test', 'Test']], r.mode, (v) => { mode = v; void results(); }, 'pick', 'Which results')),
      h('div', { class: 'plate pad' }, h('div', { class: 'figs' },
        c.publicReply.on && c.trigger.type === 'comment' && big('Public replies', r.publicReplies), c.opening.on && big('Tapped', r.taps, share(r.taps, reached)),
        c.follow.on && big('Follows confirmed', r.follows, r.followUnchecked ? `${r.followUnchecked} could not be checked` : null), c.email.on && big('Emails', r.emails, share(r.emails, reached)), big('Finished', r.finished, 'have everything'), big('Not sent', r.failed)),
      h('p', { class: 'small' }, 'Link clicks are not counted. Counting them needs a public web address, and this app has none, so there is no number to show. If your link has its own statistics, look there.')),
      h('div', { class: 'cols' },
        h('div', null, section(1, 'What did not go through'), h('div', { class: 'plate list' }, r.failures.length ? r.failures.map((f) => h('div', { class: 'tile' }, sign('failed'), h('div', { class: 'txt' }, f.reason, h('span', { class: 'small' }, `${many(f.n, 'time')}, last ${when(f.last, store.state.now)}`)))) : h('p', { class: 'pad small' }, 'Nothing has failed.'))),
        h('div', null, section(2, 'Left alone on purpose'), h('div', { class: 'plate list' }, r.skipped.length ? r.skipped.map((f) => h('div', { class: 'tile' }, sign('put_away'), h('div', { class: 'txt' }, f.reason, h('span', { class: 'small' }, many(f.n, 'comment'))))) : h('p', { class: 'pad small' }, 'Nobody was skipped.')))));
  };
  const draw = async () => {
    if (tab === 'edit') inner = await editor(a, async (saved) => { a = saved; drawHead(); });
    else { inner = { el: h('div', { class: 'main' }) }; await results(); }
    drawHead();
    fill(holder, head, h('div', { class: 'viewpick' }, picker([['results', 'Results'], ['edit', 'Edit']], tab, async (v) => {
      if (store.leaving && !(await store.leaving())) { await Promise.resolve(); return drawTabs(); }
      store.leaving = null; tab = v; a = await api('GET', `/automations/${id}`); await draw();
    }, 'pick', 'View')), inner.el);
  };
  const drawTabs = () => { const el = inner.el; const first = holder.children[1]; first.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String((i === 1) === (tab === 'edit')))); return el; };
  await draw();
  return { title: a.name, el: holder, refresh: async () => { if (tab === 'results') { await results(); drawHead(); } }, done: () => inner?.done?.() };
}

/** Switching on always says what will happen, and counts older comments before answering any. */
export async function switchOn(a, then) {
  if (a.problems.length) { toast(a.problems[0].text); return; }
  let days = 0;
  let counted = true;
  const account = store.state.accounts.find((x) => x.id === a.accountId);
  const canGoBack = a.config.trigger.type === 'comment' && a.config.trigger.scope !== 'next';
  const said = h('p', { class: 'small gap', role: 'status' });
  let asked = 0;
  const count = async () => {
    const mine = ++asked;
    if (!days) { counted = true; return fill(said, 'Older comments are left alone.'); }
    counted = false;
    fill(said, 'Counting\u2026');
    try {
      const c = await api('GET', `/automations/${a.id}/earlier?days=${days}`);
      if (mine !== asked) return;
      counted = true;
      fill(said, h('b', null, c.comments === 0 ? 'No earlier comments match.' : `${many(c.comments, 'earlier comment')} would be answered, ${many(c.people, 'person', 'people')}.`), ' ',
        c.complete ? '' : 'There may be more than this. ', c.comments > 0 && account.mode === 'live' ? `They go out at up to ${account.caps.cap_private_hour} an hour.` : '');
    } catch (error) { if (mine === asked) fill(said, error.message); }
  };
  void count();
  dialog(`Switch on \u201c${a.name}\u201d?`, [
    h('p', null, account.mode === 'live' ? `@${account.username} is live, so real messages will be sent.` : `@${account.username} is in test mode, so you will see what it would have sent. Nobody receives anything.`),
    canGoBack && h('div', { class: 'gap' }, h('span', { class: 'lab' }, 'Also answer comments people already left?'), picker([[0, 'No'], [1, '1 day'], [2, '2'], [3, '3'], [5, '5'], [7, '7 days']], 0, (v) => { days = v; void count(); }, 'pick', 'Go back how far')),
    canGoBack && said,
  ], [['Switch on', async () => {
    if (!counted) throw new Error('Wait for the count first, so you know how many people will be answered.');
    await api('POST', `/automations/${a.id}/on`, { days });
    await refresh();
    toast(account.mode === 'live' ? 'It is on.' : 'It is on, in test mode.');
    await then();
  }]]);
}
