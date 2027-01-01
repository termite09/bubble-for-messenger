// Messenger, live: its panel (a hidden window on the inbox), the chat state (lib/chats),
// what the page last said about unread and reachability, and the reads that keep them fresh.
// main.js composes one of these with the bubble.
const { createPanel: createRealPanel } = require('./panel');
const { fetchAvatar: fetchRealAvatar } = require('./avatars');
const { mergeHeads, platformOfHref, LIMIT } = require('../lib/recent');
const chatsLib = require('../lib/chats');

function createAccount({
  site,
  log,
  settings,
  patchPins,
  overFullscreen = true,
  onLanded = () => {},
  onChanged = () => {},
  onUnread = () => {},
  onStatus = () => {},
  onShown = () => {},
  onBlurred = () => {},
  onHidden = () => {},
  onPin = () => {},
  onCloseRequest = () => {},
  panelHeight = () => 'standard',
  closeOnBlur = () => false,
  createPanel = createRealPanel,
  fetchAvatar = fetchRealAvatar,
}) {
  let chats = chatsLib.initialState();
  let unread = 0;
  let status = { connection: 'online', signedOut: false };
  let landed = null; // { href, at }: the last chat a message landed in, for the disc click
  // The chat the panel is showing while the user works in it — one reached by searching the
  // inbox is not in the list, and still deserves a head (with the ring) and a pin.
  let showing = null;
  const panel = createPanel({
    site,
    log,
    overFullscreen,
    onUnread: (n) => {
      // A title flash ("Name messaged you") says nothing about the count: keep the last one.
      if (n === null) return;
      unread = n;
      onUnread(n);
    },
    onRows: (rows) => refresh(rows),
    onStatus: (s) => {
      status = s;
      onStatus(s);
    },
    onShown: () => {
      onShown();
      refreshShowing();
    },
    // Put away by a click elsewhere (close-on-click-away on): its chat is remembered.
    onBlurred: () => {
      close();
      onBlurred();
    },
    onHidden,
    onNavigated: (url) => navigated(url),
    onCloseRequest,
    panelHeight,
    closeOnBlur,
    // The panel's pin button on an inbox row: that row as the page read it (a handle of
    // this site's, a name). Main keeps the pins.
    onPin: (row) => {
      if (!row || typeof row !== 'object') return;
      if (platformOfHref(row.href) === site.id && typeof row.name === 'string')
        onPin(chatsLib.pinOf(row));
    },
  });

  // What the panel's pin buttons show on the inbox's rows: which chats are pinned.
  function syncPin() {
    panel.setPinState({ pins: ownPins().map((p) => p.href) });
  }

  // The user went back to the list in the panel (Back is shown there): no chat is active, and
  // its head loses the ring. Not a step of an open the app is staging, which passes the list.
  function navigated(url) {
    let onList = false;
    try {
      onList = new URL(url).pathname === '/';
    } catch (e) {}
    const opening = typeof panel.isOpening === 'function' && panel.isOpening();
    if (onList && !opening && panel.isShowing() && chats.activeHref) {
      chats = chatsLib.openChat(chats, null);
      showing = null;
      syncPin();
      onChanged({ displayChanged: false });
      return undefined;
    }
    return refreshShowing();
  }

  // Where the panel went, while the user is looking at it: the chat it shows becomes the
  // active one (its head in the stack, ringed). An open staged by the app lands on what it
  // asked for and changes nothing.
  async function refreshShowing() {
    if (!panel.isShowing()) return; // staged out of sight does not count
    const next = await panel.readShowing().catch(() => null);
    if (!panel.isShowing()) return; // put away while the page was asked
    const before = showing;
    showing = next;
    const href = next ? next.href : null;
    const changed = (before && before.href) !== href;
    if (href && chats.activeHref !== href) chats = chatsLib.openChat(chats, href);
    syncPin();
    if (changed) onChanged({ displayChanged: false });
  }

  // A chat with its picture, or the two faces of a group that has none.
  async function withPictures(ses, it) {
    const [avatar, avatar2] = await Promise.all([
      fetchAvatar(ses, it.avatarUrl),
      it.avatarUrl2 ? fetchAvatar(ses, it.avatarUrl2) : null,
    ]);
    return { ...it, avatar, ...(avatar2 ? { avatar2 } : {}) };
  }
  const stamp = (item) => ({ ...item, platform: site.id });
  const ownPins = () => settings().pins.filter((p) => platformOfHref(p.href) === site.id);
  const otherPins = () => settings().pins.filter((p) => platformOfHref(p.href) !== site.id);
  syncPin(); // the preload reads a row more for each pin, from the first read

  // Take in the chat list — pushed by the panel's preload as it changes, or read from the
  // page by the safety poll — and say when a chat turned unread with someone else's message.
  // Reads do not overlap: one at a time, with a request arriving mid-read served by one more
  // read after it.
  const stats = { pushes: 0, polls: 0 };
  let refreshing = false;
  let refreshAgain = false;
  let pendingRows = null;
  async function refresh(pushed = null) {
    if (pushed) pendingRows = pushed;
    if (refreshing) {
      refreshAgain = true;
      return;
    }
    refreshing = true;
    try {
      let rows = pendingRows;
      pendingRows = null;
      if (rows) stats.pushes++;
      else {
        if (panel.isLoading()) return; // a page mid-reload has no rows worth reading
        stats.polls++;
        rows = await panel.readRecentChats(LIMIT + ownPins().length); // room for the pinned
      }
      if (!rows) return; // the list is scrolled: keep what we last knew rather than read the wrong rows
      const ses = panel.session();
      const next = await Promise.all(rows.map((r) => withPictures(ses, r)));
      const result = chatsLib.reduceRecent(chats, next, {
        visible: panel.isShowing(),
        now: Date.now(),
      });
      chats = result.state;
      if (!result.changed) return;
      refreshPins();
      onChanged({ displayChanged: result.displayChanged });
      if (result.landed) {
        landed = { href: result.landed.href, at: Date.now() };
        onLanded(stamp(result.landed));
      }
    } finally {
      refreshing = false;
      if (refreshAgain) {
        refreshAgain = false;
        refresh();
      }
    }
  }

  // A pinned chat that is in the list again keeps its saved name and picture URL fresh.
  function refreshPins() {
    const { pins, changed } = chatsLib.refreshPins(ownPins(), chats.recent);
    if (changed) patchPins([...otherPins(), ...pins]);
  }

  // The stack: recent chats and pinned ones (lib/recent mergeHeads), each with its picture. A
  // pinned chat missing from the list gets its picture from the URL saved when it was pinned.
  async function stackItems() {
    const ses = panel.session();
    return Promise.all(
      mergeHeads(ownPins(), chats.recent).map(async (it) =>
        stamp('avatar' in it ? it : await withPictures(ses, it)),
      ),
    );
  }

  // Putting a chat away — on the disc, on the shield, or by the panel losing focus — remembers
  // it for reopening (settings.reopenLast seconds).
  function close() {
    chats = chatsLib.closeChat(chats, Date.now());
  }

  return {
    site,
    panel,
    chats: () => chats,
    unread: () => unread,
    status: () => status,
    landed: () => landed,
    syncPin,
    // What is known about a chat that can be pinned: its list row, or the chat showing.
    rowFor: (href) =>
      chats.recent.find((r) => r.href === href) ||
      (showing && showing.href === href ? showing : null),
    stats: () => ({ ...stats }),
    refresh,
    stackItems,
    close,
    // Open a conversation beside `bounds` (the head column, or the disc). The one already in
    // front has nothing to load: the panel is only brought forward, the reader's place kept.
    async open(href, bounds) {
      if (panel.isShowing() && chats.activeHref === href) return panel.showAt(bounds);
      chats = chatsLib.openChat(chats, href);
      return panel.openThread(href, bounds);
    },
    openInbox(bounds) {
      chats = chatsLib.openChat(chats, null);
      return panel.openInbox(bounds);
    },
    newMessage: () => panel.newMessage(),
    openPreferences(bounds) {
      chats = chatsLib.openChat(chats, null);
      return panel.openPreferences(bounds);
    },
    async reply(href, text) {
      return panel.sendReply(href, text);
    },
    // A disc click with nothing open: the remembered chat, or the stack.
    discClick: (now, seconds) => chatsLib.discClick(chats, now, seconds),
    hide() {
      panel.hide();
    },
    destroy: () => panel.destroy(),
  };
}

module.exports = { createAccount };
