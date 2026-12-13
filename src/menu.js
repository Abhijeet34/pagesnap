// Up, Down, Home and End move between a menu's buttons, as in the system's own.
export function arrowKeys(menu) {
  menu.ownerDocument.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('button:not(:disabled)')];
    const inside = items.indexOf(document.activeElement);
    // With nothing focused yet, the first press enters the menu.
    if (!items[0]?.checkVisibility() || (inside < 0 && document.activeElement !== document.body)) return;
    const to = {
      ArrowDown: (inside + 1) % items.length,
      ArrowUp: (Math.max(inside, 0) - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    items[to].focus();
  });
}
