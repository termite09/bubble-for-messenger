const test = require('node:test');
const assert = require('node:assert');
require('./helpers/electron-stub').install();
const { createAccount } = require('../src/main/account');
const { MESSENGER } = require('../src/lib/sites');

const row = (href, name, extra = {}) => ({
  href,
  name,
  avatarUrl: 'https://cdn/' + name + '.jpg',
  unread: false,
  preview: 'hi',
  time: '1m',
  ...extra,
});
const tick = () => new Promise((r) => setImmediate(r));

// An account over a stub panel: what the panel was asked, and hooks to play the page's events.
function make({ site = MESSENGER, pins = [], landed = undefined, showing = null } = {}) {
  const asked = [];
  const events = { landed: [], changed: 0, display: [], unread: [], status: [], pin: [] };
  let settings = { pins, banner: true, bannerPreview: true, reopenLast: 30 };
  let panelOpts;
  const panel = {
    site,
    win: {},
    openThread: async (href, _bounds) => {
      asked.push(['open', href]);
      return landed;
    },
    sendReply: async (href, text) => {
      asked.push(['reply', href, text]);
      return true;
    },
    openInbox: async () => asked.push(['inbox']),
    newMessage: async () => asked.push(['new-message']),
    hide: () => asked.push(['hide']),
    destroy: () => asked.push(['destroy']),
    isLoading: () => false,
    session: () => ({}),
    readRecentChats: async (limit) => (asked.push(['read', limit]), []),
    readShowing: async () => showing,
    setPinState: (state) => asked.push(['pin-state', state]),
    showAt: () => asked.push(['show']),
    visible: false,
    showing: false, // on screen to the user, not merely staged
  };
  panel.isVisible = () => panel.visible;
  panel.isShowing = () => panel.showing;
  const account = createAccount({
    site,
    createPanel: (opts) => {
      panelOpts = opts;
      return panel;
    },
    fetchAvatar: async (_ses, url) => (url ? 'data:' + url : null),
    settings: () => settings,
    patchPins: (next) => {
      settings = { ...settings, pins: next };
    },
    onLanded: (item) => events.landed.push(item),
    onChanged: ({ displayChanged }) => {
      events.changed++;
      events.display.push(displayChanged);
    },
    onUnread: (n) => events.unread.push(n),
    onStatus: (s) => events.status.push(s),
    onPin: (href) => events.pin.push(href),
  });
  return { account, panel, asked, events, page: () => panelOpts, settings: () => settings };
}

test('rows pushed by the page become the recent list, with avatars and the platform stamped', async () => {
  const { account, events, page } = make();
  page().onRows([row('/t/1/', 'A'), row('/t/2/', 'B')]);
  await tick();
  await tick();
  assert.equal(events.changed, 1);
  const recent = account.chats().recent;
  assert.equal(recent.length, 2);
  assert.equal(recent[0].avatar, 'data:https://cdn/A.jpg');
  const items = await account.stackItems();
  assert.ok(items.every((it) => it.platform === 'messenger'));
});

test('a message landing is announced', async () => {
  const { events, page } = make();
  page().onRows([row('/t/1/', 'A'), row('/t/2/', 'B')]);
  await tick();
  await tick();
  page().onRows([row('/t/1/', 'A', { unread: true, preview: 'yo' }), row('/t/2/', 'B')]);
  await tick();
  await tick();
  assert.equal(events.landed.length, 1);
  assert.equal(events.landed[0].href, '/t/1/');
  assert.equal(events.landed[0].platform, 'messenger');
  assert.equal(events.landed[0].avatar, 'data:https://cdn/A.jpg');
});

test('the unread count from the title is passed on; a title flash keeps the last one', () => {
  const { account, events, page } = make();
  page().onUnread(3);
  page().onUnread(null);
  assert.deepEqual(events.unread, [3]);
  assert.equal(account.unread(), 3);
  page().onStatus({ connection: 'offline', signedOut: false });
  assert.equal(account.status().connection, 'offline');
});

