const test = require('node:test');
const assert = require('node:assert');
const { isComposing, startsDrag } = require('../src/renderer/keys');

// An input method (Japanese, Chinese, Korean…) uses Enter and Esc for its own candidates.
test('a key that belongs to an input method is told from one typed', () => {
  assert.equal(isComposing({ key: 'Enter', isComposing: true }), true);
  assert.equal(isComposing({ key: 'Enter', isComposing: false, keyCode: 229 }), true);
  assert.equal(isComposing({ key: 'Enter', isComposing: false, keyCode: 13 }), false);
});

// Ctrl-click is a right-click on a Mac, delivered as a press of the left button.
test('a press starts a drag, except a right-click by either name', () => {
  assert.equal(startsDrag({ button: 0, ctrlKey: false }, 'MacIntel'), true);
  assert.equal(startsDrag({ button: 2, ctrlKey: false }, 'MacIntel'), false);
  assert.equal(startsDrag({ button: 0, ctrlKey: true }, 'MacIntel'), false);
  assert.equal(startsDrag({ button: 0, ctrlKey: true }, 'Win32'), true);
});
