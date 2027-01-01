// What a key or a press means, where the obvious reading is wrong. A plain script for the bubble
// page (bubble.html loads it before bubble-renderer.js); the tests require it.

// A key an input method (Japanese, Chinese, Korean…) is using for its own candidates: Enter picks
// one, Esc closes the list. 229 is how Chromium marks the keydown that ends a composition.
const isComposing = (e) => Boolean(e.isComposing) || e.keyCode === 229;

// The left button starts a drag — except with Ctrl on a Mac, where that is a right-click: the
// menu it opens takes the release, and the drag would never end.
const startsDrag = (e, platform) => e.button === 0 && !(e.ctrlKey && /^Mac/.test(platform));

if (typeof module !== 'undefined') module.exports = { isComposing, startsDrag };