test('opening a chat makes it active and asks the panel for it', async () => {
  const { account, asked } = make();
  const acts = () => asked.filter((a) => a[0] !== 'pin-state');
  await account.open('/t/1/', { x: 0, y: 0, width: 44, height: 44 });
  assert.deepEqual(acts()[0], ['open', '/t/1/']);
  assert.equal(account.chats().activeHref, '/t/1/');
  await account.reply('/t/1/', 'hi');
  assert.deepEqual(acts()[1], ['reply', '/t/1/', 'hi']);
});

test('the stack shows the pinned chats', async () => {
  const pins = [{ href: '/t/1/', name: 'M', avatarUrl: null }];
  const { account } = make({ pins });
  const items = await account.stackItems();
  assert.deepEqual(
    items.map((i) => i.href),
    ['/t/1/'],
  );
});

test('reads never overlap: a push during a read is served by one more read after it', async () => {
  const { account, page } = make();
  let resolveFirst;
  account.panel.readRecentChats = () => new Promise((r) => (resolveFirst = r));
  const first = account.refresh(); // a poll, waiting on the page
  await tick();
  page().onRows([row('/t/1/', 'A')]); // a push lands meanwhile
  await tick();
  resolveFirst([]);
  await first;
  await tick();
  await tick();
  assert.equal(account.chats().recent.length, 1);
  assert.deepEqual(account.stats(), { pushes: 1, polls: 1 });
});

// Instagram was removed in v3.0.0, and with it the park-on-hide it needed. Messenger's list
// updates behind an open thread, so a put-away panel is left alone.
test('the panel is never parked', async () => {
  const { account, asked, page } = make();
  account.hide();
  page().onBlurred();
  await account.reply('/t/1/', 'hi');
  assert.ok(!asked.some((a) => a[0] === 'park'));
  assert.equal(typeof account.panel.park, 'undefined');
});

// What landed last is remembered (with when), for the disc click that opens the newest.
test('the last landed chat is remembered with its time', async () => {
  const { account, page } = make();
  assert.equal(account.landed(), null);
  page().onRows([row('/t/1/', 'A'), row('/t/2/', 'B')]);
  await tick();
  await tick();
  page().onRows([row('/t/2/', 'B', { unread: true, preview: 'yo' }), row('/t/1/', 'A')]);
  await tick();
  await tick();
  assert.equal(account.landed().href, '/t/2/');
  assert.ok(Date.now() - account.landed().at < 5000);
});

// The chat the panel is showing — one the user reached by searching the inbox, say — becomes
// the active chat and can be pinned from the panel's own pin button, whose state follows it.
test('a chat the user navigated to in the panel becomes active and pinnable from the panel', async () => {
  const showing = { href: '/t/77/', name: 'Found', avatarUrl: 'https://cdn/f.jpg' };
  const { account, events, page, asked, settings } = make({ showing });
  page().onRows([row('/t/1/', 'A')]);
  await tick();
  await tick();
  account.panel.showing = true;
  await page().onNavigated('https://www.messenger.com/t/77/');
  assert.equal(account.chats().activeHref, '/t/77/');
  assert.equal(events.changed, 2); // the rows, then the showing chat
  // No extra head: the stack is pinned and recent chats only.
  const items = await account.stackItems();
  assert.deepEqual(
    items.map((i) => i.href),
    ['/t/1/'],
  );
  assert.deepEqual(account.rowFor('/t/77/'), showing);
  assert.equal(account.rowFor('/t/999/'), null);
  assert.deepEqual(asked[asked.length - 1], ['pin-state', { pins: [] }]);
  // The pin on an inbox row: that row, as the page read it — even one not in the recent list.
  const rowInfo = { href: '/t/5/', name: 'Old', avatarUrl: 'https://cdn/o.jpg' };
  page().onPin(rowInfo);
  assert.equal(settings().pins.length, 0); // the account only reports; main pins
  assert.deepEqual(events.pin, [rowInfo]);
  page().onPin({ href: '/evil/', name: 'x' }); // not a handle: dropped
  page().onPin(null); // nothing under the pointer: dropped
  assert.equal(events.pin.length, 1);
  settings().pins.push({ href: '/t/77/', name: 'Found', avatarUrl: null });
  account.syncPin();
  assert.deepEqual(asked[asked.length - 1], ['pin-state', { pins: ['/t/77/'] }]);
});

