const test = require('node:test');
const assert = require('node:assert');
const electron = require('./helpers/electron-stub').install();
const { from } = require('./helpers/electron-stub');
const { createBubble } = require('../src/main/bubble');
const { CHANNELS } = require('../src/lib/ipc');
const { PAD, FAN_ITEM } = require('../src/lib/layout');
const { capabilities } = require('../src/lib/platform');

const makeBubble = (overrides = {}) => {
  const calls = { click: 0, close: [], moved: [], resting: [], dismiss: 0 };
  const bubble = createBubble({
    position: { x: 1380, y: 800 },
    onClick: () => calls.click++,
    onClose: (why) => calls.close.push(why),
    onMoved: (p, resting) => {
      calls.moved.push(p);
      calls.resting.push(resting);
    },
    onContextMenu() {},
    onHeadMenu() {},
    onOpenChat() {},
    onOpenInbox() {},
    onReply() {},
    onDismiss: () => calls.dismiss++,
    dismiss: null,
    caps: capabilities('darwin'),
    ...overrides,
  });
  const win = electron.windows[electron.windows.length - 1];
  win.emit('ready-to-show'); // first layout, as Electron would trigger it
  return { bubble, win, calls };
};
const sentOn = (win, channel) =>
  win.webContents.sent.filter(([c]) => c === channel).map(([, ...a]) => a);

test('the bubble window is a sandboxed, non-focusable, screen-saver-level floating window on all Spaces', () => {
  const { win } = makeBubble();
  assert.equal(win.opts.webPreferences.sandbox, true);
  assert.equal(win.opts.webPreferences.preload.endsWith('bubble-preload.js'), true);
  assert.equal(win.opts.focusable, false);
  assert.equal(win.opts.fullscreenable, false);
  assert.equal(win.level, 'screen-saver');
  assert.deepEqual(win.workspaces, {
    visible: true,
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
  assert.deepEqual(win.ignore, { on: true, forward: true });
});

test('a press and release without movement is a click; with movement, a snap to the edge', async () => {
  const { win, calls } = makeBubble();
  electron.screen.cursor = { x: 1400, y: 820 };
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, from(win));
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_END, from(win));
  assert.equal(calls.click, 1);
  // A press from another page is ignored.
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, { sender: {} });
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_END, { sender: {} });
  assert.equal(calls.click, 1);
  // Drag left by 300px, release: the disc moves with the cursor, then eases back to the right edge.
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, from(win));
  electron.screen.cursor = { x: 1100, y: 820 };
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(calls.moved.length >= 1);
  assert.equal(calls.moved[calls.moved.length - 1].x, 1080);
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_END, from(win));
  await new Promise((r) => setTimeout(r, 320)); // the snap is 220 ms
  assert.equal(calls.click, 1);
  assert.equal(calls.moved[calls.moved.length - 1].x, 1440 - 44 - 16);
});

// Reduce Motion: no travel, the disc is simply at the edge.
test('under Reduce Motion the disc rests against the edge at once, with no snap travel', async () => {
  const { win, calls } = makeBubble();
  electron.screen.cursor = { x: 1400, y: 820 };
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, from(win));
  electron.screen.cursor = { x: 1100, y: 820 };
  await new Promise((r) => setTimeout(r, 40));
  electron.systemPreferences.reduceMotion = true;
  try {
    const before = calls.moved.length;
    electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_END, from(win));
    assert.deepEqual(
      calls.moved.slice(before).map((p) => p.x),
      [1440 - 44 - 16],
    );
  } finally {
    electron.systemPreferences.reduceMotion = false;
  }
});

test('expand grows the window for the rows, tells the page, shows the shield; a press folds it and closes', async () => {
  const { bubble, win, calls } = makeBubble();
  const before = win.getBounds();
  bubble.expand([
    { href: '/t/1/', name: 'A' },
    { href: '/t/2/', name: 'B' },
  ]);
  assert.equal(bubble.isExpanded(), true);
  assert.equal(win.getBounds().height, before.height + 3 * FAN_ITEM); // two rows plus the inbox
  const fan = sentOn(win, CHANNELS.BUBBLE_FAN).pop()[0];
  assert.equal(fan.animate, 'in');
  assert.equal(fan.items.length, 2);
  const shield = electron.windows.find((w) => w.loaded && w.loaded.endsWith('shield.html'));
  assert.equal(shield.visible, true);
  assert.equal(shield.level, 'floating');
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, from(win));
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_END, from(win));
  assert.deepEqual(calls.close, ['disc']);
  assert.equal(calls.click, 0); // the press that folded the stack is done
  assert.equal(shield.visible, false);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(win.getBounds().height, before.height);
});

