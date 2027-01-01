const { app, shell, screen, powerMonitor, nativeTheme, net } = require('electron');
const { panelPosition } = require('../lib/layout');
const { unreadFromTitle } = require('../lib/unread');
const {
  isCallUrl,
  isInternal,
  staysInPanel,
  browserUrl,
  matchesUrlPattern,
} = require('../lib/links');
const { looksLikeErrorPage, errorRetryDelay } = require('../lib/refresh');
const liveness = require('../lib/liveness');
const { connectionState, signedOut } = require('../lib/status');
const { MESSENGER } = require('../lib/sites');
const { CAPS } = require('../lib/platform');
const { joinAllSpaces } = require('./workspaces');
const { createFloatingWindow, ipcFor } = require('./floating-window');
const { hashHref } = require('./log');
const { CHANNELS } = require('../lib/ipc');
const { normalizeRows, platformOfHref } = require('../lib/recent');

const LIVENESS_TICK_MS = 30 * 1000;
const ENGAGED_MS = 10 * 60 * 1000; // typed in this recently: not idle, whatever the page holds
const CAPTURE_DEADLINE_MS = 300; // the picture held over a chat switch, or staging instead
// The page scripts for each site (lib/sites): the same surface, a different page.

// A session keeps one webRequest listener per event, and every panel shares the one session:
// one listener per session here, sorting each request to the panels whose patterns it
// matches. `watch` returns the way out.
const watches = new Map(); // session -> Set of { urls, onCompleted, onError }
function watchRequests(ses, entry) {
  if (!watches.has(ses)) watches.set(ses, new Set());
  const entries = watches.get(ses);
  entries.add(entry);
  const apply = () => {
    const urls = [...new Set([...entries].flatMap((e) => e.urls))];
    const dispatch = (kind) => (d) => {
      for (const e of entries)
        if (e.urls.some((pattern) => matchesUrlPattern(d.url, pattern))) e[kind](d);
    };
    if (!urls.length) {
      ses.webRequest.onCompleted(null);
      ses.webRequest.onErrorOccurred(null);
      return;
    }
    ses.webRequest.onCompleted({ urls }, dispatch('onCompleted'));
    ses.webRequest.onErrorOccurred({ urls }, dispatch('onError'));
  };
  apply();
  return () => {
    entries.delete(entry);
    apply();
  };
}
// Trial (audit, Sept 2026): set back to false if messages stop arriving while hidden.
const PANEL_THROTTLE = true;
const noLog = { debug() {}, info() {}, warn() {}, error() {} };

