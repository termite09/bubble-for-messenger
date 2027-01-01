// A stand-in for the `electron` module, enough to instantiate the window modules and drive
// their IPC and events. Install with `install()` before requiring any src/main module.
const Module = require('node:module');
const { EventEmitter } = require('node:events');

function makeStub() {
  const windows = [];
  const raised = [];
  const ipcMain = new EventEmitter();
  ipcMain.handlers = new Map();
  ipcMain.handle = (channel, fn) => ipcMain.handlers.set(channel, fn);
  ipcMain.removeHandler = (channel) => ipcMain.handlers.delete(channel);

  class WebContents extends EventEmitter {
    constructor() {
      super();
      this.sent = [];
      this.zoom = 1;
      this.url = '';
      this.userAgent = null;
      this.destroyed = false;
      // One session for every window, as in the app; webRequest keeps one listener per event.
      this.session = sharedSession;
    }
    send(channel, ...args) {
      this.sent.push([channel, ...args]);
    }
    setZoomFactor(z) {
      this.zoom = z;
    }
    setAudioMuted(m) {
      this.muted = m;
    }
    getZoomFactor() {
      return this.zoom;
    }
    getURL() {
      return this.url;
    }
    setUserAgent(ua) {
      this.userAgent = ua;
    }
    executeJavaScript() {
      return Promise.resolve(null);
    }
    capturePage() {
      return Promise.resolve({ isEmpty: () => false, toJPEG: () => Buffer.from('picture') });
    }
    isLoading() {
      return false;
    }
    isCrashed() {
      return Boolean(this.crashed);
    }
    forcefullyCrashRenderer() {
      this.emit('render-process-gone', {}, { reason: 'killed' });
    }
    setWindowOpenHandler(fn) {
      this.windowOpenHandler = fn;
    }
    stop() {}
    isDestroyed() {
      return this.destroyed;
    }
    reload() {
      this.reloads = (this.reloads || 0) + 1;
      this.emit('did-finish-load');
    }
  }

  const sharedSession = {
    fetch: async () => ({ ok: false, headers: { get: () => null } }),
    webRequest: {
      completed: null,
      errored: null,
      onCompleted(filter, fn) {
        this.completed = fn ? { filter, fn } : null;
      },
      onErrorOccurred(filter, fn) {
        this.errored = fn ? { filter, fn } : null;
      },
      onBeforeRequest() {},
    },
    setSpellCheckerEnabled() {},
  };

  class BrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.bounds = {
        x: opts.x || 0,
        y: opts.y || 0,
        width: opts.width || 0,
        height: opts.height || 0,
      };
      this.visible = false;
      this.destroyed = false;
      this.level = null;
      this.workspaces = null;
      this.ignore = null;
      this.focusable = opts.focusable !== false;
      this.webContents = new WebContents();
      this.loaded = null;
      windows.push(this);
    }
    setAlwaysOnTop(_on, level) {
      this.level = level;
    }
    setVisibleOnAllWorkspaces(visible, o) {
      this.workspaces = { visible, ...o };
    }
    loadFile(f) {
      this.loaded = f;
    }
    loadURL(u) {
      this.loaded = u;
      this.webContents.url = u;
      return Promise.resolve();
    }
    setBounds(b) {
      this.bounds = { ...this.bounds, ...b };
    }
    getBounds() {
      return { ...this.bounds };
    }
    setPosition(x, y) {
      this.bounds.x = x;
      this.bounds.y = y;
    }
    setSize(w, h) {
      this.bounds.width = w;
      this.bounds.height = h;
    }
    getSize() {
      return [this.bounds.width, this.bounds.height];
    }
    show() {
      this.visible = true;
      this.emit('show');
    }
    showInactive() {
      this.visible = true;
      this.emit('show');
    }
    moveTop() {
      this.raised = (this.raised || 0) + 1;
      raised.push(this);
    }
    hide() {
      this.visible = false;
    }
    focus() {
      if (this.visible && this.focusable) this.emit('focus');
    }
    isVisible() {
      return this.visible;
    }
    isDestroyed() {
      return this.destroyed;
    }
    isFocused() {
      return Boolean(this.focused);
    }
    setIgnoreMouseEvents(on, o) {
      this.ignore = { on, ...o };
    }
    setFocusable(on) {
      this.focusable = on;
    }
    setOpacity(o) {
      this.opacities = [...(this.opacities || []), o];
    }
    setBackgroundColor(c) {
      if (this.destroyed) throw new TypeError('Object has been destroyed');
      this.background = c;
    }
    setVibrancy(v) {
      this.vibrancy = v;
    }
    close() {
      this.emit('close', { preventDefault() {} });
    }
    destroy() {
      this.destroyed = true;
      this.emit('closed');
    }
  }

  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 0, width: 1440, height: 875 },
  };
  const screen = Object.assign(new EventEmitter(), {
    cursor: { x: 0, y: 0 },
    displays: [display],
    getAllDisplays: () => screen.displays,
    getPrimaryDisplay: () => display,
    getDisplayMatching: () => display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => ({ ...screen.cursor }),
  });

  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    getPath: () => '/tmp',
    quit() {},
    requestSingleInstanceLock: () => true,
  });
  const nativeTheme = Object.assign(new EventEmitter(), {
    themeSource: 'system',
    shouldUseDarkColors: true,
    prefersReducedTransparency: false,
  });
  const powerMonitor = new EventEmitter();
  const systemPreferences = {
    reduceMotion: false,
    getAnimationSettings() {
      return { prefersReducedMotion: this.reduceMotion };
    },
  };
  const session = {
    defaultSession: {
      cookies: new EventEmitter(),
      webRequest: { onBeforeRequest() {} },
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
    },
  };
  const Menu = {
    buildFromTemplate: (t) => ({ items: t, popup() {} }),
    setApplicationMenu() {},
    getApplicationMenu: () => null,
  };
  const shell = { openExternal: async () => {}, showItemInFolder() {} };
  const net = { isOnline: () => true, fetch: async () => ({ ok: false }) };

  return {
    app,
    BrowserWindow,
    ipcMain,
    screen,
    nativeTheme,
    powerMonitor,
    systemPreferences,
    session,
    Menu,
    shell,
    net,
    windows,
    raised,
  };
}

let installed = null;
function install() {
  if (installed) return installed;
  installed = makeStub();
  const load = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'electron') return installed;
    return load.call(this, request, ...rest);
  };
  return installed;
}

// A sender for ipcMain.emit: the page of `win`.
const from = (win) => ({ sender: win.webContents });

module.exports = { install, from };