// With a focused panel showing, the panel hears a click elsewhere itself (it blurs), so the
// shield steps aside and the click reaches the app it was meant for.
test('a focused panel takes the shield down; the shield is back once the panel is gone', () => {
  const { bubble } = makeBubble();
  bubble.expand([{ href: '/t/1/', name: 'A' }]);
  const shield = electron.windows.filter((w) => w.loaded && w.loaded.endsWith('shield.html')).pop();
  assert.equal(shield.visible, true);
  bubble.setPanelFocused(true);
  assert.equal(shield.visible, false);
  bubble.expand([{ href: '/t/1/', name: 'A' }], false); // a refresh while the panel shows
  assert.equal(shield.visible, false);
  bubble.setPanelFocused(false);
  assert.equal(shield.visible, true);
  bubble.collapse(true);
  assert.equal(shield.visible, false);
});

test("the banner's reported room grows the window above the disc near the bottom; nonsense is ignored", () => {
  const { win } = makeBubble();
  const before = win.getBounds();
  electron.ipcMain.emit(CHANNELS.BUBBLE_BANNER_EXTRA, from(win), 60);
  assert.equal(win.getBounds().height, before.height + 60);
  assert.equal(win.getBounds().y, before.y - 60);
  electron.ipcMain.emit(CHANNELS.BUBBLE_BANNER_EXTRA, from(win), 'junk');
  assert.equal(win.getBounds().height, before.height);
  electron.ipcMain.emit(CHANNELS.BUBBLE_BANNER_EXTRA, from(win), 99999);
  assert.equal(win.getBounds().height, before.height + 600);
});

test('a size change zooms the page and keeps the disc on its edge', () => {
  const { bubble, win, calls } = makeBubble();
  bubble.setSettings({ quickReply: true, badge: 'steady', bubbleSize: 'large' });
  assert.equal(win.webContents.zoom, 68 / 44);
  assert.deepEqual(calls.moved.pop(), { x: 1440 - 68 - 16, y: 800 - 12 });
  assert.equal(win.getBounds().width, 250 * (68 / 44) + 2 * PAD * (68 / 44));
});

// The disc is told which mark and count to show.
test('setPlatform reaches the page and the state handshake', async () => {
  const { bubble, win } = makeBubble({});
  const state = { id: 'messenger', label: 'Messenger', mark: 'icon.png', badge: 3 };
  bubble.setPlatform(state);
  assert.deepEqual(sentOn(win, CHANNELS.BUBBLE_PLATFORM).pop(), [state]);
  const handshake = await electron.ipcMain.handlers.get(CHANNELS.BUBBLE_STATE)(from(win));
  assert.deepEqual(handshake.platform, state);
});

// Instagram was removed in v3.0.0, and with it the control that switched between platforms.
test('there is no platform-switch channel', () => {
  assert.equal(CHANNELS.BUBBLE_SWITCH, undefined);
});

// A drag moves the window every frame, but the page's layout inside it (where the disc sits,
// which way things grow) only changes when the disc crosses to another edge or direction: the
// page is told only then.
test('a drag tells the page its layout only when that layout changes', async () => {
  const { win } = makeBubble();
  const sends = () => sentOn(win, CHANNELS.BUBBLE_LAYOUT).length;
  electron.screen.cursor = { x: 1400, y: 820 };
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, from(win));
  const before = sends();
  for (const x of [1300, 1250, 1200]) {
    electron.screen.cursor = { x, y: 820 };
    await new Promise((r) => setTimeout(r, 25));
  }
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_END, from(win));
  assert.ok(win.getBounds().x < 1300); // the window did follow
  assert.equal(sends(), before);
});

// ---- When the bubble goes missing -------------------------------------------------------------
// A report (Nov 2026): the bubble vanished now and then, and only quitting brought it back; the
// log said nothing about the bubble's window. It now says when the bubble stops showing, and
// what it found; and opening Bubble again puts it back.
const recorder = () => {
  const lines = [];
  const at = (level) => (msg, data) => lines.push({ level, msg, ...data });
  return {
    lines,
    log: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') },
  };
};

