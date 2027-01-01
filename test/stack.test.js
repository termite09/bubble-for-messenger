const test = require('node:test');
const assert = require('node:assert');
const { createStack } = require('../src/main/stack');

// A stack whose items come when the test says so (pictures can take seconds).
function make({ expanded = false } = {}) {
  const asks = [];
  const drawn = [];
  const state = { expanded };
  const stack = createStack({
    items: () => new Promise((resolve) => asks.push(resolve)),
    isExpanded: () => state.expanded,
    expand: (items, animate) => {
      state.expanded = true;
      drawn.push([items, animate]);
    },
  });
  return { stack, asks, drawn, state };
}

test('the stack is drawn with its items once they are known', async () => {
  const { stack, asks, drawn } = make();
  const shown = stack.show();
  asks[0](['a']);
  assert.equal(await shown, true);
  assert.deepEqual(drawn, [[['a'], true]]);
});

test('a stack put away while its pictures load is not brought back', async () => {
  const { stack, asks, drawn, state } = make({ expanded: true });
  const refresh = stack.show(false);
  state.expanded = false;
  stack.closed();
  asks[0](['a']);
  assert.equal(await refresh, false);
  const opening = stack.show();
  stack.closed();
  asks[1](['a']);
  assert.equal(await opening, false);
  assert.deepEqual(drawn, []);
});

test('an older, slower refresh does not draw over a newer one', async () => {
  const { stack, asks, drawn } = make({ expanded: true });
  const old = stack.show(false);
  const recent = stack.show(false);
  asks[1](['new']);
  await recent;
  asks[0](['old']);
  await old;
  assert.deepEqual(drawn, [[['new'], false]]);
});
