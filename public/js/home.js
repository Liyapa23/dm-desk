import { api, atTime, button, empty, fill, h, longDate, many, meter, quote, section, sign, state, toast, until, when } from './dom.js';
import { accountOf, go, goLive, link, listens, refresh, scope, spine, spined, status, store } from './store.js';

const words = { opening: 'First message', follow: 'Follow check', follow_again: 'Follow reminder', email: 'Email question', email_again: 'Email reminder', final: 'Final message', public: 'Public reply', manual: 'Your reply' };
export const kindOf = (o) => (o.kind === 'public_reply' ? 'Public reply' : words[o.purpose] ?? 'Message');
export const sentState = { sent: ['running', 'Sent'], would_send: ['testing', 'Would have sent'], queued: ['draft', 'Waiting to go'], sending: ['draft', 'Sending'], failed: ['failed', 'Not sent'], unknown: ['needs', 'Not sure it arrived'], cancelled: ['put_away', 'Not sent'] };

export async function home() {
  const el = h('div', { class: 'main' });
  const draw = async () => {
    const s = store.state;
    if (!s.accounts.length) return fill(el, welcome());
    const d = await api('GET', `/home${scope()}`);
    const shown = store.account ? [accountOf(store.account)] : s.accounts;
    const testing = shown.every((a) => a.mode === 'test');
    const tokens = shown.filter((a) => a.token.state !== 'ok');
    const noted = d.automations.filter((a) => a.status === 'on' && a.note);
    const needs = d.people.length + d.unsure.length + tokens.length + noted.length;
    const today = testing ? d.today.wouldSend : d.today.sent;
    const on = d.automations.filter((a) => a.status === 'on').length;
    const next = Math.min(...shown.map((a) => a.nextCheck ?? Infinity));

    fill(el,
      h('section', { class: 'lead' },
        h('div', { class: 'top' }, h('span', null, 'Needs you'), h('span', { class: 'dim' }, testing ? 'Would have sent today' : 'Sent today')),
        h('div', { class: 'bot' }, h('span', { class: 'fig' }, String(needs)), h('span', { class: `fig dim ${today > 999 ? 'long' : ''}` }, String(today))),
        h('div', { class: 'foot' }, h('span', { class: 'caps' }, `${longDate(Date.now())} \u00b7 ${atTime(Date.now())}`),
          h('span', { class: 'caps' }, `${many(on, 'automation')} on \u00b7 ${s.stopped ? 'stopped' : Number.isFinite(next) ? `next check ${until(next, s.now)}` : 'not checking'}`))),
      shown.filter((a) => a.mode === 'test' && a.token.state === 'ok').map((a) => h('div', { class: 'plate notice' }, sign('testing'), h('div', { class: 'grow' }, h('b', null, `@${a.username} is in test mode`),
        h('p', { class: 'small' }, 'It reads real comments and messages and shows what it would have sent. Nobody receives anything.')), button('Go live', () => goLive(a), 'ink'))),
      h('div', { class: 'cols' },
        h('div', null,
          section(1, 'Needs you'),
          h('div', { class: 'stack' }, needs === 0 && h('div', { class: 'plate pad small' }, 'Nothing needs you. Questions people ask, and messages that did not go through, appear here.'),
            tokens.map((a) => tile(a.id, 'failed', h('b', null, `@${a.username} is disconnected`), 'Nothing can be read or sent until you paste a new token.', button('Fix', () => go('/settings')))),
            d.unsure.map((o) => tile(o.accountId, 'needs', h('b', null, `Did this public reply to @${o.username ?? 'someone'} appear?`), `${quote(o.text)}. It has not been sent again.`, resolveButtons(o.id, draw))),
            noted.map((a) => tile(a.accountId, 'needs', h('b', null, a.name), a.note, button('Open', () => go(`/automations/${a.id}`)))),
            d.people.map((p) => tile(p.accountId, 'needs', p.direction === 'in' && p.said ? h('span', { class: 'voice clip' }, quote(p.said)) : h('b', null, `@${p.username ?? 'someone'}`), `@${p.username ?? 'someone'} \u00b7 ${when(p.at, s.now)}. ${p.reason}`, button('Open', () => go(`/inbox/${p.id}`))))),
          section(2, 'Automations', d.automations.length > 0 && link('/automations', { class: 'small' }, 'See all')),
          h('div', { class: 'stack' }, d.automations.length ? d.automations.slice(0, 6).map(card) : empty('No automations yet', 'Choose a post and a keyword, write the message, and see it exactly as it will look on Instagram.', button('Make an automation', () => go('/automations/new'), 'ink')))),
        h('div', null,
          section(3, 'Latest'),
          h('div', { class: 'plate list' }, d.activity.length ? d.activity.map((o) => line(o, s.now)) : h('p', { class: 'pad small' }, 'Every message appears here as it goes out, or as it would have gone out in test mode.')),
          section(4, 'Health'),
          h('div', { class: 'stack' }, shown.map((a) => health(a, s)))),
      ));
  };
  await draw();
  return { title: 'Home', el, refresh: draw };
}

