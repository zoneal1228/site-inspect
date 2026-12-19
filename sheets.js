// Every sheet and menu opens scrolled to the top, without popping up the keyboard,
// stays fully on screen (above the keyboard) while you type, and can be swiped down to close.
'use strict';
{
const FULL = new Set(['viewDlg', 'pj-viewDlg', 'markDlg']);           // full-screen photo viewers
const ALERT = new Set(['askDlg', 'pj-askDlg']);             // small centered confirms

// Focus the sheet's heading on open, so no text field grabs focus (and the keyboard).
function prep(d) {
  if (d.dataset.prepped) return;
  d.dataset.prepped = '1';
  const h = d.querySelector('.sheet h2');
  if (h) { h.tabIndex = -1; h.autofocus = true; }
}

function fit() {
  const vv = window.visualViewport;
  const kb = vv && window.innerHeight - vv.height > 120;    // keyboard is up
  for (const d of document.querySelectorAll('dialog[open]')) {
    if (FULL.has(d.id) || ALERT.has(d.id)) continue;
    if (kb) {
      // Pin the sheet to the visible area above the keyboard.
      Object.assign(d.style, {position: 'fixed', top: vv.offsetTop + 'px', bottom: 'auto', margin: '0', maxHeight: vv.height + 'px'});
    } else {
      for (const k of ['position', 'top', 'bottom', 'margin', 'maxHeight']) d.style[k] = '';
    }
  }
}

const show = HTMLDialogElement.prototype.showModal;
HTMLDialogElement.prototype.showModal = function () {
  prep(this);
  show.call(this);
  this.scrollTop = 0;
  this.querySelectorAll('.sheet').forEach(s => { s.scrollTop = 0; });
  fit();
  requestAnimationFrame(() => { if (!this.contains(document.activeElement) || document.activeElement.tagName === 'H2') this.scrollTop = 0; });
};

/* Swipe a sheet down to dismiss it, like iPhone sheets; tapping the dimmed area above it closes it too. */
const isSheet = d => d && d.tagName === 'DIALOG' && d.open && !FULL.has(d.id) && !ALERT.has(d.id);
let g = null;
// True if something between the touch and the sheet is scrolled down (then the finger scrolls that instead).
function innerScrolled(el, d) {
  for (; el && el !== d; el = el.parentElement) if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight) return true;
  return d.scrollTop > 0;
}
document.addEventListener('touchstart', e => {
  const d = e.target.closest?.('dialog');
  if (!isSheet(d) || e.touches.length > 1 || innerScrolled(e.target, d)) { g = null; return; }
  g = {d, y0: e.touches[0].clientY, x0: e.touches[0].clientX, dy: 0, on: false, pts: [[e.touches[0].clientY, performance.now()]]};
}, {passive: true, capture: true});
document.addEventListener('touchmove', e => {
  if (!g) return;
  const y = e.touches[0].clientY, dy = y - g.y0, dx = e.touches[0].clientX - g.x0;
  if (!g.on) {
    if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
    if (dy <= 0 || Math.abs(dx) > dy || innerScrolled(e.target, g.d)) { g = null; return; }   // scrolling up, sideways, or inside a scrolled list
    g.on = true; g.y0 = y; g.d.style.transition = 'none';
    if (document.activeElement && g.d.contains(document.activeElement)) document.activeElement.blur();   // drop the keyboard
  }
  g.dy = Math.max(0, y - g.y0);
  g.pts.push([y, performance.now()]); if (g.pts.length > 6) g.pts.shift();
  g.d.style.transform = `translateY(${g.dy}px)`;
  if (e.cancelable) e.preventDefault();
}, {passive: false, capture: true});
function release() {
  if (!g) return;
  const {d, on, dy, pts} = g; g = null;
  if (!on) return;
  const [y1, t1] = pts[0], [y2, t2] = pts[pts.length - 1], v = t2 > t1 ? (y2 - y1) / (t2 - t1) : 0;
  d.style.transition = 'transform .28s cubic-bezier(.25,1,.5,1)';
  if (dy > Math.min(140, d.offsetHeight * 0.3) || (v > 0.3 && dy > 20)) {   // far enough, or a quick flick
    d.style.transform = `translateY(${d.offsetHeight + 40}px)`;
    setTimeout(() => { d.close(); d.style.transform = ''; d.style.transition = ''; }, 230);
  } else {
    d.style.transform = '';
    setTimeout(() => { d.style.transition = ''; }, 300);
  }
}
document.addEventListener('touchend', release, true);
document.addEventListener('touchcancel', release, true);
document.addEventListener('click', e => { if (e.target.tagName === 'DIALOG' && isSheet(e.target)) e.target.close(); });

if (window.visualViewport) {
  visualViewport.addEventListener('resize', fit);
  visualViewport.addEventListener('scroll', fit);
}
}