test('the check logs a bubble that stopped showing, with what it found, and puts it back', async () => {
  const { lines, log } = recorder();
  const { bubble, win } = makeBubble({ log });
  await bubble.check();
  assert.equal(lines.length, 0); // all well: nothing to say
  win.hide();
  await bubble.check();
  const gone = lines.filter((l) => l.msg === 'bubble not showing');
  assert.equal(gone.length, 1);
  assert.equal(gone[0].level, 'warn');
  assert.equal(gone[0].visible, false);
  assert.equal(win.visible, true); // recovered on the spot
  assert.equal(lines.filter((l) => l.msg === 'bubble recovered' && l.by === 'check').length, 1);
  await bubble.check();
  assert.equal(lines.filter((l) => l.msg === 'bubble not showing').length, 1);
});

test('a disc drawn outside its window counts as not showing', async () => {
  const { lines, log } = recorder();
  const { bubble, win } = makeBubble({ log });
  win.webContents.executeJavaScript = async () => ({
    innerWidth: 314,
    innerHeight: 108,
    disc: { left: 238, top: -400, width: 44, height: 44 },
  });
  await bubble.check();
  const [gone] = lines.filter((l) => l.msg === 'bubble not showing');
  assert.ok(gone);
  assert.deepEqual(gone.page.disc, { left: 238, top: -400, width: 44, height: 44 });
});

test('recover logs what it found, then shows the bubble on this desktop and re-lays it out', async () => {
  const { lines, log } = recorder();
  const { bubble, win } = makeBubble({ log, overFullscreen: false });
  win.hide();
  const sent = sentOn(win, CHANNELS.BUBBLE_LAYOUT).length;
  const calls = [];
  const set = win.setVisibleOnAllWorkspaces.bind(win);
  win.setVisibleOnAllWorkspaces = (on, o) => (calls.push(on), set(on, o));
  await bubble.recover('second-launch');
  assert.equal(win.visible, true);
  assert.deepEqual(calls, [true, false]); // joins this desktop, then keeps to it
  assert.equal(sentOn(win, CHANNELS.BUBBLE_LAYOUT).length, sent + 1); // told again
  const [line] = lines.filter((l) => l.msg === 'bubble recovered');
  assert.equal(line.by, 'second-launch');
  assert.equal(line.before.visible, false);
});

// A crashed page left nothing on screen, and nothing noticed: the window was still "visible".
test('a bubble page that dies is loaded again, folded', async () => {
  const { bubble, win } = makeBubble();
  const before = win.getBounds();
  bubble.expand([{ href: '/t/1/', name: 'A' }]);
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(win.webContents.reloads, 1);
  assert.equal(bubble.isExpanded(), false);
  assert.deepEqual(win.getBounds(), before);
});

test('a page that does not answer twice running is reloaded; once is let pass', async () => {
  const { lines, log } = recorder();
  const { bubble, win } = makeBubble({ log });
  win.webContents.executeJavaScript = () => Promise.reject(new Error('gone'));
  await bubble.check();
  assert.equal(win.webContents.reloads, undefined);
  await bubble.check();
  assert.equal(win.webContents.reloads, 1);
  assert.equal(lines.filter((l) => l.msg === 'bubble not showing').length, 1);
});

// The ✕ needs a longer rest than the saved position did, so quitting by it moved the bubble's
// home to the ✕.
test('a drag reports its places as passing, and only where the disc comes to rest as resting', async () => {
  const dismiss = { show() {}, hide() {}, setHot() {}, isOver: () => true };
  const { win, calls } = makeBubble({ dismiss });
  electron.screen.cursor = { x: 1400, y: 820 };
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, from(win));
  electron.screen.cursor = { x: 1100, y: 820 };
  await new Promise((r) => setTimeout(r, 450)); // armed
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_END, from(win));
  assert.equal(calls.dismiss, 1);
  assert.ok(calls.resting.length > 0);
  assert.ok(calls.resting.every((r) => r === false));
});

test('a drag let go exactly at its resting place is still reported as resting', async () => {
  const { win, calls } = makeBubble();
  electron.screen.cursor = { x: 1400, y: 820 };
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, from(win));
  electron.screen.cursor = { x: 1400, y: 700 }; // straight up: x is already the edge's
  await new Promise((r) => setTimeout(r, 40));
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_END, from(win));
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(calls.resting.at(-1), true);
  assert.equal(calls.moved.at(-1).y, 680);
});