const tile = (accountId, name, title, text, ...actions) => h('div', { class: `plate tile ${spined()}` }, spine(accountId), sign(name), h('div', { class: 'txt' }, title, h('span', { class: 'small' }, text)), actions);
export const resolveButtons = (id, then) => ['arrived', 'again'].map((what) => button(what === 'arrived' ? 'It arrived' : 'Send again', async () => {
  await api('POST', `/outbox/${id}/resolve`, { what }); await refresh(); await then(); toast(what === 'arrived' ? 'Marked as sent.' : 'It will go out in a moment.');
}));

/** The stages of an automation on one unbroken line. */
export function runline(a) {
  const r = a.results;
  const c = a.config;
  const stages = [['Matched', r.matched], (c.publicReply.on && a.config.trigger.type === 'comment') && ['Replied', r.publicReplies], (c.opening.on || c.follow.on || c.email.on || c.final.on) && ['Sent', r.messages],
    c.opening.on && ['Tapped', r.taps], c.follow.on && ['Followed', r.follows], c.email.on && ['Emails', r.emails]].filter(Boolean);
  return h('div', { class: 'runline' }, stages.map(([name, n]) => h('div', { class: n ? '' : 'none' }, h('b', null, n.toLocaleString('en-GB')), h('small', null, name))));
}
export function card(a) {
  const [mark, said] = status(a);
  return link(`/automations/${a.id}`, { class: `plate tile ${spined()}` }, spine(a.accountId), h('div', { class: 'txt' },
    h('div', { class: 'row' }, h('b', { class: 'txt one' }, a.name), state(mark, said)), h('span', { class: 'small one' }, listens(a)), a.status !== 'draft' && runline(a)));
}
function line(o, now) {
  const [mark, said] = sentState[o.status];
  const inside = [sign(mark), h('span', { class: 'one' }, h('b', null, o.username ? `@${o.username}` : 'Someone'), ` \u00b7 ${kindOf(o)}`), h('time', null, when(o.at, now)), h('span'),
    h('span', { class: 'small' }, o.comment && o.kind !== 'dm' ? h('span', { class: 'voice one' }, quote(o.comment)) : h('span', { class: 'one' }, o.text), h('span', { class: 'sr' }, said)), h('span', { class: 'small' }, said)];
  const el = o.contactId ? link(`/inbox/${o.contactId}`, { class: 'ev' }, inside) : h('div', { class: 'ev' }, inside);
  return el;
}
export function health(a, s) {
  const cell = (name, value, note, extra) => h('div', null, h('div', { class: 'caps' }, name), h('div', { class: 'n' }, value), note && h('div', { class: 'small' }, note), extra);
  const [n, unit] = when(a.lastCheck, s.now).split(/(?<=^\d+) /);
  return h('div', { class: 'plate' }, h('div', { class: 'pad row' }, h('b', { class: 'txt' }, `@${a.username}`), state(a.mode === 'live' ? 'running' : 'testing', a.mode === 'live' ? 'Live' : 'Test mode')),
    h('div', { class: 'health' },
      cell('Last check', [n, unit && h('small', null, ` ${unit}`)]),
      cell('Next check', s.stopped ? 'Stopped' : a.nextCheck ? until(a.nextCheck, s.now) : 'Not running', a.waitingUntil && 'Instagram asked us to wait'),
      cell('Token', a.token.state === 'ok' ? 'Working' : 'Stopped', a.token.state === 'ok' ? 'Does not run out' : 'Needs a new one'),
      cell('This hour', [String(a.used.private), h('small', null, ` of ${a.caps.cap_private_hour}`)], 'first messages', meter(a.used.private, a.caps.cap_private_hour)),
      cell('Past day', [a.used.day.toLocaleString('en-GB'), h('small', null, ` of ${a.caps.cap_day.toLocaleString('en-GB')}`)], 'of everything', meter(a.used.day, a.caps.cap_day)),
      cell('Waiting', String(a.queued), 'to be sent')),
    h('div', { class: 'pad small' }, a.lastError ? [h('b', null, `Last problem, ${when(a.lastErrorAt, s.now)}: `), a.lastError] : 'No problems so far.'));
}

function welcome() {
  const step = (no, title, text, action) => h('li', null, h('span', { class: 'no' }, String(no)), h('div', null, h('b', null, title), h('div', { class: 'small' }, text)), action);
  return [h('section', { class: 'lead' }, h('div', { class: 'top' }, h('span', null, 'First step'), h('span', { class: 'dim' }, 'Of four')), h('div', { class: 'bot' }, h('span', { class: 'fig' }, '1'), h('span', { class: 'fig dim' }, '4')), h('div', { class: 'foot' }, h('span', { class: 'caps' }, 'Start by connecting an account'))),
    h('ol', { class: 'plate pad steps' },
      step(1, 'Connect an Instagram account', 'Paste its token in Settings. Each account starts in test mode, so nothing can go out by accident.', button('Connect', () => go('/settings'), 'ink')),
      step(2, 'Make an automation', 'Pick a post and a keyword, then write what people receive.'),
      step(3, 'Try it out', 'Pretend to comment and tap through the whole conversation.'),
      step(4, 'Go live', 'One switch for each account, when you are happy.'))];
}
