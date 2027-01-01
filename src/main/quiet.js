// What a landing message does to a bubble that may have been put away with the ✕, and banners
// that may be paused. Away, the next message brings the bubble back. Paused, nothing shows:
// the count goes on, and a bubble that is away stays so — until the pause ends, when it comes
// back if something was missed (with no banner: that moment has passed).
const { isPaused } = require('../lib/pause');

function createQuiet({
  now = Date.now,
  pausedUntil,
  setPausedUntil,
  bannersOn,
  isAway,
  comeBack,
  showBanner,
  onChange = () => {},
}) {
  let missed = false;
  const paused = () => isPaused(pausedUntil(), now());

  function resume() {
    setPausedUntil(0);
    onChange();
    if (missed && isAway()) comeBack();
    missed = false;
  }
  return {
    isPaused: paused,
    pause(until) {
      setPausedUntil(until);
      onChange();
    },
    resume,
    // Every so often: a pause that has run out is over, and said to be.
    tick() {
      if (pausedUntil() && !paused()) resume();
    },
    landed(item) {
      if (paused()) {
        missed = true;
        return;
      }
      if (isAway()) comeBack();
      if (bannersOn()) showBanner(item);
    },
  };
}

module.exports = { createQuiet };
