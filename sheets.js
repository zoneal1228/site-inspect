// Every sheet and menu opens scrolled to the top, without popping up the keyboard,
// and stays fully on screen (above the keyboard) while you type.
'use strict';
{
const FULL = new Set(['viewDlg', 'pj-viewDlg']);           // full-screen photo viewers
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

if (window.visualViewport) {
  visualViewport.addEventListener('resize', fit);
  visualViewport.addEventListener('scroll', fit);
}
}
