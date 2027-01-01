// The chat state and its transitions, pure: what the recent list last said, which chat is
// open, which one was put away. main.js holds one state object and calls these.
const { reopenOpen } = require('./recent');
const { pictureKey } = require('./pictures');

const initialState = () => ({
  recent: [], // rows from the list, each with its avatar data URL
  recentKey: '', // everything a row carries: a change means a read is new
  displayKey: '', // what the stack draws: a change means the stack must be redrawn
  seeded: false, // the first read establishes state; it never announces anything
  activeHref: null, // the chat the panel is showing; null = inbox or nothing
  lastChat: null, // { href, closedAt }: put away, one disc click from reopening for a while
});

// Which picture a head wears, and whether it could be had: a row read with the wrong one is put
// right by the next read.
const pictureOf = (r) => [
  pictureKey(r.avatarUrl),
  Boolean(r.avatar),
  pictureKey(r.avatarUrl2),
  Boolean(r.avatar2),
];
const fullKey = (rows) =>
  JSON.stringify(
    rows.map((r) => [
      r.href,
      r.name,
      r.unread,
      r.preview,
      r.time,
      Boolean(r.muted),
      ...pictureOf(r),
    ]),
  );
const displayKeyOf = (rows) =>
  JSON.stringify(rows.map((r) => [r.href, r.name, r.unread, ...pictureOf(r)]));

const unchanged = (state) => ({ state, landed: null, changed: false, displayChanged: false });

// A new read of the list. `rows` is null when the list could not be trusted (scrolled), and an
// empty list is not trusted over a non-empty one either: it is what a page mid-reload says.
// `landed` is the chat that just turned unread with someone else's message — never the user's
// own (Messenger's "You: …", or a thread bolded for another reason), and never one the user
// can see: the panel showing the inbox, or that chat; nor one from a chat they muted. With the panel on another chat it lands.
// "You: …", and the lines Messenger writes for what the user did. Not merely a leading "You":
// "You there?" is a friend's.
const OWN_MESSAGE =
  /^You(:|\s+(sent (an?|\d+) |unsent a message|reacted |replied to |forwarded an? |started an? ))/;
function reduceRecent(state, rows, { visible }) {
  if (!rows) return unchanged(state);
  // An empty list is never a reading: a page mid-load pushes one before its rows render. (So
  // an account with no chats at all is seeded by its first chat, whose arrival is not announced.)
  if (rows.length === 0) return unchanged(state);
  const key = fullKey(rows);
  if (key === state.recentKey) return unchanged(state);
  const before = new Map(state.recent.map((r) => [r.href, r]));
  const seen = (r) => visible && (state.activeHref === null || state.activeHref === r.href);
  const landed = state.seeded
    ? rows.find((r, i) => {
        const old = before.get(r.href);
        if (!r.unread || r.muted || OWN_MESSAGE.test(r.preview) || seen(r)) return false;
        return old ? !old.unread || old.preview !== r.preview : i === 0;
      }) || null
    : null;
  const displayKey = displayKeyOf(rows);
  return {
    state: { ...state, recent: rows, recentKey: key, displayKey, seeded: true },
    landed,
    changed: true,
    displayChanged: displayKey !== state.displayKey,
  };
}

// What is saved of a chat when it is pinned.
const pinOf = ({ href, name, avatarUrl, avatarUrl2 }) => ({
  href,
  name,
  avatarUrl: avatarUrl || null,
  ...(avatarUrl2 ? { avatarUrl2 } : {}),
});

// A pinned chat that is in the list again keeps its saved name and picture URL fresh, so it
// still shows after the old picture URL has expired.
function refreshPins(pins, recent) {
  const byHref = new Map(recent.map((r) => [r.href, r]));
  let changed = false;
  const next = pins.map((p) => {
    const r = byHref.get(p.href);
    const same = (k) => (r[k] || null) === (p[k] || null);
    if (!r || ['name', 'avatarUrl', 'avatarUrl2'].every(same)) return p;
    changed = true;
    return pinOf(r);
  });
  return { pins: changed ? next : pins, changed };
}

// A disc click with unread messages opens the newest received one: the chat whose message
// landed last and is still unread (someone else's, never the user's own); before anything has
// landed, the top unread chat. Returns { href } or null.
function pickUnread({ recent, landed }) {
  const received = (r) => Boolean(r && r.unread && !r.muted && !OWN_MESSAGE.test(r.preview));
  if (landed && received(recent.find((r) => r.href === landed.href))) return { href: landed.href };
  const top = recent.find(received);
  return top ? { href: top.href } : null;
}

const openChat = (state, href) => ({ ...state, activeHref: href, lastChat: null });

// Putting a chat away: remembered for reopening, and no longer the open one.
const closeChat = (state, now) =>
  state.activeHref
    ? { ...state, activeHref: null, lastChat: { href: state.activeHref, closedAt: now } }
    : state;

// A click on the disc with nothing open: the remembered chat, or the stack.
const discClick = (state, now, seconds) =>
  reopenOpen(state.lastChat, now, seconds)
    ? { action: 'reopen', href: state.lastChat.href }
    : { action: 'stack' };

module.exports = {
  initialState,
  reduceRecent,
  pinOf,
  refreshPins,
  openChat,
  closeChat,
  discClick,
  pickUnread,
};