// The menu takes the release that would have ended the drag.
test('the menu opening ends a drag', async () => {
  const { win, calls } = makeBubble();
  electron.screen.cursor = { x: 1400, y: 820 };
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, from(win));
  electron.ipcMain.emit(CHANNELS.BUBBLE_CONTEXT_MENU, from(win));
  electron.screen.cursor = { x: 900, y: 500 };
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(calls.moved, []);
});

test('the shield covers every display', () => {
  const [main] = electron.screen.displays;
  const second = { id: 2, bounds: { x: 1440, y: 0, width: 1920, height: 1080 } };
  electron.screen.displays = [main, second];
  try {
    const { bubble, calls } = makeBubble();
    const known = new Set(electron.windows);
    bubble.expand([{ href: '/t/1/', name: 'A' }]);
    const shields = electron.windows.filter((w) => !known.has(w));
    assert.deepEqual(
      shields.map((w) => w.getBounds()),
      [main.bounds, second.bounds],
    );
    electron.ipcMain.emit(CHANNELS.SHIELD_CLICK, from(shields[1]));
    assert.deepEqual(calls.close, ['shield']);
    assert.ok(shields.every((w) => !w.visible));
    electron.screen.displays = [main]; // the second is unplugged
    bubble.expand([{ href: '/t/1/', name: 'A' }]);
    assert.deepEqual(
      shields.map((w) => w.visible),
      [true, false],
    );
  } finally {
    electron.screen.displays = [main];
  }
});

// Opening Bubble again recovers it and then puts the stack up: a page still loading would miss it.
test('recover waits for a reloaded page before it answers', async () => {
  const { bubble, win } = makeBubble();
  win.webContents.executeJavaScript = () => Promise.reject(new Error('gone'));
  let loaded = false;
  win.webContents.reload = () =>
    setTimeout(() => {
      loaded = true;
      win.webContents.emit('did-finish-load');
    }, 30);
  await bubble.recover('second-launch');
  assert.equal(loaded, true);
});

// A hung page has to be killed before it can be reloaded, and that is not a crash to back off
// from: recovering waits for it.
test('a hung page is replaced at once, even soon after a crash', async () => {
  const { bubble, win } = makeBubble();
  const gone = () => win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  gone();
  gone();
  gone();
  await new Promise((r) => setTimeout(r, 20));
  const before = win.webContents.reloads || 0;
  win.webContents.executeJavaScript = () => new Promise(() => {}); // hangs
  await bubble.recover('second-launch');
  assert.equal(win.webContents.reloads, before + 1);
});

test('nothing is sent to a page that has crashed', () => {
  const { bubble, win } = makeBubble();
  win.webContents.crashed = true;
  const before = win.webContents.sent.length;
  bubble.setActive('/t/1/');
  assert.equal(win.webContents.sent.length, before);
});

// ---- Put away with the ✕ -----------------------------------------------------------------------
// The ✕ used to quit the app, and with it every message until someone thought to open it again.
const dropOnTarget = async (win) => {
  electron.screen.cursor = { x: 1400, y: 820 };
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_START, from(win));
  electron.screen.cursor = { x: 700, y: 820 };
  await new Promise((r) => setTimeout(r, 450));
  electron.ipcMain.emit(CHANNELS.BUBBLE_DRAG_END, from(win));
};
const target = { show() {}, hide() {}, setHot() {}, isOver: () => true };

test('the ✕ hides the bubble, which is not mistaken for one gone missing', async () => {
  const { lines, log } = recorder();
  const { bubble, win } = makeBubble({ dismiss: target, log });
  await dropOnTarget(win);
  assert.equal(win.visible, false);
  assert.equal(bubble.isAway(), true);
  await bubble.check();
  await bubble.check();
  assert.equal(win.visible, false);
  assert.equal(lines.filter((l) => l.msg === 'bubble not showing').length, 0);
});

test('it comes back where it was before the drag, once', async () => {
  const { bubble, win } = makeBubble({ dismiss: target });
  const home = win.getBounds();
  await dropOnTarget(win);
  assert.equal(bubble.comeBack(), true);
  assert.equal(win.visible, true);
  assert.equal(bubble.isAway(), false);
  assert.deepEqual(win.getBounds(), home);
  assert.equal(bubble.comeBack(), false); // it was not away
});

test('recovering the bubble brings it back from the ✕ too', async () => {
  const { bubble, win } = makeBubble({ dismiss: target });
  await dropOnTarget(win);
  await bubble.recover('second-launch');
  assert.equal(win.visible, true);
  assert.equal(bubble.isAway(), false);
});
