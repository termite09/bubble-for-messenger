// Banners paused for a while: until when, and whether that is still to come. 0 is not paused.
const isPaused = (until, now) => until > now;
const inAnHour = (now) => now + 60 * 60 * 1000;

// The next eight o'clock in the morning — today's, for someone still up past midnight.
function untilMorning(now) {
  const t = new Date(now);
  t.setHours(8, 0, 0, 0);
  if (t.getTime() <= now) t.setDate(t.getDate() + 1);
  return t.getTime();
}

module.exports = { isPaused, inAnHour, untilMorning };