test('the inbox is told which rows are pinned', async () => {
  const { account, asked, page } = make({ showing: null });
  account.panel.showing = true;
  await page().onNavigated('https://www.messenger.com/');
  assert.deepEqual(asked[asked.length - 1], ['pin-state', { pins: [] }]);
});

test('a navigation while the panel is hidden is not a chat the user is looking at', async () => {
  const { account, events, page } = make({ showing: { href: '/t/9/', name: 'X' } });
  await page().onNavigated('https://www.messenger.com/t/9/');
  assert.equal(account.chats().activeHref, null);
  assert.equal(events.changed, 0);
});

// Cmd+N reaches the page through the account and the panel; a broken delegation here would
// only show up at runtime, since nothing else calls it.
test('newMessage is passed through to the panel', async () => {
  const { account, asked } = make();
  await account.newMessage();
  assert.deepEqual(
    asked.filter((a) => a[0] !== 'pin-state'),
    [['new-message']],
  );
});

// Clicking the head of the chat already in front used to run the whole open again — Back,
// the row press, the blink — and dropped the reader's place in the thread.
test('opening the chat the panel is already showing just brings the panel forward', async () => {
  const { account, asked, panel } = make();
  const at = { x: 0, y: 0, width: 44, height: 44 };
  await account.open('/t/1/', at);
  panel.showing = true;
  await account.open('/t/1/', at);
  assert.deepEqual(
    asked.filter((a) => a[0] === 'open'),
    [['open', '/t/1/']],
  );
  assert.deepEqual(asked[asked.length - 1], ['show']);
  await account.open('/t/2/', at); // another chat still opens
  assert.deepEqual(asked[asked.length - 1], ['open', '/t/2/']);
});

// The stack shows five recent chats that are not pinned; pinned chats near the top of the list
// used to take those places, so three pins among the five most recent left two recent heads.
test('pinned chats near the top of the list do not crowd the recent ones out of the stack', async () => {
  const pins = [
    { href: '/t/1/', name: 'A', avatarUrl: null },
    { href: '/t/2/', name: 'B', avatarUrl: null },
  ];
  const { account, asked, page } = make({ pins });
  assert.deepEqual(asked[0], ['pin-state', { pins: ['/t/1/', '/t/2/'] }]); // told at once
  await account.refresh(); // the safety poll reads five rows plus one per pin
  assert.deepEqual(
    asked.find((a) => a[0] === 'read'),
    ['read', 7],
  );
  page().onRows([1, 2, 3, 4, 5, 6, 7].map((i) => row(`/t/${i}/`, 'N' + i)));
  await tick();
  await tick();
  const items = await account.stackItems();
  assert.deepEqual(
    items.map((i) => [i.href, i.pinned]),
    [
      ['/t/1/', true],
      ['/t/2/', true],
      ['/t/3/', false],
      ['/t/4/', false],
      ['/t/5/', false],
      ['/t/6/', false],
      ['/t/7/', false],
    ],
  );
});

// Back is shown in the panel again: going to the list there takes the ring off the chat's head.
test('going back to the list in the panel leaves no chat active', async () => {
  const { account, events, page } = make({ showing: null });
  await account.open('/t/1/', { x: 0, y: 0, width: 44, height: 44 });
  account.panel.showing = true;
  const before = events.changed;
  await page().onNavigated('https://www.messenger.com/');
  assert.equal(account.chats().activeHref, null);
  assert.equal(events.changed, before + 1);
});

