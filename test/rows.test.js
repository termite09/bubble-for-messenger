const test = require('node:test');
const assert = require('node:assert');
const { el, withDocument } = require('./helpers/fake-dom');
const { readRows } = require('../src/lib/rows');
const { spanText, listAtTop } = require('../src/lib/recent');

const span = (text) => el('span', { dir: 'auto' }, [text]);
// One chat in the list, its spans in Messenger's order: name, message, "·", time.
function readRow(...texts) {
  const link = el('a', { role: 'link', href: 'https://www.messenger.com/t/1/' });
  const body = el('body', {}, [el('div', { role: 'row' }, [link, ...texts.map(span)])]);
  return withDocument(body, () => readRows(5, spanText, listAtTop))[0];
}

// A short capitalised word used to be taken for the time stamp, which left the real one ("2m")
// as the message — and a ticking message was announced again every minute.
test('a three-letter message is the message, not the time', () => {
  for (const message of ['Hey', 'Yes', 'Lol', 'Now', 'Mon', '5m']) {
    const row = readRow('Kim', message, '·', '2m');
    assert.equal(row.preview, message);
    assert.equal(row.time, '2m');
  }
});

test('every kind of time stamp is read, and a row without one has none', () => {
  for (const time of ['2m', '3 h', 'Mon', 'Sep', 'Yesterday', 'Now']) {
    const row = readRow('Kim', 'see you', '·', time);
    assert.equal(row.preview, 'see you');
    assert.equal(row.time, time);
  }
  assert.equal(readRow('Kim', 'Hey').preview, 'Hey');
  assert.equal(readRow('Kim', 'Hey').time, '');
  assert.equal(readRow('Kim', '2m').preview, ''); // a stamp alone is no message
});

// A group without a photo of its own shows two members' faces. Only the first was read, so the
// group's head was one person's — the same as the head of the chat with them.
test('a group row gives both faces; small pictures in a row are not faces', () => {
  const pic = (src, size) => el('img', { src }, [], { rect: { width: size, height: size } });
  const read = (...pics) => {
    const link = el('a', { role: 'link', href: 'https://www.messenger.com/t/1/' });
    const row = el('div', { role: 'row' }, [link, ...pics, span('Trip'), span('hi')]);
    return withDocument(el('body', {}, [row]), () => readRows(5, spanText, listAtTop))[0];
  };
  const group = read(pic('ann', 37), pic('bob', 37), pic('emoji', 16));
  assert.equal(group.avatarUrl, 'ann');
  assert.equal(group.avatarUrl2, 'bob');
  assert.equal(read(pic('ann', 56), pic('emoji', 16)).avatarUrl2, null);
  assert.equal(read(pic('ann', 56)).avatarUrl2, null);
});

// Messenger marks a chat you muted with a small bell, labelled "Muted".
test('a muted chat is read as muted, by its mark and not by its words', () => {
  const read = (...marks) => {
    const link = el('a', { role: 'link', href: 'https://www.messenger.com/t/1/' });
    const row = el('div', { role: 'row' }, [link, span('Trip'), span('Muted'), ...marks]);
    return withDocument(el('body', {}, [row]), () => readRows(5, spanText, listAtTop))[0];
  };
  assert.equal(read(el('svg', { 'aria-label': 'Muted' })).muted, true);
  assert.equal(read(el('svg', {}, [el('title', {}, ['Muted'])])).muted, true);
  assert.equal(read(el('svg', { 'aria-label': 'Seen by Kim' })).muted, false);
  assert.equal(read().muted, false);
});
