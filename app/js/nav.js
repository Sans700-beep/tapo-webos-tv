'use strict';
// Navegación con el mando: flechas, OK, Atrás y puntero del Magic Remote.
const KEY = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, OK: 13, BACK: 461, ESC: 27, CH_UP: 33, CH_DOWN: 34, RED: 403, GREEN: 404, YELLOW: 405, BLUE: 406 };
const Nav = (() => {
  let scope = null, cur = null, handler = null;

  const visible = (e) => e.offsetParent !== null && !e.disabled;
  const items = () => (scope ? Array.from(scope.querySelectorAll('.f')).filter(visible) : []);

  function focus(e) {
    if (!e || e === cur && cur.classList.contains('on')) return;
    if (cur) { cur.classList.remove('on'); cur.dispatchEvent(new Event('navblur')); }
    cur = e;
    e.classList.add('on');
    e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    e.dispatchEvent(new Event('navfocus'));
  }

  function go(dir) {
    const all = items();
    if (!all.length) return false;
    if (!cur || all.indexOf(cur) < 0) { focus(all[0]); return true; }
    const a = cur.getBoundingClientRect();
    const horiz = dir === 'left' || dir === 'right';
    let best = null, bestScore = Infinity;
    all.forEach((e) => {
      if (e === cur) return;
      const b = e.getBoundingClientRect();
      const cxA = a.left + a.width / 2, cyA = a.top + a.height / 2, cxB = b.left + b.width / 2, cyB = b.top + b.height / 2;
      const main = dir === 'left' ? cxA - cxB : dir === 'right' ? cxB - cxA : dir === 'up' ? cyA - cyB : cyB - cyA;
      if (main < 8) return;
      const overlap = horiz ? Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) : Math.min(a.right, b.right) - Math.max(a.left, b.left);
      if (horiz && overlap <= 0) return; // izquierda/derecha nunca salta de fila
      const edge = Math.max(0, dir === 'left' ? a.left - b.right : dir === 'right' ? b.left - a.right : dir === 'up' ? a.top - b.bottom : b.top - a.bottom);
      const cross = overlap > 0 ? 0 : -overlap;
      const score = edge + cross * 2 + (horiz ? Math.abs(cyA - cyB) : Math.abs(cxA - cxB)) * 0.2;
      if (score < bestScore) { bestScore = score; best = e; }
    });
    if (best) { focus(best); return true; }
    return false;
  }

  function setScope(el, first) {
    scope = el;
    if (cur) cur.classList.remove('on');
    cur = null;
    focus(first || el.querySelector('.f'));
  }

  document.addEventListener('keydown', (ev) => {
    const k = ev.keyCode;
    const inInput = /^(INPUT)$/.test(document.activeElement.tagName);
    if (inInput) {
      if (k === KEY.OK) { ev.preventDefault(); const i = document.activeElement; i.blur(); i.dispatchEvent(new Event('done')); } else if (k === KEY.BACK || k === KEY.ESC) { ev.preventDefault(); document.activeElement.blur(); } else if (k === KEY.UP || k === KEY.DOWN) { ev.preventDefault(); document.activeElement.blur(); go(k === KEY.UP ? 'up' : 'down'); }
      return;
    }
    const dir = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' }[k];
    const back = k === KEY.BACK || k === KEY.ESC;
    if (dir || back || k === KEY.OK) ev.preventDefault();
    if (handler && handler(k, dir, back, ev)) return;
    if (dir) go(dir);
    else if (k === KEY.OK && cur && !ev.repeat && visible(cur)) cur.click();
  });
  document.addEventListener('mouseover', (ev) => {
    const e = ev.target.closest && ev.target.closest('.f');
    if (e && scope && scope.contains(e)) focus(e);
  });

  return { setScope: setScope, focus: focus, go: go, onKey(f) { handler = f; }, get current() { return cur; }, get scope() { return scope; } };
})();
