const { screen } = require('electron');
const { CHANNELS } = require('../lib/ipc');
const { createFloatingWindow, ipcFor } = require('./floating-window');
const { joinAllSpaces } = require('./workspaces');

// While the stack is open, an invisible shield covers every display beneath it (and the panel):
// a press anywhere that is not a banner puts the stack away, the way a popover closes. It is
// non-focusable so the click never activates anything, and it sits below the bubble's level.
// One window per display — a window does not reach across them — each made on first use: most
// launches never open the stack before a while.
function createShield({ onPress, overFullscreen = true }) {
  const wins = [];
  let over = overFullscreen;

  function ensure(i) {
    if (wins[i]) return wins[i];
    const win = createFloatingWindow({
      level: 'floating',
      focusable: false,
      overFullscreen: over,
      page: 'shield.html',
      preload: 'shield-preload.js',
      paintWhenInitiallyHidden: false,
      webPreferences: { webgl: false },
    });
    ipcFor(win).on(CHANNELS.SHIELD_CLICK, () => onPress());
    wins[i] = win;
    return win;
  }

  const isVisible = () => wins.some((w) => w.isVisible());
  return {
    show() {
      const displays = screen.getAllDisplays();
      displays.forEach(({ bounds }, i) => {
        const w = ensure(i);
        w.setBounds(bounds);
        if (!w.isVisible()) w.showInactive();
      });
      for (const w of wins.slice(displays.length)) w.hide(); // a display unplugged since
    },
    hide: () => {
      for (const w of wins) w.hide();
    },
    isVisible,
    setOverFullscreen(on) {
      over = on;
      for (const w of wins) joinAllSpaces(w, on);
    },
  };
}

module.exports = { createShield };
