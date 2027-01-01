// The user's choices, as saved in settings.json (which they may edit by hand) and as they
// arrive from the settings page. One normalizer turns anything into the full shape.
const { isThreadHref, MAX_PINS } = require('./recent');
const { isMetaHost } = require('./links');
const THEMES = ['system', 'light', 'dark'];
const BADGES = ['off', 'steady', 'pulse']; // the unread count on the disc
const BUBBLE_SIZES = Object.freeze({ small: 44, medium: 56, large: 68 }); // the disc, in px
const REOPEN_SECONDS = [0, 15, 30, 60, 300]; // how long a chat closed by clicking away stays one click away
const PANEL_HEIGHTS = ['standard', 'tall']; // tall: the screen's height, for long chats

const DEFAULTS = Object.freeze({
  overFullscreen: true, // the bubble floats over full-screen apps
  startAtLogin: false,
  bubbleSize: 'small',
  banner: true, // the disc unrolls when a message lands
  bannerPreview: true, // ...showing the message text, not just the name
  quickReply: true, // the ↩ on the banner
  notifications: true, // Messenger's own macOS notifications
  badge: 'steady', // unread count on the disc: off, steady, or pulsing
  theme: 'system', // appearance: the panel's site and the app's own cards
  glass: true, // the cards let the wallpaper through; the settings card is frosted
  spellcheck: true,
  // Off by default. Cancelling Facebook's logging beacons is the ToS clause most directly
  // about interfering with the intended operation of the Products, and a session that messages
  // actively while emitting no client logs at all is anomalous in a way even an ad-blocked
  // browser is not. The switch stays; enrolling every user by default does not.
  // See docs/COMPLIANCE-PLAN.md §6.
  blockTelemetry: false,
  reopenLast: 30, // seconds; 0 is off
  checkUpdates: true, // ask GitHub once a day whether there is a newer release
  panelHeight: 'standard', // the conversation panel: 560px, or the screen's height
  closeOnBlur: false, // off: the panel stays when you click elsewhere, until Esc, ✕ or the disc
});

// Keys whose value is one of a list rather than a boolean.
const CHOICES = {
  theme: THEMES,
  badge: BADGES,
  bubbleSize: Object.keys(BUBBLE_SIZES),
  reopenLast: REOPEN_SECONDS,
  panelHeight: PANEL_HEIGHTS,
};

const GRANTED_PERMISSIONS = new Set([
  'media',
  'clipboard-read',
  'clipboard-sanitized-write',
  'fullscreen',
]);
const MEDIA_TYPES = new Set(['audio', 'video']); // a call's camera and microphone; never the screen
function isPermissionGranted(permission, settings, details = {}) {
  if (permission === 'media' && Array.isArray(details.mediaTypes))
    return details.mediaTypes.every((t) => MEDIA_TYPES.has(t));
  return (
    GRANTED_PERMISSIONS.has(permission) ||
    (permission === 'notifications' && settings.notifications)
  );
}

// Only Messenger and the facebook.com pages the panel may visit are granted anything, and only
// over https.
function isMetaOrigin(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && isMetaHost(u.hostname);
  } catch (e) {
    return false;
  }
}

const isSettingKey = (key) =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(DEFAULTS, key);

// What the bubble page draws from: the reply control, how the count shows, the disc size and
// the Glass material. One list, for what is sent and for when a change is worth sending.
const BUBBLE_PAGE_KEYS = Object.freeze(['quickReply', 'badge', 'bubbleSize', 'glass']);
const bubblePageSettings = (s) => Object.fromEntries(BUBBLE_PAGE_KEYS.map((k) => [k, s[k]]));

function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of Object.keys(DEFAULTS)) {
    if (key in CHOICES) out[key] = CHOICES[key].includes(src[key]) ? src[key] : DEFAULTS[key];
    else out[key] = key in src ? Boolean(src[key]) : DEFAULTS[key];
  }
  // The unread count was a switch before 2.2; a saved boolean keeps meaning what it meant.
  if (typeof src.badge === 'boolean') out.badge = src.badge ? 'steady' : 'off';
  // The disc position is saved in the same file; it is not a setting the page shows. It is
  // hand-editable, so anything that is not two finite numbers reads as "no saved position".
  out.bubble = normalizePosition(src.bubble);
  out.pins = normalizePins(src.pins);
  // Banners paused until then (lib/pause), from the bubble's menu; kept so a restart keeps it.
  out.pausedUntil = src.pausedUntil > 0 && Number.isFinite(src.pausedUntil) ? src.pausedUntil : 0;
  return out;
}

function normalizePosition(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  return Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x), y: Math.round(y) } : null;
}

// Pinned chats, likewise not a page setting: thread hrefs only, no duplicates, MAX_PINS in all.
function normalizePins(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object' || !isThreadHref(p.href) || seen.has(p.href)) continue;
    if (out.length >= MAX_PINS) continue;
    seen.add(p.href);
    out.push({
      href: p.href,
      name: typeof p.name === 'string' ? p.name : '',
      avatarUrl: typeof p.avatarUrl === 'string' ? p.avatarUrl : null,
      ...(typeof p.avatarUrl2 === 'string' ? { avatarUrl2: p.avatarUrl2 } : {}),
    });
  }
  return out;
}

module.exports = {
  DEFAULTS,
  THEMES,
  BADGES,
  BUBBLE_SIZES,
  REOPEN_SECONDS,
  normalizeSettings,
  isSettingKey,
  isPermissionGranted,
  isMetaOrigin,
  BUBBLE_PAGE_KEYS,
  bubblePageSettings,
};
