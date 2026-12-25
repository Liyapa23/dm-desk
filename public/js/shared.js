// Rules used by both the server and the browser, so that what the editor previews
// and what the server sends can never drift apart.

export const LIMITS = {
  textBytes: 1000, // Instagram: message text is UTF-8 and at most 1000 bytes
  buttonTextChars: 640, // Instagram: text above a link button
  labelChars: 20, // Instagram cuts tap labels after 20 characters
  commentChars: 300, // our own limit, public replies should be short
  keywords: 20,
  variants: 10,
};

export function byteLength(text) {
  return new TextEncoder().encode(String(text ?? '')).length;
}

/** Lower case, plain letters, single spaces. Emoji, punctuation, accents and # are ignored. */
export function normalise(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '')
    .toLowerCase()
    .replace(/['\u2018\u2019\u02bc`]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

const bare = (text) => String(text ?? '').replace(/[\ufe0f\s]/g, '');

/** Returns the keyword that matched, '' for "any comment", or null. */
export function matchKeyword(text, mode, keywords) {
  if (mode === 'any') return '';
  const said = normalise(text);
  for (const raw of keywords ?? []) {
    const word = normalise(raw);
    if (!word) {
      // A keyword made only of emoji is compared as typed.
      const symbol = bare(raw);
      if (!symbol) continue;
      if (mode === 'exact' ? bare(text) === symbol : bare(text).includes(symbol)) return raw;
      continue;
    }
    if (mode === 'exact' && said === word) return raw;
    if (mode === 'word' && ` ${said} `.includes(` ${word} `)) return raw;
    if (mode === 'contains' && said.includes(word)) return raw;
  }
  return null;
}

const YES = new Set([
  'yes', 'yes please', 'yeah', 'yea', 'yep', 'yup', 'ya', 'y', 'ok', 'okay', 'sure', 'please', 'go', 'go on',
  'send', 'send it', 'send me', 'send it please', 'please send', 'done', 'followed', 'i followed', 'ive followed',
  'following', 'im following', 'i follow you', 'ready',
]);
const YES_SYMBOL = /^[\s\ufe0f]*(👍|👌|🙌|✅|🔥|❤|💯)[\u{1f3fb}-\u{1f3ff}\ufe0f\s]*$/u;

/** Did this reply mean "tap to continue"? People on a computer cannot see the tap button, so typing counts too. */
export function isTap(text, label) {
  const said = normalise(text);
  if (!said) return YES_SYMBOL.test(String(text ?? ''));
  return said === normalise(label) || said === normalise(String(label ?? '').slice(0, LIMITS.labelChars)) || YES.has(said);
}

const STOP = new Set([
  'stop', 'stop it', 'stop please', 'please stop', 'stop messaging me', 'stop messages', 'stop sending', 'stop sending me messages',
  'stop dming me', 'unsubscribe', 'unsubscribe me', 'opt out', 'optout', 'leave me alone', 'no more messages', 'dont message me',
  'do not message me', 'remove me', 'stop texting me', 'stop this',
]);

export function isStop(text) {
  return STOP.has(normalise(text));
}

/** Pulls one valid address out of a reply such as "sure, it's Jo@Example.com!". Returns null if there is none. */
export function findEmail(text) {
  const source = String(text ?? '').slice(0, 2000);
  for (const [found] of source.matchAll(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+/gi)) {
    const email = found.replace(/^[^a-z0-9]+/i, '').replace(/[^a-z0-9]+$/i, '').toLowerCase();
    const [local, domain, extra] = email.split('@');
    if (extra !== undefined || !local || !domain || email.length > 254 || local.length > 64) continue;
    if (local.endsWith('.') || local.includes('..')) continue;
    const parts = domain.split('.');
    if (parts.length < 2 || !/^[a-z]{2,24}$/.test(parts.at(-1))) continue;
    if (parts.every((p) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(p))) return email;
  }
  return null;
}

/** "Jamie Okafor ✨" gives "Jamie". Names that are plainly not a first name give ''. */
export function firstName(name) {
  const first = String(name ?? '').normalize('NFKC').trim().split(/[\s|,/•·]+/)[0] ?? '';
  if (/[\d_@]|\p{L}\.\p{L}/u.test(first) || /^(the|mr|mrs|ms|miss|dr|prof|sir)\.?$/i.test(first)) return '';
  const word = first.replace(/[^\p{L}\p{M}'’-]/gu, '');
  if (word.length < 2 || word.length > 20) return '';
  return word === word.toUpperCase() ? word[0] + word.slice(1).toLowerCase() : word;
}

/** Fills {first_name} and {username}. When we do not know one, it closes the gap: "Hey {first_name}!" gives "Hey!". */
export function fill(template, person) {
  const values = { first_name: firstName(person?.name), username: person?.username ? `@${person.username}` : '' };
  return String(template ?? '')
    .replace(/([ \t]*)\{(first_name|username)\}/g, (_, gap, key) => (values[key] ? gap + values[key] : ''))
    .replace(/^[ \t,!]+(?=\S)/, (lead) => (/^\s*\{/.test(template) ? '' : lead));
}

export const usesFirstName = (...texts) => texts.some((t) => String(t ?? '').includes('{first_name}'));

/** Only ordinary web links are allowed. Returns the tidy link or null. */
export function safeLink(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 2000 || /[\s\u0000-\u001f]/.test(text)) return null;
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || !url.hostname.includes('.')) return null;
  return url.href;
}

export function blankConfig(type = 'comment') {
  return {
    trigger: { type, scope: 'post', mediaId: null, match: 'word', keywords: [] },
    publicReply: { on: type === 'comment', variants: ['Just sent it to you, check your messages.', 'Sent! Have a look in your DMs.'] },
    opening: { on: type === 'comment', text: 'Hey {first_name}! Thanks for your comment. Want me to send it over?', button: 'Yes please' },
    follow: {
      on: false,
      text: 'One quick thing first: follow us, then tap below and I will send it straight over.',
      againText: 'I cannot see the follow yet. Follow us, then tap below to try again.',
      button: 'I am following',
    },
    email: {
      on: false,
      text: 'What is the best email address for you?',
      againText: 'That does not look like an email address. Could you type it once more?',
      sendAnyway: true,
    },
    final: { on: true, text: 'Here you go {first_name}!', linkLabel: 'Open it', linkUrl: '' },
    oncePerPerson: true,
    tag: '',
  };
}
