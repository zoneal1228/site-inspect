/* Photo markup: draw, arrows, circles and boxes on a photo.
   window.Markup.edit(blob) opens a full-screen editor and resolves to the marked-up
   photo (a new JPEG blob), or null if cancelled. */
(() => {
const css = `
#markDlg{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;border-radius:0;background:#111;color:#fff;margin:0;padding:0;inset:0}
#markDlg[open]{animation:none}
#markDlg[open]{display:flex;flex-direction:column}
#markDlg .mk-top,#markDlg .mk-bar{display:flex;align-items:center;gap:8px;padding:10px 12px;flex:none}
#markDlg .mk-top{padding-top:calc(10px + env(safe-area-inset-top));justify-content:space-between}
#markDlg .mk-bar{justify-content:center;gap:6px}
#markDlg .mk-bar:last-child{padding-bottom:calc(12px + env(safe-area-inset-bottom))}
#markDlg button{font:inherit;font-size:15px;border:0;border-radius:10px;padding:10px 11px;background:#2a2a2a;color:#fff;display:inline-flex;align-items:center;gap:6px}
#markDlg button.on{background:#4e6f92}
#markDlg button.done{background:#ef6c49;font-weight:600}
#markDlg .mk-col{width:34px;height:34px;padding:0;border-radius:50%;border:3px solid transparent}
#markDlg .mk-col.on{border-color:#fff}
#markDlg .mk-stage{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden}
#markDlg canvas{max-width:100%;max-height:100%;touch-action:none;display:block}
#markDlg .mk-tip{font-size:13px;color:#bbb;text-align:center;padding:0 12px}
`;
const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
const ic = n => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const dlg = document.createElement('dialog');
dlg.id = 'markDlg';
dlg.innerHTML = `
  <div class="mk-top"><button type="button" data-a="cancel">Cancel</button><span class="mk-tip">Draw on the photo to point out the problem</span><button type="button" class="done" data-a="done">Done</button></div>
  <div class="mk-stage"><canvas aria-label="Photo to mark up"></canvas></div>
  <div class="mk-bar">
    <button type="button" data-t="pen" class="on">${ic('draw')}Draw</button>
    <button type="button" data-t="arrow">${ic('arrow')}Arrow</button>
    <button type="button" data-t="circle">${ic('circle')}Circle</button>
    <button type="button" data-t="box">${ic('box')}Box</button>
  </div>
  <div class="mk-bar" style="padding-top:0">
    <button type="button" class="mk-col on" data-c="#e5262b" style="background:#e5262b" aria-label="Red"></button>
    <button type="button" class="mk-col" data-c="#ffd400" style="background:#ffd400" aria-label="Yellow"></button>
    <button type="button" class="mk-col" data-c="#ffffff" style="background:#fff" aria-label="White"></button>
    <button type="button" data-a="undo">${ic('undo')}Undo</button>
  </div>`;
document.body.appendChild(dlg);
const cv = dlg.querySelector('canvas'), ctx = cv.getContext('2d');
let img = null, shapes = [], live = null, tool = 'pen', color = '#e5262b', done = null;

// Shapes keep points as fractions of the photo, so they redraw at any size.
function drawShape(c, s, W, H) {
  const lw = Math.max(3, Math.round(Math.max(W, H) / 160));
  c.strokeStyle = s.c; c.fillStyle = s.c; c.lineWidth = lw; c.lineCap = c.lineJoin = 'round';
  c.shadowColor = 'rgba(0,0,0,.45)'; c.shadowBlur = lw;
  const P = s.p.map(([x, y]) => [x * W, y * H]);
  if (P.length < 2) return;
  const [a, b] = [P[0], P[P.length - 1]];
  c.beginPath();
  if (s.t === 'pen') { c.moveTo(...P[0]); for (const q of P.slice(1)) c.lineTo(...q); c.stroke(); }
  else if (s.t === 'box') { c.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])); }
  else if (s.t === 'circle') { c.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2 || 1, Math.abs(b[1] - a[1]) / 2 || 1, 0, 0, Math.PI * 2); c.stroke(); }
  else if (s.t === 'arrow') {
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), h = lw * 5;
    c.moveTo(...a); c.lineTo(...b); c.stroke();
    c.beginPath(); c.moveTo(...b);
    c.lineTo(b[0] - h * Math.cos(ang - 0.45), b[1] - h * Math.sin(ang - 0.45));
    c.lineTo(b[0] - h * Math.cos(ang + 0.45), b[1] - h * Math.sin(ang + 0.45));
    c.closePath(); c.fill();
  }
  c.shadowBlur = 0;
}
function paint() {
  ctx.drawImage(img, 0, 0, cv.width, cv.height);
  for (const s of live ? [...shapes, live] : shapes) drawShape(ctx, s, cv.width, cv.height);
}
const pt = e => { const r = cv.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; };
cv.addEventListener('pointerdown', e => { e.preventDefault(); cv.setPointerCapture(e.pointerId); live = {t: tool, c: color, p: [pt(e)]}; });
cv.addEventListener('pointermove', e => {
  if (!live) return;
  if (tool === 'pen') live.p.push(pt(e)); else live.p[1] = pt(e);
  paint();
});
const end = () => { if (live && live.p.length > 1) shapes.push(live); live = null; paint(); };
cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);

dlg.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.t) { tool = b.dataset.t; dlg.querySelectorAll('[data-t]').forEach(x => x.classList.toggle('on', x === b)); }
  if (b.dataset.c) { color = b.dataset.c; dlg.querySelectorAll('[data-c]').forEach(x => x.classList.toggle('on', x === b)); }
  if (b.dataset.a === 'undo') { shapes.pop(); paint(); }
  if (b.dataset.a === 'cancel') finish(null);
  if (b.dataset.a === 'done') {
    if (!shapes.length) return finish(null);
    // Save at the photo's full size.
    const out = document.createElement('canvas'); out.width = img.width; out.height = img.height;
    const o = out.getContext('2d'); o.drawImage(img, 0, 0);
    for (const s of shapes) drawShape(o, s, out.width, out.height);
    finish(await new Promise(r => out.toBlob(r, 'image/jpeg', 0.85)));
  }
});
dlg.addEventListener('cancel', e => { e.preventDefault(); finish(null); });
function finish(v) { const d = done; done = null; if (dlg.open) dlg.close(); img?.close?.(); img = null; d?.(v); }

window.Markup = {
  async edit(blob) {
    if (done) finish(null);
    img = await createImageBitmap(blob);
    shapes = []; live = null;
    // Canvas works at screen size; the saved copy is redrawn at full size.
    const k = Math.min(1, 1400 / Math.max(img.width, img.height));
    cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
    dlg.showModal(); paint();
    return new Promise(r => { done = r; });
  },
};
})();
