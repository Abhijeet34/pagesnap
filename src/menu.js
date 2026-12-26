// The arrows, Home and End move between a menu's buttons, as in the system's own.
export function arrowKeys(menu) {
  menu.ownerDocument.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('button:not(:disabled)')];
    const inside = items.indexOf(document.activeElement);
    // With nothing focused yet, the first press enters the menu.
    if (!items[0]?.checkVisibility() || (inside < 0 && document.activeElement !== document.body)) return;
    const next = (inside + 1) % items.length;
    const previous = (Math.max(inside, 0) - 1 + items.length) % items.length;
    const to = {
      ArrowDown: next,
      ArrowRight: next,
      ArrowUp: previous,
      ArrowLeft: previous,
      Home: 0,
      End: items.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    items[to].focus();
  });
}
