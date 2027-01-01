// Which picture an address is of. Messenger's CDN signs its addresses anew on every page load,
// in the query; there the path names the picture. Anywhere else the query may be what says whose
// picture it is, and counts.
function pictureKey(url) {
  try {
    const u = new URL(url);
    return /^scontent[.-].*\.fbcdn\.net$/.test(u.hostname) ? u.hostname + u.pathname : u.href;
  } catch (e) {
    return url || '';
  }
}

module.exports = { pictureKey };