// One panel per site (lib/sites; Messenger by default): a hidden window on the site's inbox.
// `onShown` fires once the panel is actually visible to the user (not merely staged at opacity
// 0), so the bubble can dock the open chat's avatar beside it at the right moment. `onBlurred`
// fires when the panel put itself away because it lost focus (closeOnBlur on, the user went
// elsewhere); `onHidden` whenever a showing panel goes away, for whatever reason.
function createPanel({
  site = MESSENGER,
  onUnread,
  onRows = () => {},
  onStatus = () => {},
  onShown = () => {},
  onBlurred = () => {},
  onHidden = () => {},
  onNavigated = () => {},
  onPin = () => {},
  onCloseRequest = () => {},
  panelHeight = () => 'standard',
  closeOnBlur = () => false,
  overFullscreen = true,
  log = noLog,
  scrape = require('./scrape'),
  caps = CAPS,
}) {
  // The site's page wash in each theme: the window's own colour, so nothing shows through
  // before the page paints or around its edges.
  const washFor = site.wash;
  // Opaque, in the wash of the current theme, with macOS's own rounded corners and shadow: a
  // transparent window with a shadow would be recomposited on every frame the page changes.
  const win = createFloatingWindow({
    level: 'floating',
    width: 420,
    height: 640,
    overFullscreen,
    hasShadow: true,
    transparent: false,
    roundedCorners: true,
    backgroundColor: washFor(nativeTheme.shouldUseDarkColors),
    url: site.home,
    userAgent: site.userAgent,
    // The preload watches the chat list and reports its rows (see renderer/panel-preload.js).
    preload: 'panel-preload.js',
    // The page spends its life hidden. Chromium's timer throttling for hidden pages is on
    // (PANEL_THROTTLE): its keepalives survive it, messages arrive over the socket regardless,
    // and the page idles instead of running its timers at full rate. Its scripts are the same
    // multi-megabyte bundle every load: cache them compiled.
    webPreferences: { backgroundThrottling: PANEL_THROTTLE, v8CacheOptions: 'bypassHeatCheck' },
    caps,
  });

  // Put away, and say so if it was showing (a staged panel at opacity 0 is not "showing").
  let showing = false;
  // Losing focus: by default the panel stays — to drag a file in from Finder, paste from
  // another app, or glance away mid-conversation (hiding ended 300 of 496 chats in one log).
  // With "Close when you click elsewhere" on, a peek goes away as it used to, but a chat you
  // have typed, pasted or dropped something in (`engaged`, until it is put away) stays. The
  // disc, ✕ and Esc always put it away.
  let engaged = false;
  let engagedAt = -Infinity;
  // Counted, so an open that was asked for before the panel was put away knows to stop there
  // instead of bringing it back. A page staged for a quick reply is left staged: nobody sees it,
  // and a hidden one would take no input.
  let putAways = 0;
  let sendingReply = false;
  function hide() {
    putAways += 1;
    if (!sendingReply) win.hide();
    engaged = false;
    if (!showing) return;
    showing = false;
    onHidden();
  }
  win.on('blur', () => {
    log.debug('panel blur', { showing, engaged });
    if (!closeOnBlur() || (showing && engaged)) return;
    hide();
    onBlurred();
  });
  ipcFor(win).on(CHANNELS.PANEL_ENGAGED, () => {
    if (!showing) return;
    engaged = true;
    engagedAt = Date.now();
  });
  ipcFor(win).on(CHANNELS.PANEL_CLOSE, () => onCloseRequest());
  // ↗: the chat (or the inbox) on messenger.com, in the browser.
  ipcFor(win).on(CHANNELS.PANEL_BROWSER, () => {
    const url = win.webContents.getURL();
    if (isInternal(url, site.domain)) shell.openExternal(url);
  });
  // Diagnostics for the open path (a Windows report of the list showing where a thread
  // landed): where the page goes, and how big it is, as it happens.
  const pathKind = (url) => {
    try {
      const { pathname } = new URL(url);
      return platformOfHref(pathname) ? 'thread' : pathname === '/' ? 'list' : 'other';
    } catch (e) {
      return 'none';
    }
  };
  win.on('resize', () => log.debug('panel resized', { size: win.getContentSize() }));
  // The chat list's rows, pushed by the preload whenever they change; and the pin button.
  ipcFor(win).on(CHANNELS.PANEL_ROWS, (rows) => onRows(normalizeRows(rows)));
  // The pin button on an inbox row: the row, as the page read it.
  ipcFor(win).on(CHANNELS.PANEL_PIN, (row) => onPin(row));
  // The panel is the app's connection to Messenger: it is only ever hidden, never closed (Cmd+W
  // or a page's window.close would otherwise destroy it) — except by the app quitting, which
  // closes every window and must not be held up. A crashed page is loaded again.
  let quitting = false;
  const onQuit = () => {
    quitting = true;
  };
  app.on('before-quit', onQuit);
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      hide();
    }
  });
  let crashes = 0;
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload();
    }, errorRetryDelay(crashes++));
  });
  win.webContents.on('unresponsive', () => log.warn('panel unresponsive'));
  win.webContents.on('responsive', () => log.info('panel responsive again'));

  // The frame and compact styling are re-applied after any navigation (a full reload drops
  // injected CSS) — see did-finish-load below.
  let compact = false;

  // The page's theme follows the app's Appearance setting: main.js sets nativeTheme.themeSource
  // from it, so shouldUseDarkColors is the answer for System (macOS decides) and Light / Dark
  // alike, and 'updated' fires for either kind of change. Messenger renders its own choice into
  // <html> on every load, hence the re-apply above.
  const applyTheme = () => {
    win.setBackgroundColor(washFor(nativeTheme.shouldUseDarkColors));
    scrape.setTheme(win.webContents, nativeTheme.shouldUseDarkColors);
  };
  nativeTheme.on('updated', applyTheme);

  // Keep the hidden page live. lib/liveness decides when a reload is due — after the Mac
  // wakes, after its connection dropped and stayed down, after a failed load, or when nothing
  // has completed for a long while — from what the network and the power state report here;
  // never while the panel is showing, never in a loop. Facebook's static error page is retried
  // with backoff separately.
  let live = liveness.initial(Date.now());
  // The disc shows whether Messenger is reachable and whether anyone is signed in.
  let lastStatus = '';
  const reportStatus = () => {
    if (win.isDestroyed()) return; // a request settling as the app quits
    const status = {
      connection: connectionState({ online: net.isOnline(), socketErrorAt: live.socketErrorAt }),
      signedOut: signedOut(win.webContents.getURL()),
    };
    const key = JSON.stringify(status);
    if (key === lastStatus) return;
    lastStatus = key;
    onStatus(status);
  };
  const note = (event) => {
    const before = live;
    live = liveness.reduce(live, event, Date.now());
    if (before.resumePending && !live.resumePending && event === 'socket-open')
      log.info('wake settled without a reload');
    reportStatus();
  };
  const unwatch = watchRequests(win.webContents.session, {
    urls: [...site.socketUrls],
    onCompleted: (d) => note(d.resourceType === 'webSocket' ? 'socket-open' : 'request-ok'),
    onError: (d) => {
      if (d.resourceType === 'webSocket') note('socket-error');
    },
  });
  const onSuspend = () => note('suspend');
  const onResume = () => note('resume');
  powerMonitor.on('suspend', onSuspend);
  powerMonitor.on('resume', onResume);
  // Chromium's own error page fires did-finish-load too; that is not a load of Messenger. A
  // new navigation clears the mark (a failure mid-body has no error page and no finish).
  let loadFailed = false;
  win.webContents.on('did-start-navigation', (details) => {
    if (details && details.isMainFrame && !details.isSameDocument) loadFailed = false;
  });
  win.webContents.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    loadFailed = true;
    note('fail-load');
  });
  const calls = new Set(); // call windows open now: the page that opened them must stay
  let reviving = false;
  async function keepLive() {
    reportStatus();
    if (reviving || opening || calls.size) return;
    const visible = win.isVisible();
    const url = win.webContents.getURL();
    const verdict = liveness.decide(live, {
      visible,
      idle:
        showing &&
        Date.now() - engagedAt >= ENGAGED_MS &&
        isInternal(url, site.domain) &&
        pathKind(url) !== 'other',
      focused: win.isFocused(),
      online: net.isOnline(),
      now: Date.now(),
    });
    if (!verdict.reload) return;
    if (!visible) {
      log.info('panel reload', { reason: verdict.reason });
      note('reload');
      win.webContents.reload();
      return;
    }
    reviving = true;
    try {
      if ((await scrape.hasDraft(win.webContents)) || !showing || opening) return;
      log.info('panel reload', { reason: verdict.reason, open: true });
      note('reload');
      await enqueue(reviveOpen);
    } finally {
      reviving = false;
    }
  }
  const livenessTimer = setInterval(() => {
    keepLive().catch((err) => log.warn('liveness check failed', { err }));
  }, LIVENESS_TICK_MS).unref();
  let pinState = { pins: [] };
  const sendPinState = () => {
    if (!win.isDestroyed()) win.webContents.send(CHANNELS.PANEL_PIN_STATE, pinState);
  };
  let errorRetries = 0;
  let errorTimer = null;
  win.webContents.on('did-finish-load', async () => {
    if (loadFailed) {
      loadFailed = false;
      return;
    }
    sendPinState(); // a fresh preload knows no pins
    scrape.setFrame(win.webContents, true);
    scrape.setCompact(win.webContents, compact);
    applyTheme();
    note('loaded');
    clearTimeout(errorTimer);
    const doc = await scrape
      .run(
        win.webContents,
        `({
      elementCount: document.getElementsByTagName('*').length,
      interstitial: !!document.querySelector('.uiInterstitial, #back, #icon'),
    })`,
      )
      .catch(() => null);
    if (!looksLikeErrorPage(doc)) {
      errorRetries = 0;
      return;
    }
    // Never reload a page the user is looking at: a small login or checkpoint page can look
    // like Facebook's error page to the probe.
    errorTimer = setTimeout(() => {
      if (!win.isVisible()) win.webContents.reload();
    }, errorRetryDelay(errorRetries++));
  });

  win.webContents.on('page-title-updated', (_event, title) => {
    if (!win.isDestroyed()) onUnread(unreadFromTitle(title));
  });

  // Never spawn a second window: it would carry the Facebook session with none of this
  // window's navigation policy. Messenger pages open in the panel itself, the rest externally.
  // A call is the exception: it needs a window, or it would replace the chat list this app lives
  // off. It is a plain one (it must be movable and closable), under the same rules as the rest:
  // sandboxed, no preload, and it neither leaves Meta's pages nor opens windows itself.
  const CALL_WINDOW = {
    width: 900,
    height: 640,
    title: 'Call',
    alwaysOnTop: true, // no Dock icon to find it by
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  };
  win.webContents.on('did-create-window', (call) => {
    calls.add(call);
    call.on('closed', () => calls.delete(call));
    call.webContents.setWindowOpenHandler(({ url }) => {
      const target = browserUrl(url);
      if (target) shell.openExternal(target);
      return { action: 'deny' };
    });
    call.webContents.on('will-navigate', guardNavigation);
    call.webContents.on('will-redirect', guardNavigation);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isCallUrl(url, site.domain))
      return { action: 'allow', overrideBrowserWindowOptions: CALL_WINDOW };
    if (isInternal(url, site.domain))
      win.loadURL(url).catch((err) => log.debug('panel load failed', { err }));
    else {
      const target = browserUrl(url);
      if (target) shell.openExternal(target);
    }
    return { action: 'deny' };
  });

  // A navigation the panel may not follow goes to the browser instead. `will-navigate` covers
  // what the page starts; `will-redirect` covers where a server sends it (a 30x off Meta's hosts
  // would otherwise carry the session out); `did-navigate` is the last resort should either be
  // bypassed: back to the inbox.
  const guardNavigation = (event, url) => {
    if (staysInPanel(url, site.domain)) return;
    event.preventDefault();
    const target = browserUrl(url);
    if (target) shell.openExternal(target);
  };
  win.webContents.on('will-navigate', guardNavigation);
  win.webContents.on('will-redirect', guardNavigation);
  // Off the site, or on a part of it that is not messaging (reached in-page, by pushState):
  // back to the inbox.
  const belongs = (url) => {
    if (!staysInPanel(url, site.domain)) return false;
    try {
      const u = new URL(url);
      return !isInternal(url, site.domain) || site.panelPath(u.pathname);
    } catch (e) {
      return false;
    }
  };
  win.webContents.on('did-navigate', (_event, url) => {
    log.debug('panel navigated', { kind: pathKind(url), inPage: false });
    reportStatus();
    if (!belongs(url)) win.loadURL(site.home).catch(() => {});
    else onNavigated(url);
  });
  win.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return;
    log.debug('panel navigated', { kind: pathKind(url), inPage: true });
    if (!belongs(url)) win.loadURL(site.home).catch(() => {});
    else onNavigated(url);
  });

  // A single open thread is shorter than the full inbox. It is kept the same width, though:
  // below ~400px Messenger drops into a single-column layout that shows the chat list instead
  // of the conversation, so a narrower panel would render the wrong thing.
  // Tall (a setting): the height of the screen it opens on, less a margin, for long chats.
  const SIZES = { full: [420, 640], compact: [420, 560] };
  const TALL_MARGIN = 16;

  function resize(mode, bubbleBounds) {
    const [w, h] = SIZES[mode];
    const area = screen.getDisplayMatching(bubbleBounds).workArea;
    win.setSize(w, panelHeight() === 'tall' ? Math.max(h, area.height - TALL_MARGIN) : h);
  }

  function place(bubbleBounds) {
    const area = screen.getDisplayMatching(bubbleBounds).workArea;
    const [width, height] = win.getSize();
    const { x, y } = panelPosition(bubbleBounds, area, { width, height });
    win.setPosition(x, y);
  }

  // Staging shows the window at opacity 0 so page clicks dispatch; while it is invisible it
  // must not swallow the user's own clicks on whatever is underneath.
  function stage() {
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.showInactive();
  }
  function reveal() {
    win.setOpacity(1);
    win.setIgnoreMouseEvents(false);
    win.show();
    win.focus();
    showing = true;
    onShown();
    // What the page looks like once it is on screen, and a moment later: the viewport it
    // has, and whether the thread is still in front. Six page scripts per open, so only where
    // the open path has not been verified (lib/platform openVerified).
    if (caps.openVerified) return;
    for (const after of [0, 300, 1200]) {
      setTimeout(async () => {
        if (win.isDestroyed()) return;
        const view = await scrape.viewport(win.webContents);
        log.debug('panel revealed', { after, ...view, kind: pathKind(win.webContents.getURL()) });
      }, after).unref();
    }
  }

  // Opens are serialised: a second fan click while one is still staging would otherwise
  // interleave its reload / row-click with the first. The chain never rejects.
  // `opening` while one runs: the page passes through the list on its way to a chat, which is
  // not the user going back to it (account.js).
  let queue = Promise.resolve();
  let opening = false;
  const enqueue = (fn) =>
    (queue = queue
      .then(async () => {
        if (win.isDestroyed()) return undefined; // a destroyed panel has nothing left to do
        opening = true;
        try {
          return await fn();
        } finally {
          opening = false;
        }
      })
      .catch((err) => log.warn('panel action failed', { err })));

  // The picture the panel shows, held over its page (scrape.cover). False when none can be had
  // in time: a capture is a few ms warm (measured: 3–16 ms at 420×560 on a 2× display), the
  // first of a session can take ~200 ms, and one that never settles must not hold up the opens
  // queued behind it.
  async function holdPicture() {
    let timer;
    try {
      const image = await Promise.race([
        win.webContents.capturePage(),
        new Promise((resolve) => (timer = setTimeout(resolve, CAPTURE_DEADLINE_MS, null))),
      ]);
      if (!image || image.isEmpty()) return false;
      const jpeg = image.toJPEG(90).toString('base64');
      return (await scrape.cover(win.webContents, 'data:image/jpeg;base64,' + jpeg)) === true;
    } catch (e) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  // The end of an open: on screen — or, put away while it was under way, out of it, and ready
  // for the next.
  function finish(cancelled) {
    if (!cancelled()) return reveal();
    win.hide();
    win.setOpacity(1);
    win.setIgnoreMouseEvents(false);
  }

  async function stageThread(href, bubbleBounds, cancelled) {
    if (cancelled()) return false;
    compact = true;
    // On screen already (another chat, or the inbox): the picture it shows is held over the
    // page while the page switches underneath, then faded, so a switch reads as a crossfade
    // rather than the window blinking out. Hidden — or with no picture to hold — the press and
    // the list are staged out of sight instead (opacity 0 but rendered, so the click still
    // dispatches). Either way the list is never seen.
    const covered = showing && (await holdPicture());
    resize('compact', bubbleBounds);
    place(bubbleBounds);
    if (!covered) stage();
    try {
      await scrape.setCompact(win.webContents, true);
      // The slow path reloads the page, and the held picture goes with the old document.
      const outcome = await scrape.openThread(win.webContents, href, {
        beforeReload: () => {
          if (!cancelled()) stage();
        },
        cancelled,
      });
      await scrape.setCompact(win.webContents, true);
      // Which route the open took, and whether it got there: a thread that did not land leaves
      // the list on screen in the thread's compact size, so that one is worth a warning.
      const { via, landed } = outcome || {};
      log[landed || cancelled() ? 'debug' : 'warn']('thread open', {
        thread: hashHref(href),
        via,
        landed,
        covered,
        ...(cancelled() ? { cancelled: true } : {}),
      });
      return landed;
    } finally {
      // Whatever happened, never leave the panel staged: an invisible window still swallows
      // the clicks meant for whatever is underneath it. Nor the picture held over the page.
      place(bubbleBounds);
      finish(cancelled);
      if (covered) scrape.uncover(win.webContents);
    }
  }

  // Staged the same way a thread is: openInbox presses Messenger's own Back control with a
  // real input event, which a hidden window does not dispatch, so the page is rendered at
  // opacity 0 for the press and revealed after it.
  async function stageInbox(bubbleBounds, cancelled) {
    if (cancelled()) return;
    log.debug('inbox open', { visible: win.isVisible() });
    compact = false;
    await scrape.setCompact(win.webContents, false);
    resize('full', bubbleBounds);
    place(bubbleBounds);
    // A hidden window dispatches no input, and openInbox presses Messenger's Back control for
    // real — so a hidden panel is rendered at opacity 0 for the press. One already on screen
    // is left alone: staging it would blank it for the length of the press.
    if (!win.isVisible() && !cancelled()) stage();
    try {
      await scrape.openInbox(win.webContents);
    } finally {
      place(bubbleBounds);
      finish(cancelled);
    }
  }

  // The page the user has open, loaded afresh where it is: the chat it shows (whose address
  // alone lands on the list: scrape.openThread) or the list. Out of sight for as long as that
  // takes, and never brought forward: the keyboard stays where it is.
  async function reviveOpen() {
    const cancelled = cancelledBy();
    if (!showing) return;
    const { pathname } = new URL(win.webContents.getURL());
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    try {
      if (!platformOfHref(pathname)) return await scrape.reload(win.webContents, site.home);
      const href = pathname.replace(/\/?$/, '/');
      const outcome = await scrape.openThread(win.webContents, href, { fresh: true, cancelled });
      await scrape.setCompact(win.webContents, true);
      if (!outcome.landed && !cancelled())
        log.warn('open chat not back after a reload', { thread: hashHref(href) });
    } finally {
      win.setOpacity(1);
      win.setIgnoreMouseEvents(false);
    }
  }
  // Whether the panel has been put away since this was called.
  const cancelledBy = () => {
    const asked = putAways;
    return () => putAways !== asked;
  };

  // The inbox with Messenger's Preferences dialog up (best effort: if its menu can't be found
  // the inbox simply shows, and the gear is one click away).
  async function stagePreferences(bubbleBounds, cancelled) {
    await stageInbox(bubbleBounds, cancelled);
    if (!cancelled()) await scrape.openPreferences(win.webContents);
  }

  // Send a reply through the page without showing it: a hidden window does not dispatch the
  // trusted row click, so stage it at opacity 0 like a thread open, then hide it again. If the
  // panel is already showing, it simply switches to that thread in view.
  async function stageReply(href, text) {
    const wasHidden = !win.isVisible();
    if (wasHidden) {
      sendingReply = true;
      stage();
    }
    try {
      return await scrape.sendReply(win.webContents, href, text);
    } finally {
      // Never leave the invisible window up: it would swallow clicks meant for what's under it.
      if (wasHidden) {
        sendingReply = false;
        win.hide();
        win.setOpacity(1);
        win.setIgnoreMouseEvents(false);
      }
    }
  }

  const api = {
    win,
    site,
    isVisible: () => win.isVisible(),
    // On screen to the user — not merely staged at opacity 0.
    isShowing: () => showing,
    isOpening: () => opening,
    isLoading: () => win.webContents.isLoading(),
    liveness: () => live,
    status: () => JSON.parse(lastStatus || '{}'),
    showAt(bubbleBounds) {
      place(bubbleBounds);
      reveal();
    },
    hide,
    // The page's own sounds (a message arriving), off while the user is looking at Bubble.
    setMuted: (on) => {
      if (!win.isDestroyed()) win.webContents.setAudioMuted(on);
    },
    follow(bubbleBounds) {
      if (win.isVisible()) place(bubbleBounds);
    },
    // Home, from a page that is not Messenger's (a login step that leads nowhere, say).
    reload() {
      if (isInternal(win.webContents.getURL(), site.domain)) win.webContents.reload();
      else win.loadURL(site.home).catch((err) => log.debug('panel load failed', { err }));
    },
    readRecentChats: (limit) => scrape.readRecentChats(win.webContents, limit),
    // The chat the page is showing ({ href, name, avatarUrl }).
    readShowing: () => scrape.readShowing(win.webContents),
    // The pinned chats, for the preload: its pin buttons show them, and it reads a row more
    // for each. Kept, because every load starts the preload afresh (see did-finish-load).
    setPinState({ pins }) {
      pinState = { pins };
      sendPinState();
    },
    requestRows: () => win.webContents.send(CHANNELS.PANEL_READ),
    // Whether a page is under this panel's navigation rules: its own, or a call it opened.
    guards: (wc) => wc === win.webContents || [...calls].some((c) => c.webContents === wc),
    session: () => win.webContents.session,
    openThread: (href, bubbleBounds) => {
      const cancelled = cancelledBy();
      return enqueue(() => stageThread(href, bubbleBounds, cancelled));
    },
    openInbox: (bubbleBounds) => {
      const cancelled = cancelledBy();
      return enqueue(() => stageInbox(bubbleBounds, cancelled));
    },
    // The compose button, pressed for real on the inbox the caller has just brought up.
    newMessage: () => enqueue(() => showing && scrape.newMessage(win.webContents)),
    openPreferences: (bubbleBounds) => {
      const cancelled = cancelledBy();
      return enqueue(() => stagePreferences(bubbleBounds, cancelled));
    },
    // 'sent', 'inserted' or 'failed' (scrape.deliverReply). Serialised with opens; the queue
    // swallows rejections into undefined.
    sendReply: (href, text) =>
      enqueue(() => stageReply(href, text)).then((outcome) => outcome || 'failed'),
    setOverFullscreen: (on) => joinAllSpaces(win, on, caps),
    // For good — the close guard above only yields to the app quitting — and out of everything
    // that would otherwise keep reaching for the window.
    destroy() {
      quitting = true;
      unwatch();
      clearInterval(livenessTimer);
      clearTimeout(errorTimer);
      nativeTheme.removeListener('updated', applyTheme);
      powerMonitor.removeListener('suspend', onSuspend);
      powerMonitor.removeListener('resume', onResume);
      app.removeListener('before-quit', onQuit);
      if (!win.isDestroyed()) win.destroy();
    },
  };
  return api;
}

module.exports = { createPanel };
