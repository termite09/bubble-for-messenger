// Putting the stack up, or redrawing it, once its items are known. Their pictures can take
// seconds, and by then the user may have put the stack away, or a later redraw have been drawn:
// either way the late one is dropped.
function createStack({ items, expand, isExpanded }) {
  let asked = 0;
  let drawn = 0;
  let closings = 0;
  return {
    // `animate` puts it up; without, it only redraws a stack that is up. Whether it was drawn.
    async show(animate = true) {
      const ask = ++asked;
      const before = closings;
      const list = await items();
      if (closings !== before || ask < drawn || (!animate && !isExpanded())) return false;
      drawn = ask;
      expand(list, animate);
      return true;
    },
    closed() {
      closings += 1;
    },
  };
}

module.exports = { createStack };
