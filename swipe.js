// Swipe-to-reveal rows that behave like iPhone Mail:
// - the row follows your finger and the buttons grow with it
// - a quick flick opens or closes, whatever the distance
// - a long swipe past about 70% of the row runs the last button (Delete) by itself
// - up/down scrolling never moves a row sideways
// - tapping the open row, anywhere else, or scrolling closes it
// Markup: <div class="sw"><div class="sw-acts"><button>…</button>…<button class="del">…</button></div><.card>…</div>
'use strict';
window.makeSwipeList = function (list, opts = {}) {
  const OPEN = opts.openWidth || 184, FULL = 0.7, LOCK = 8;
  let open = null, d = null, justEnded = false;

  const acts = sw => sw.querySelector('.sw-acts');
  const card = sw => sw.querySelector('.card');
  function place(sw, x, animate) {
    const c = card(sw), a = acts(sw);
    sw.classList.toggle('dragging', !animate);
    c.style.transform = x ? `translateX(${x}px)` : '';
    a.style.width = Math.max(0, -x) + 'px';
    sw.classList.toggle('open', x < 0);
    if (animate && !x) setTimeout(() => { if (!sw.classList.contains('dragging') && sw !== open) a.style.width = ''; }, 300);
  }
  function close(animate = true) { if (open) { const s = open; open = null; place(s, 0, animate); s.classList.remove('full'); } }
  function settle(sw, x) { open = x ? sw : (open === sw ? null : open); place(sw, x, true); }
  const ended = () => { justEnded = true; setTimeout(() => { justEnded = false; }, 350); };

  function start(sw, x, y, t) {
    if (opts.enabled && !opts.enabled()) return;
    if (open && open !== sw) close();
    d = {sw, x0: x, y0: y, base: open === sw ? -OPEN : 0, dx: 0, mode: null, pts: [[x, t]], w: sw.offsetWidth};
  }
  // Returns true while the gesture is a sideways swipe (so the caller can block the page from moving).
  function move(x, y, t) {
    if (!d) return false;
    const dx = x - d.x0, dy = y - d.y0;
    if (!d.mode) {
      if (Math.abs(dx) < LOCK && Math.abs(dy) < LOCK) return false;
      d.mode = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      if (d.mode === 'y') { d = null; return false; }
      d.x0 = x;  // start from here so the row doesn't jump
    }
    d.dx = x - d.x0;
    d.pts.push([x, t]); if (d.pts.length > 6) d.pts.shift();
    let pos = d.base + d.dx;
    if (pos > 0) pos = pos / 4;                                  // a little give when pulled the wrong way
    pos = Math.max(pos, -d.w);
    const full = -pos > Math.max(OPEN + 70, d.w * FULL);
    if (full !== d.sw.classList.contains('full')) d.sw.classList.toggle('full', full);
    place(d.sw, Math.min(0, pos), false);
    return true;
  }
  function end(t) {
    if (!d) return;
    const {sw, mode, base, dx, pts, w} = d; d = null;
    if (mode !== 'x') return;
    ended();
    const pos = Math.min(0, base + dx);
    const [x1, t1] = pts[0], [x2, t2] = pts[pts.length - 1];
    const v = t2 > t1 ? (x2 - x1) / (t2 - t1) : 0;              // px per ms; negative = moving left
    if (sw.classList.contains('full')) {
      // Long swipe: slide the row away and run Delete.
      place(sw, -w, true); open = null;
      const del = acts(sw).querySelector('.del');
      setTimeout(() => { sw.classList.remove('full'); opts.onFull ? opts.onFull(sw) : del?.click(); }, 180);
      return;
    }
    if (v < -0.35) return settle(sw, -OPEN);                    // flick left
    if (v > 0.35) return settle(sw, 0);                         // flick right
    settle(sw, pos < -OPEN / 2 ? -OPEN : 0);
  }

  // Touch (iPhone)
  list.addEventListener('touchstart', e => {
    const sw = e.target.closest('.sw'); if (!sw || e.target.closest('.sw-acts') || e.touches.length > 1) return;
    start(sw, e.touches[0].clientX, e.touches[0].clientY, e.timeStamp);
  }, {passive: true});
  list.addEventListener('touchmove', e => {
    if (d && move(e.touches[0].clientX, e.touches[0].clientY, e.timeStamp) && e.cancelable) e.preventDefault();
  }, {passive: false});
  list.addEventListener('touchend', e => end(e.timeStamp));
  list.addEventListener('touchcancel', e => end(e.timeStamp));
  // Mouse (computer)
  list.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse' || e.button) return;
    const sw = e.target.closest('.sw'); if (!sw || e.target.closest('.sw-acts')) return;
    start(sw, e.clientX, e.clientY, e.timeStamp);
  });
  addEventListener('pointermove', e => { if (e.pointerType === 'mouse' && d) move(e.clientX, e.clientY, e.timeStamp); });
  addEventListener('pointerup', e => { if (e.pointerType === 'mouse') end(e.timeStamp); });

  // Close an open row when touching anywhere outside it, or when the page scrolls.
  // (Like Mail, that tap only closes the row; it doesn't also open whatever was under it.)
  const outside = e => { if (open && !open.contains(e.target)) { close(); if (list.contains(e.target)) ended(); } };
  document.addEventListener('touchstart', outside, {capture: true, passive: true});
  document.addEventListener('pointerdown', outside, true);
  addEventListener('scroll', () => { if (open && !d) close(); }, {passive: true});

  return {
    close,
    get open() { return open; },
    get justEnded() { return justEnded; },
    // For a click on a row: true when the click should only close the open row or be ignored.
    swallow(sw) { if (justEnded) return true; if (open) { close(); return true; } return false; },
  };
};
