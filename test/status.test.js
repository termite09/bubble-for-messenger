const test = require('node:test');
const assert = require('node:assert');
const { connectionState, signedOut } = require('../src/lib/status');

test('connectionState: offline beats a dropped socket beats fine', () => {
  assert.equal(connectionState({ online: false, socketErrorAt: null }), 'offline');
  assert.equal(connectionState({ online: false, socketErrorAt: 5 }), 'offline');
  assert.equal(connectionState({ online: true, socketErrorAt: 5 }), 'reconnecting');
  assert.equal(connectionState({ online: true, socketErrorAt: null }), 'online');
});

// Messenger sends a signed-out session to a login or checkpoint page on its own hosts.
test('signedOut recognises the login and checkpoint pages', () => {
  assert.equal(signedOut('https://www.messenger.com/login/'), true);
  assert.equal(signedOut('https://www.messenger.com/login/?next=%2Ft%2F1'), true);
  assert.equal(signedOut('https://www.facebook.com/login.php?next=...'), true);
  assert.equal(signedOut('https://www.facebook.com/checkpoint/1501092823525282/'), true);
  assert.equal(signedOut('https://www.messenger.com/t/1/'), false);
  assert.equal(signedOut('https://www.messenger.com/'), false);
  assert.equal(signedOut('https://evil.example/login'), false);
  assert.equal(signedOut('not a url'), false);
});

// Pages that are part of signing in: leaving one loses the step the user is on.
const { signingIn } = require('../src/lib/status');
test('signingIn recognises every step of a login, and nothing else', () => {
  for (const url of [
    'https://www.messenger.com/login/',
    'https://www.facebook.com/checkpoint/1/',
    'https://www.facebook.com/two_step_verification/two_factor/?x=1',
    'https://www.facebook.com/auth_platform/codesubmit/',
    'https://www.facebook.com/recover/initiate/',
  ])
    assert.equal(signingIn(url), true, url);
  for (const url of ['https://www.messenger.com/t/1/', 'https://www.facebook.com/', 'x'])
    assert.equal(signingIn(url), false, url);
});