// The panel is staged on screen at opacity 0 to send a quick reply. That used to count as the
// user looking at the inbox, so a message landing meanwhile was never announced.
test('a message landing while the panel is staged out of sight is announced', async () => {
  const { account, events, page } = make();
  page().onRows([row('/t/1/', 'A'), row('/t/2/', 'B')]);
  await tick();
  await tick();
  account.panel.visible = true; // staged, not showing
  page().onRows([row('/t/2/', 'B', { unread: true, preview: 'yo' }), row('/t/1/', 'A')]);
  await tick();
  await tick();
  assert.deepEqual(
    events.landed.map((i) => i.href),
    ['/t/2/'],
  );
});

test('a chat reached while the panel is staged, or put away meanwhile, is not the open one', async () => {
  const { account, page } = make({ showing: { href: '/t/1/', name: 'A' } });
  account.panel.visible = true;
  await page().onNavigated('https://www.messenger.com/t/1/');
  assert.equal(account.chats().activeHref, null);
  account.panel.showing = true;
  const reading = page().onNavigated('https://www.messenger.com/t/1/');
  account.panel.showing = false; // put away before the page answered
  await reading;
  assert.equal(account.chats().activeHref, null);
});

test('the chat the panel comes up with is known once it shows', async () => {
  const showing = { href: '/t/1/', name: 'A', avatarUrl: null };
  const { account, page } = make({ showing });
  await account.open('/t/1/', { x: 0, y: 0, width: 44, height: 44 });
  account.panel.showing = true;
  page().onShown();
  await tick();
  assert.deepEqual(account.rowFor('/t/1/'), showing);
});

// Messenger redraws a row's text before its picture, so a read can catch the last chat's
// picture beside the new name. The next read has it right — and used to be thrown away as
// nothing new, leaving the wrong face on the head until something else about the chat changed.
test('a picture corrected by the next read replaces the wrong one', async () => {
  const { account, events, page } = make();
  const pic = (n) => `https://scontent.xx.fbcdn.net/v/t39/${n}.jpg?oh=1`;
  const push = async (avatarUrl) => {
    page().onRows([row('/t/1/', 'Ann', { avatarUrl })]);
    await tick();
    await tick();
  };
  await push(pic('bob'));
  await push(pic('ann'));
  assert.equal(account.chats().recent[0].avatar, 'data:' + pic('ann'));
  assert.equal(events.display.at(-1), true); // an open stack is redrawn
  const changes = events.changed;
  await push(pic('ann').replace('oh=1', 'oh=2')); // the same picture, signed anew
  assert.equal(events.changed, changes);
});

test('a group wears both its faces: in the stack, in its banner, and pinned', async () => {
  const group = { avatarUrl: 'https://cdn/ann.jpg', avatarUrl2: 'https://cdn/bob.jpg' };
  const { account, events, page, settings } = make({
    pins: [{ href: '/t/9/', name: 'Old trip', ...group }],
  });
  const faces = (it) => [it.avatar, it.avatar2];
  const both = ['data:https://cdn/ann.jpg', 'data:https://cdn/bob.jpg'];
  page().onRows([row('/t/1/', 'Trip', group)]);
  await tick();
  await tick();
  const items = await account.stackItems();
  assert.deepEqual(items.map(faces), [both, both]); // the pin, not in the list; then the row
  page().onRows([row('/t/1/', 'Trip', { ...group, unread: true, preview: 'yo' })]);
  await tick();
  await tick();
  assert.deepEqual(faces(events.landed[0]), both);
  // A new second face is a new picture, for the head and for the saved pin.
  const changed = { ...group, avatarUrl2: 'https://cdn/eve.jpg' };
  page().onRows([row('/t/1/', 'Trip', changed), row('/t/9/', 'Old trip', changed)]);
  await tick();
  await tick();
  assert.equal(account.chats().recent[0].avatar2, 'data:https://cdn/eve.jpg');
  assert.equal(events.display.at(-1), true);
  assert.equal(settings().pins[0].avatarUrl2, 'https://cdn/eve.jpg');
  page().onPin({ href: '/t/1/', name: 'Trip', ...group });
  assert.equal(events.pin.at(-1).avatarUrl2, 'https://cdn/bob.jpg');
});
