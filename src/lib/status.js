// What the disc can say about the app's state: whether Messenger is reachable, and whether
// there is a signed-in session behind it.
const { isMetaHost } = require('./links');

// From the liveness state and the network: 'offline' (no network), 'reconnecting' (Messenger's
// chat socket dropped and has not come back), 'online'.
function connectionState({ online, socketErrorAt }) {
  if (!online) return 'offline';
  if (socketErrorAt !== null && socketErrorAt !== undefined) return 'reconnecting';
  return 'online';
}

// A signed-out session lands on a login or checkpoint page on Meta's own hosts: Messenger's
// /login and /checkpoint.
const SIGNED_OUT_PATH = /^\/(login|checkpoint)(\/|\.php|$)/;
function signedOut(url) {
  try {
    const u = new URL(url);
    return isMetaHost(u.hostname) && SIGNED_OUT_PATH.test(u.pathname);
  } catch (e) {
    return false;
  }
}

// The pages of a login in progress: those, and the steps between (a code, a captcha, a lost
// password). Whatever brings the panel up must leave them alone.
const SIGNING_IN_PATH =
  /^\/(login|checkpoint|two_step_verification|two_factor|auth_platform|recover)(\/|\.php|$)/;
function signingIn(url) {
  try {
    const u = new URL(url);
    return isMetaHost(u.hostname) && SIGNING_IN_PATH.test(u.pathname);
  } catch (e) {
    return false;
  }
}

module.exports = { connectionState, signedOut, signingIn };
