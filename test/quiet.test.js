const test = require('node:test');
const assert = require('node:assert');
const { createQuiet } = require('../src/main/quiet');

// The rules for what a landing message does, over a bubble that may be away and a pause that
// may be on.
function make({ until = 0, away = false, banner = true } = {}) {
  const did = [];
  const state = { now: 1000, until, away, banner };
  const quiet = createQuiet({
    now: () => state.now,
    pausedUntil: () => state.until,
    setPausedUntil: (t) => (state.until = t),
    bannersOn: () => state.banner,
    isAway: () => state.away,
    comeBack: () => {
      state.away = false;
      did.push('back');
    },
    showBanner: (item) => did.push('banner:' + item.name),
    onChange: () => did.push('change'),
  });
  return { quiet, did, state };
}
const kim = { name: 'Kim' };

test('a message brings a hidden bubble back, with its banner', () => {
  const { quiet, did } = make({ away: true });
  quiet.landed(kim);
  assert.deepEqual(did, ['back', 'banner:Kim']);
});

test('with banners off it comes back all the same', () => {
  const { quiet, did } = make({ away: true, banner: false });
  quiet.landed(kim);
  assert.deepEqual(did, ['back']);
});

test('paused, nothing shows and a hidden bubble stays hidden', () => {
  const { quiet, did } = make({ until: 5000, away: true });
  quiet.landed(kim);
  assert.deepEqual(did, []);
  assert.equal(quiet.isPaused(), true);
});

test('when the pause runs out, a bubble that was waited for comes back, without a banner', () => {
  const { quiet, did, state } = make({ until: 5000, away: true });
  quiet.landed(kim);
  quiet.tick();
  assert.deepEqual(did, []);
  state.now = 5000;
  quiet.tick();
  assert.deepEqual(did, ['change', 'back']);
  quiet.tick(); // said once
  assert.deepEqual(did, ['change', 'back']);
  assert.equal(state.until, 0);
});

test('a pause ended by hand does the same; one with nothing missed leaves a hidden bubble be', () => {
  const missed = make({ until: 5000, away: true });
  missed.quiet.landed(kim);
  missed.quiet.resume();
  assert.deepEqual(missed.did, ['change', 'back']);
  const none = make({ until: 5000, away: true });
  none.quiet.resume();
  assert.deepEqual(none.did, ['change']);
  none.quiet.pause(9000);
  assert.equal(none.state.until, 9000);
  assert.deepEqual(none.did, ['change', 'change']);
});
