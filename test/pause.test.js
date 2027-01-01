const test = require('node:test');
const assert = require('node:assert');
const { isPaused, inAnHour, untilMorning } = require('../src/lib/pause');
const { normalizeSettings } = require('../src/lib/settings');

const at = (h, m = 0) => new Date(2027, 0, 1, h, m).getTime();

test('a pause lasts until its time, and not a moment without one', () => {
  assert.equal(isPaused(at(10), at(9, 59)), true);
  assert.equal(isPaused(at(10), at(10)), false);
  assert.equal(isPaused(0, at(10)), false);
});

test('an hour is an hour; until morning is the next eight o’clock', () => {
  assert.equal(inAnHour(at(9)), at(10));
  assert.equal(untilMorning(at(15)), new Date(2027, 0, 2, 8).getTime());
  assert.equal(untilMorning(at(8)), new Date(2027, 0, 2, 8).getTime());
  assert.equal(untilMorning(at(1)), at(8)); // past midnight, the morning is today's
});

// Kept in the settings file, so quitting does not end it; not a switch the page can set.
test('a pause is saved, and nonsense in its place is none', () => {
  assert.equal(normalizeSettings({ pausedUntil: 1234 }).pausedUntil, 1234);
  for (const bad of ['soon', null, NaN, -5, undefined])
    assert.equal(normalizeSettings({ pausedUntil: bad }).pausedUntil, 0);
  assert.equal(require('../src/lib/settings').isSettingKey('pausedUntil'), false);
});
