// Projects tab — a running list of open projects with dated updates and photos,
// for quick reference on calls. Everything is stored on this device (IndexedDB).
'use strict';
{
const $ = id => document.getElementById('pj-' + id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ic = n => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const fmtTime = t => new Date(t).toLocaleString([], {month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit'});
const fmtDate = t => new Date(t).toLocaleDateString([], {month:'short', day:'numeric', year:'numeric'});
const ago = t => {
  const d = Math.floor((Date.now() - t) / 864e5);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : fmtDate(t);
};
const STATUS = {active: 'Active', hold: 'On hold', done: 'Complete'};   // 'done' is stored; shown as Complete
const PROPS = window.MCK_PROPS || [];
const propOf = name => PROPS.find(p => p.name.toLowerCase() === String(name || '').trim().toLowerCase());

/* ---------- storage ---------- */
let dbp;
function db() {
  return dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('mck-projects', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('projects', {keyPath: 'id'});
      d.createObjectStore('updates', {keyPath: 'id'}).createIndex('proj', 'projectId');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    let out; const r = fn(s);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
// Saves and deletes are also sent to the home PC (sync.js). keep = store as-is, no sync bump.
const SYNCED = ['projects', 'updates'];
const put = (store, v, keep) => {
  const tracked = !keep && SYNCED.includes(store);
  if (tracked) { v._v = Date.now(); window.SiteSync?.unqueue(v.id); }
  return tx(store, 'readwrite', s => s.put(v)).then(r => { if (tracked) window.SiteSync?.dirty(v.id); return r; });
};
const del = (store, k) => tx(store, 'readwrite', s => s.delete(k)).then(r => { if (SYNCED.includes(store)) window.SiteSync?.queueDelete(store, k); return r; });
window.SyncStores = Object.assign(window.SyncStores || {}, Object.fromEntries(SYNCED.map(n => [n, {all: () => all(n), get: k => get(n, k),
  // raw = from the home PC: stored as is, without marking it as a change to send back
  raw: v => tx(n, 'readwrite', s => s.put(v)), drop: k => tx(n, 'readwrite', s => s.delete(k))}])));
const get = (store, k) => tx(store, 'readonly', s => s.get(k));
const all = store => tx(store, 'readonly', s => s.getAll());
const updatesOf = id => tx('updates', 'readonly', s => s.index('proj').getAll(id)).then(l => l.sort((a, b) => b.created - a.created));
navigator.storage?.persist?.().catch(() => {});

/* ---------- photos ---------- */
async function shrink(file, max = 1800) {
  let bmp;
  try { bmp = await createImageBitmap(file, {imageOrientation: 'from-image'}); }
  catch { bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); }); }
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
}
const urlCache = new WeakMap();
const urlFor = blob => { let u = urlCache.get(blob); if (!u) { u = URL.createObjectURL(blob); urlCache.set(blob, u); } return u; };

/* ---------- attached files ---------- */
// Any file type; kept on this iPhone (and synced to the home PC) exactly as chosen.
const MAX_FILE = 40 * 1024 * 1024;
const fmtSize = n => n < 1024 ? n + ' bytes' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const extOf = n => (String(n).match(/\.([a-z0-9]{1,5})$/i)?.[1] || 'FILE').toUpperCase();
async function readFiles(list) {
  const out = [];
  for (const f of list) {
    if (f.size > MAX_FILE) { toast(`"${f.name}" is over 40 MB, too large to attach`, 4000); continue; }
    const type = f.type || 'application/octet-stream';
    out.push({name: f.name || 'File', type, size: f.size, added: Date.now(), blob: new Blob([await f.arrayBuffer()], {type})});
  }
  return out;
}
// One row per file. sub = small line under the name; removable rows get an ✕.
const fileRow = (f, i, sub, removable) => `<div class="frow" data-i="${i}" role="button" tabindex="0">
  <span class="fext">${esc(extOf(f.name))}</span><span class="fbody"><span class="fn">${esc(f.name)}</span><span class="fs">${esc(sub || fmtSize(f.size))}</span></span>
  ${removable ? `<button type="button" class="frm" data-rm="${i}" aria-label="Remove ${esc(f.name)}">✕</button>` : ''}</div>`;
let openF = null, removeF = null;
// onRemove: when given, the sheet also offers "Remove file".
function openFile(f, onRemove) {
  openF = f; removeF = onRemove || null;
  $('fRemove').classList.toggle('hidden', !removeF);
  $('fileH').textContent = f.name;
  $('fileInfo').textContent = `${extOf(f.name)} · ${fmtSize(f.size)}${f.added ? ' · Added ' + fmtDate(f.added) : ''}`;
  $('fileDlg').showModal();
}
$('fOpen').onclick = () => {
  const f = openF; $('fileDlg').close();
  if (/^image\//.test(f.type)) return openViewer([f.blob], 0);
  const a = document.createElement('a'); a.href = urlFor(f.blob); a.target = '_blank'; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
};
$('fShare').onclick = async () => {
  const f = openF, file = new File([f.blob], f.name, {type: f.type});
  if (navigator.canShare?.({files: [file]})) { try { await navigator.share({files: [file]}); } catch {} }
  else { const a = document.createElement('a'); a.href = urlFor(f.blob); a.download = f.name; document.body.appendChild(a); a.click(); a.remove(); }
  $('fileDlg').close();
};
$('fClose').onclick = () => $('fileDlg').close();
$('fRemove').onclick = async () => {
  const f = openF, run = removeF; $('fileDlg').close();
  if (run && await ask(`Remove "${f.name}" from this project?`, 'Remove')) run(f);
};
// Tap a row (not its ✕) to open the file.
function onFileRows(el, getList) {
  el.onclick = e => { if (e.target.closest('.frm')) return; const r = e.target.closest('.frow'); if (r) openFile(getList()[+r.dataset.i]); };
  el.onkeydown = e => { if (e.key === 'Enter') el.onclick(e); };
}

// "Building 4 · Unit 204" (either part optional).
const where = p => [p.bldg && 'Building ' + p.bldg, p.unit && 'Unit ' + p.unit].filter(Boolean).join(' · ');
try { localStorage.removeItem('yardiUrl'); localStorage.removeItem('yardiMode'); } catch {}

/* ---------- UI helpers ---------- */
function toast(msg, ms = 2600, action) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  if (action) {
    const b = document.createElement('button'); b.textContent = action.label;
    b.onclick = () => { t.remove(); action.run(); }; t.appendChild(b);
  }
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
function ask(text, ok = 'OK') {
  const d = $('askDlg');
  $('askText').textContent = text; $('askYes').textContent = ok;
  d.returnValue = ''; d.showModal();
  return new Promise(res => d.addEventListener('close', () => res(d.returnValue === 'yes'), {once: true}));
}
function segValue(el) { return el.querySelector('[aria-pressed=true]')?.dataset.s; }
function segSet(el, v) { el.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === v)); }
for (const seg of document.querySelectorAll('.pj .seg')) seg.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { segSet(seg, b.dataset.s); seg.dispatchEvent(new Event('change')); } });

/* ---------- state ---------- */
let cur = null;               // open project
let filter = 'active';        // active | hold | done | archived
let query = '';
const FILTERS = [['active', 'Active'], ['hold', 'On hold'], ['done', 'Complete'], ['archived', 'Archived']];
// Archived projects are kept for reference but only show under Archived.
const inFilter = (p, f) => f === 'archived' ? !!p.archived : !p.archived && (f === 'all' || p.status === f);

function show(view) {
  const home = view === 'home';
  $('home').classList.toggle('hidden', !home);
  $('detail').classList.toggle('hidden', home);
  $('back').classList.toggle('hidden', home);
  $('menuBtn').classList.toggle('hidden', home);
  $('pdfBtn').classList.toggle('hidden', !home);
  $('sumBtn').classList.toggle('hidden', !home);
  $('logo').classList.toggle('hidden', !home);
  $('title').classList.toggle('hidden', home);
  $('title').textContent = home ? '' : cur.name;
  $('fab').innerHTML = home ? ic('plus') + 'New project' : ic('plus') + 'Add update';
  scrollTo(0, 0);
}

/* ---------- home ---------- */
async function lastUpdates() {
  const map = new Map(), nexts = new Map();
  for (const u of await all('updates')) {
    const m = map.get(u.projectId); if (!m || u.created > m.created) map.set(u.projectId, u);
    const n = nexts.get(u.projectId); if (u.next && (!n || u.created > n.created)) nexts.set(u.projectId, u);
  }
  map.nexts = nexts;
  return map;
}
// Next steps live on the project. An update can change them; older updates that set next steps
// before this worked this way still count if they are newer than the project's own.
const nextOf = (p, nexts) => { const u = nexts?.get(p.id); return u && u.created > (p.nextAt || 0) ? u.next : p.nextStep || ''; };
/* ---------- due dates, money, vendor ---------- */
const money = v => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : undefined; };
const usd = n => '$' + n.toLocaleString('en-US', {minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2});
const dueDate = d => new Date(d + 'T00:00:00');
const dueDays = p => { if (!p.due) return null; const t = new Date(); t.setHours(0, 0, 0, 0); return Math.round((dueDate(p.due) - t) / 864e5); };
// {cls, label} for a project with a due date that is still open; null otherwise.
function dueInfo(p) {
  const d = dueDays(p); if (d === null) return null;
  const on = dueDate(p.due).toLocaleDateString([], {month: 'short', day: 'numeric'});
  if (p.status === 'done' || p.archived) return {cls: 'due', label: 'Due ' + on, open: false};
  if (d < 0) return {cls: 'over', label: `Overdue ${-d} day${d === -1 ? '' : 's'}`, open: true, d};
  if (d === 0) return {cls: 'soon', label: 'Due today', open: true, d};
  if (d <= 7) return {cls: 'soon', label: `Due in ${d} day${d === 1 ? '' : 's'}`, open: true, d};
  return {cls: 'due', label: 'Due ' + on, open: true, d};
}
const urgent = p => { const x = dueInfo(p); return x?.open && x.d <= 7 ? 1 : 0; };
let vendMap = new Map();
async function loadVendors() { try { vendMap = new Map((await window.Vendors?.all() || []).map(v => [v.id, v])); } catch {} }
const vendorOf = p => p.vendorId ? vendMap.get(p.vendorId) : null;
async function renderHome() {
  const projects = await all('projects'), last = await lastUpdates();
  await loadVendors();
  const counts = Object.fromEntries(FILTERS.map(([k]) => [k, projects.filter(p => inFilter(p, k)).length]));
  $('filters').innerHTML = FILTERS.map(([k, l]) => `<button data-f="${k}" aria-pressed="${k === filter}">${l} <small>${counts[k]}</small></button>`).join('');
  const q = query.toLowerCase();
  const list = projects.filter(p => inFilter(p, filter))
    .filter(p => !q || [p.name, p.property, where(p), p.owner, nextOf(p, last.nexts), p.desc, last.get(p.id)?.text, vendorOf(p)?.name, vendorOf(p)?.trade, dueInfo(p)?.label, ...(p.files || []).map(f => f.name)].join(' ').toLowerCase().includes(q))
    .sort((a, b) => (b.priority - a.priority) || (urgent(b) - urgent(a)) || ((a.status === 'done') - (b.status === 'done')) || (b.updated - a.updated));
  if (!projects.length) {
    $('list').innerHTML = `<div class="empty"><div class="eic">${ic('doc')}</div><p>No projects yet</p><p>Tap <b>New project</b> to start your list. Add updates and photos as things move, then pull it up on your next call.</p></div>`;
    return;
  }
  if (!list.length) { $('list').innerHTML = `<div class="empty">${filter === 'archived' && !q ? 'No archived projects. Swipe left on a project to archive it.' : 'Nothing matches.'}</div>`; return; }
  $('list').innerHTML = list.map(p => {
    const u = last.get(p.id), pic = u?.photos?.[0] || p.photos?.[0], nx = nextOf(p, last.nexts), due = dueInfo(p), v = vendorOf(p);
    return `<div class="sw" data-id="${p.id}"><div class="sw-acts" aria-hidden="true"><button class="arch" data-sw="arch" tabindex="-1">${ic('archive')}${p.archived ? 'Unarchive' : 'Archive'}</button><button class="del" data-sw="del" tabindex="-1">${ic('trash')}Delete</button></div><button class="card proj" data-id="${p.id}">
      <div class="t"><b>${esc(p.name)}</b>${p.archived ? '<span class="badge arch">ARCHIVED</span>' : ''}${p.priority ? '<span class="badge prio">PRIORITY</span>' : ''}<span class="badge ${p.status}">${STATUS[p.status].toUpperCase()}</span></div>
      ${p.property || due ? `<span class="prop">${[p.property && esc(p.property), due && `<span class="badge ${due.cls}">${esc(due.label.toUpperCase())}</span>`].filter(Boolean).join(' ')}</span>` : ''}
      ${u?.text ? `<div class="last">${esc(u.text)}</div>` : ''}
      ${p.owner || v ? `<div class="next">${[p.owner && `<b>Owner:</b> ${esc(p.owner)}`, v && `<b>Vendor:</b> ${esc(v.name)}`].filter(Boolean).join(' &nbsp;')}</div>` : ''}
      ${nx ? `<div class="next"><b>Next steps:</b> ${esc(nx)}</div>` : ''}
      <div class="meta">${pic ? `<img src="${urlFor(pic)}" alt="">` : ''}<span>${p.archived ? `Archived ${ago(p.archived)}` : `Updated ${ago(p.updated)}`}</span></div>
    </button></div>`;
  }).join('');
}
$('filters').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { filter = b.dataset.f; renderHome(); } });
$('search').addEventListener('input', e => { query = e.target.value.trim(); renderHome(); });
$('list').addEventListener('click', async e => {
  const act = e.target.closest('[data-sw]');
  if (act) {
    const p = await get('projects', act.closest('.sw').dataset.id);
    closeSwipe();
    if (!p) return;
    if (act.dataset.sw === 'arch') return setArchived(p, !p.archived, renderHome);
    await deleteProject(p, renderHome);   // Undo is offered in the message at the bottom
    return;
  }
  const b = e.target.closest('.proj'); if (!b || swipes.swallow()) return;
  openProject(b.dataset.id);
});

/* ---------- swipe left on a project: Archive / Delete (see swipe.js) ---------- */
const swipes = makeSwipeList($('list'));
const closeSwipe = () => swipes.close();

async function setArchived(p, on, then) {
  if (on) p.archived = Date.now(); else delete p.archived;
  await put('projects', p); then();
  toast(on ? `Archived "${p.name}". Find it under Archived.` : `"${p.name}" is back in your list`, 6000, {label: 'Undo', run: async () => {
    if (on) delete p.archived; else p.archived = Date.now();
    await put('projects', p); then();
  }});
}
async function deleteProject(p, then) {
  const ups = await updatesOf(p.id);
  for (const u of ups) await del('updates', u.id);
  await del('projects', p.id);
  then();
  toast('Project deleted', 6000, {label: 'Undo', run: async () => { await put('projects', p); for (const u of ups) await put('updates', u); renderHome(); }});
}

/* ---------- project detail ---------- */
async function openProject(id) {
  cur = await get('projects', id);
  if (!cur) return;
  show('detail');
  await renderDetail();
  history.pushState({p: id}, '');
}
async function renderDetail() {
  const p = cur, prop = propOf(p.property), ups = await updatesOf(p.id);
  await loadVendors();
  const nexts = new Map(); for (const u of ups) if (u.next && (!nexts.get(p.id) || u.created > nexts.get(p.id).created)) nexts.set(p.id, u);
  const nx = nextOf(p, nexts), due = dueInfo(p), v = vendorOf(p);
  const facts = [due && `<span class="badge ${due.cls}">${esc(due.label.toUpperCase())}</span>`,
    p.quote != null && `<span>Quote <b>${usd(p.quote)}</b></span>`, p.cost != null && `<span>Final cost <b>${usd(p.cost)}</b></span>`].filter(Boolean);
  $('title').textContent = p.name;
  $('summary').innerHTML = `
    <div class="row1">${p.archived ? '<span class="badge arch">ARCHIVED</span>' : ''}<span class="badge ${p.status}">${STATUS[p.status].toUpperCase()}</span>${p.priority ? '<span class="badge prio">PRIORITY</span>' : ''}
      </div>${p.property || where(p) ? `<div class="prop">${[p.property && esc(p.property) + (prop ? ` · ${esc(prop.address)}` : ''), esc(where(p))].filter(Boolean).join(' · ')}</div>` : ''}
    ${facts.length ? `<div class="facts">${facts.join('')}</div>` : ''}
    <div class="nextc"><b>Project Owner:</b> ${p.owner ? esc(p.owner) : '<span style="color:var(--mute)">Not set</span>'}</div>
    <div class="nextc"><b>Next steps:</b> ${nx ? esc(nx) : '<span style="color:var(--mute)">None yet. Add them here or with an update.</span>'}</div>
    ${v && window.Vendors ? window.Vendors.chip(v) : ''}
    ${p.desc ? `<div class="desc">${esc(p.desc)}</div>` : ''}
    ${p.photos?.length ? `<div class="base-h">Baseline photos (${p.photos.length})</div><div class="pics" id="pj-basePics">${p.photos.map((b, i) => `<img src="${urlFor(b)}" data-i="${i}" alt="Baseline photo ${i + 1}">`).join('')}</div>` : ''}
    <div class="actions"><button id="pj-dEdit">${ic('pencil')}Edit</button><button id="pj-dPdf">${ic('share')}Share PDF</button></div>
    <div class="meta" style="margin-top:10px">Started ${fmtDate(p.created)} · Updated ${ago(p.updated)}</div>`;
  $('dEdit').onclick = () => openProjDlg(cur);
  if ($('basePics')) $('basePics').onclick = e => { if (e.target.matches('img')) openViewer(cur.photos, +e.target.dataset.i); };
  $('dPdf').onclick = () => exportPdf([cur], {sinceDays: 0, photos: true, title: cur.name});
  // Every file on the project, from setup and from each update, newest first.
  const allFiles = [...(p.files || []).map(f => ({f, from: 'Project', at: f.added || p.created})),
    ...ups.flatMap(u => (u.files || []).map(f => ({f, from: 'Update ' + fmtDate(u.created), at: f.added || u.created})))].sort((a, b) => b.at - a.at);
  $('filesH').textContent = allFiles.length ? `Files (${allFiles.length})` : 'Files';
  if (window.Links) {
    const li = await window.Links.inspsOf(p.id);
    $('linkH').textContent = li.length ? `Inspections (${li.length})` : 'Inspections';
    $('links').innerHTML = `<div class="lkbox">${window.Links.chips(li, 'insp', li.length ? 'Change' : 'Link inspection')}</div>`;
  }
  $('files').innerHTML = allFiles.length ? `<div class="flist">${allFiles.map((x, i) => fileRow(x.f, i, `${fmtSize(x.f.size)} · ${x.from}`)).join('')}</div>`
    : '<div class="none">No files yet. Tap <b>Attach files</b> below to add plans, quotes or other documents.</div>';
  $('files').onclick = e => {
    const r = e.target.closest('.frow'); if (!r) return;
    const x = allFiles[+r.dataset.i];
    openFile(x.f, async f => {
      // Take it off whichever record holds it (the project or one of its updates), with Undo.
      const owner = (cur.files || []).includes(f) ? {store: 'projects', rec: cur} : {store: 'updates', rec: ups.find(u => (u.files || []).includes(f))};
      if (!owner.rec) return;
      const before = [...owner.rec.files];
      owner.rec.files = before.filter(y => y !== f);
      await put(owner.store, owner.rec); renderDetail();
      toast('File removed', 6000, {label: 'Undo', run: async () => { owner.rec.files = before; await put(owner.store, owner.rec); renderDetail(); }});
    });
  };
  $('files').onkeydown = e => { if (e.key === 'Enter') $('files').onclick(e); };
  $('updH').textContent = ups.length ? `Updates (${ups.length})` : 'Updates';
  $('updates').innerHTML = ups.length ? ups.map(u => `
    <div class="card upd" data-id="${u.id}">
      <div class="when">${fmtTime(u.created)}</div>
      ${u.text ? `<div class="txt">${esc(u.text)}</div>` : ''}
      ${u.photos?.length ? `<div class="pics">${u.photos.map((b, i) => `<img src="${urlFor(b)}" data-i="${i}" alt="Photo ${i + 1}">`).join('')}</div>` : ''}
      ${u.files?.length ? `<div class="flist">${u.files.map((f, i) => fileRow(f, i)).join('')}</div>` : ''}
      <div class="actions"><button data-act="edit">${ic('pencil')}Edit</button><button data-act="del">${ic('trash')}Delete</button></div>
    </div>`).join('') : `<div class="empty"><div class="eic">${ic('camera')}</div><p>No updates yet</p><p>Tap <b>Add update</b> to log progress or add photos.</p></div>`;
  $('updates').onclick = async e => {
    const card = e.target.closest('.upd'); if (!card) return;
    const u = ups.find(x => x.id === card.dataset.id);
    if (e.target.matches('img')) return openViewer(u.photos, +e.target.dataset.i);
    const fr = e.target.closest('.frow'); if (fr) return openFile(u.files[+fr.dataset.i]);
    const act = e.target.closest('button')?.dataset.act;
    if (act === 'edit') openUpdDlg(u);
    if (act === 'del' && await ask('Delete this update and its photos?', 'Delete')) {
      await del('updates', u.id); renderDetail();
      toast('Update deleted', 6000, {label: 'Undo', run: async () => { await put('updates', u); renderDetail(); }});
    }
  };
}
// "Attach files" right on the project page: saved to the project itself.
$('dFile').onclick = () => $('dFileIn').click();
$('dFileIn').addEventListener('change', async e => {
  const list = [...e.target.files]; e.target.value = '';
  if (!list.length || !cur) return;
  try {
    const add = await readFiles(list); if (!add.length) return;
    cur.files = [...(cur.files || []), ...add]; cur.updated = Date.now();
    await put('projects', cur); renderDetail();
    toast(add.length === 1 ? 'File attached' : `${add.length} files attached`);
  } catch (err) { toast('Could not attach: ' + err.message, 4000); }
});
$('back').onclick = () => history.back();
// Changes from other devices arrived through home PC sync: redraw what's on screen.
async function syncRefresh(kinds) {
  if (!kinds.some(k => k === 'projects' || k === 'updates' || k === 'insp')) return;
  const open = document.querySelector('dialog[open]');
  if (open) return open.addEventListener('close', () => syncRefresh(kinds), {once: true});
  if (!$('detail').classList.contains('hidden') && cur) {
    const fresh = await get('projects', cur.id);
    if (!fresh) { cur = null; show('home'); return renderHome(); }
    cur = fresh; $('title').textContent = cur.name; return renderDetail();
  }
  renderHome();
}
addEventListener('sync-pulled', e => syncRefresh(e.detail || []));
addEventListener('vendors-changed', () => syncRefresh(['projects']));
addEventListener('links-changed', () => { if (cur && !$('detail').classList.contains('hidden')) renderDetail(); });
$('links').addEventListener('click', e => {
  const i = e.target.closest('[data-lk-insp]');
  if (i) { window.switchApp?.('insp'); return window.InspApp?.open(i.dataset.lkInsp); }
  if (e.target.closest('[data-lk-add]') && cur) window.Links.pickForProject(cur);
});
addEventListener('popstate', () => { if (!$('detail').classList.contains('hidden')) { cur = null; show('home'); renderHome(); } });

/* ---------- project dialog ---------- */
$('propList').innerHTML = PROPS.map(p => `<option value="${esc(p.name)}">${esc(p.address)}</option>`).join('');
let editing = null, basePhotos = [], projFiles = [];
function drawProjFiles() { $('pFiles').innerHTML = projFiles.map((f, i) => fileRow(f, i, '', true)).join(''); }
$('pFiles').addEventListener('click', e => { const b = e.target.closest('.frm'); if (b) { projFiles.splice(+b.dataset.rm, 1); drawProjFiles(); } });
onFileRows($('pFiles'), () => projFiles);
$('pFile').onclick = () => $('pFileIn').click();
$('pFileIn').addEventListener('change', async e => {
  const list = [...e.target.files]; e.target.value = '';
  const save = $('projForm').querySelector('button.primary'); save.disabled = true;
  try { projFiles.push(...await readFiles(list)); } catch (err) { toast('Could not read a file: ' + err.message); }
  save.disabled = false; drawProjFiles();
});
function drawBase() {
  $('pStrip').innerHTML = basePhotos.map((b, i) => `<div class="th"><img src="${urlFor(b)}" alt="Baseline photo ${i + 1}"><button type="button" data-i="${i}" aria-label="Remove photo">✕</button></div>`).join('');
}
$('pStrip').onclick = async e => {
  const b = e.target.closest('button'); if (b) { basePhotos.splice(+b.dataset.i, 1); drawBase(); return; }
  const im = e.target.closest('img'); if (!im || !window.Markup) return;
  const i = [...$('pStrip').querySelectorAll('img')].indexOf(im), out = await window.Markup.edit(basePhotos[i]);
  if (out) { basePhotos[i] = out; drawBase(); }
};
$('pCam').onclick = () => $('pCamIn').click();
$('pLib').onclick = () => $('pLibIn').click();
for (const id of ['pCamIn', 'pLibIn']) $(id).addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  const save = $('projForm').querySelector('button.primary'); save.disabled = true;
  try { for (const f of files) basePhotos.push(await shrink(f)); }
  catch (err) { toast('Could not read a photo: ' + err.message); }
  save.disabled = false; drawBase();
});
let nextsFor = null;   // the newest update with next steps, for the project being edited
async function openProjDlg(p) {
  nextsFor = new Map();
  if (p) for (const u of await updatesOf(p.id)) if (u.next && (!nextsFor.get(p.id) || u.created > nextsFor.get(p.id).created)) nextsFor.set(p.id, u);
  editing = p; basePhotos = [...(p?.photos || [])]; drawBase();
  projFiles = [...(p?.files || [])]; drawProjFiles();
  $('projH').textContent = p ? 'Edit project' : 'New project';
  $('pName').value = p?.name || ''; $('pProp').value = p?.property || '';
  $('pOwner').value = p?.owner || ''; $('pBldg').value = p?.bldg || ''; $('pUnit').value = p?.unit || ''; $('pDesc').value = p?.desc || '';
  $('pPrio').checked = !!p?.priority; segSet($('pStatus'), p?.status || 'active');
  $('pDue').value = p?.due || ''; $('pQuote').value = p?.quote ?? ''; $('pCost').value = p?.cost ?? '';
  $('pNext').value = p ? nextOf(p, nextsFor) : '';
  $('pVendor').innerHTML = '<option value="">None</option>';
  window.Vendors?.options(p?.vendorId).then(h => { $('pVendor').innerHTML = h; });
  $('projDlg').showModal();
}
$('projCancel').onclick = () => $('projDlg').close();
$('projForm').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('pName').value.trim(); if (!name) return;
  const typed = $('pProp').value.trim();
  for (const [k, id] of [['quote', 'pQuote'], ['cost', 'pCost']]) if ($(id).value.trim() && money($(id).value) === undefined) { toast('Enter the amount as a number, like 12500'); $(id).focus(); return; }
  const nextTyped = $('pNext').value.trim(), nextWas = editing ? nextOf(editing, nextsFor) : '';
  const p = Object.assign(editing || {id: uid(), created: Date.now()}, {
    name, property: propOf(typed)?.name || typed, status: segValue($('pStatus')) || 'active',
    priority: $('pPrio').checked ? 1 : 0, owner: $('pOwner').value.trim(), bldg: $('pBldg').value.trim(), unit: $('pUnit').value.trim(), wo: undefined, desc: $('pDesc').value.trim(), photos: basePhotos, files: projFiles, updated: Date.now(),
    due: $('pDue').value || undefined, quote: money($('pQuote').value), cost: money($('pCost').value), vendorId: $('pVendor').value || undefined,
  });
  if (nextTyped !== nextWas) { p.nextStep = nextTyped; p.nextAt = Date.now(); }
  for (const k of ['due', 'quote', 'cost', 'vendorId']) if (p[k] === undefined) delete p[k];
  await put('projects', p);
  $('projDlg').close();
  if (editing) { cur = p; renderDetail(); } else openProject(p.id);
});

/* ---------- update dialog ---------- */
let editUpd = null, photos = [], updFiles = [];
function drawUpdFiles() { $('uFiles').innerHTML = updFiles.map((f, i) => fileRow(f, i, '', true)).join(''); }
$('uFiles').addEventListener('click', e => { const b = e.target.closest('.frm'); if (b) { updFiles.splice(+b.dataset.rm, 1); drawUpdFiles(); } });
onFileRows($('uFiles'), () => updFiles);
$('uFile').onclick = () => $('uFileIn').click();
$('uFileIn').addEventListener('change', async e => {
  const list = [...e.target.files]; e.target.value = '';
  $('updSave').disabled = true;
  try { updFiles.push(...await readFiles(list)); } catch (err) { toast('Could not read a file: ' + err.message); }
  $('updSave').disabled = false; drawUpdFiles();
});
function drawStrip() {
  $('uStrip').innerHTML = photos.map((b, i) => `<div class="th"><img src="${urlFor(b)}" alt="Photo ${i + 1}"><button type="button" data-i="${i}" aria-label="Remove photo">✕</button></div>`).join('');
}
$('uStrip').onclick = async e => {
  const b = e.target.closest('button'); if (b) { photos.splice(+b.dataset.i, 1); drawStrip(); return; }
  const im = e.target.closest('img'); if (!im || !window.Markup) return;
  const i = [...$('uStrip').querySelectorAll('img')].indexOf(im), out = await window.Markup.edit(photos[i]);
  if (out) { photos[i] = out; drawStrip(); }
};
let curNexts = new Map();
async function openUpdDlg(u) {
  curNexts = new Map();
  for (const x of await updatesOf(cur.id)) if (x.next && (!curNexts.get(cur.id) || x.created > curNexts.get(cur.id).created)) curNexts.set(cur.id, x);
  editUpd = u; photos = [...(u?.photos || [])]; updFiles = [...(u?.files || [])]; drawUpdFiles();
  $('updH2').textContent = u ? 'Edit update' : 'Add update';
  $('uText').value = u?.text || ''; $('uNext').value = u?.next || '';
  const now = nextOf(cur, curNexts);
  $('uNow').textContent = now ? 'Right now: ' + now : 'This project has no next steps yet.';
  drawStrip(); $('updDlg').showModal();
}
async function addFiles(files) {
  if (!files.length) return;
  $('updSave').disabled = true;
  try { for (const f of files) photos.push(await shrink(f)); }
  catch (err) { toast('Could not read a photo: ' + err.message); }
  $('updSave').disabled = false; drawStrip();
}
$('uCam').onclick = () => $('camIn').click();
$('uLib').onclick = () => $('libIn').click();
for (const id of ['camIn', 'libIn']) $(id).addEventListener('change', e => { addFiles([...e.target.files]); e.target.value = ''; });
$('updCancel').onclick = () => $('updDlg').close();
$('updForm').addEventListener('submit', async e => {
  e.preventDefault();
  const text = $('uText').value.trim();
  const next = $('uNext').value.trim();
  if (!text && !photos.length && !next && !updFiles.length) return toast('Add a note, a photo, a file or next steps');
  const changedNext = next && next !== (editUpd?.next || '');
  const u = Object.assign(editUpd || {id: uid(), projectId: cur.id, created: Date.now()}, {text, photos, next, files: updFiles});
  await put('updates', u);
  // New next steps typed on an update become the project's next steps.
  if (changedNext) { cur.nextStep = next; cur.nextAt = Date.now(); }
  cur.updated = Date.now();
  await put('projects', cur);
  $('updDlg').close(); renderDetail();
});

/* ---------- menu ---------- */
$('menuBtn').onclick = () => {
  $('mDone').querySelector('span').textContent = cur.status === 'done' ? 'Reopen project' : 'Mark complete';
  $('mArch').querySelector('span').textContent = cur.archived ? 'Unarchive project' : 'Archive project';
  $('menuDlg').showModal();
};
$('mArch').onclick = () => { $('menuDlg').close(); setArchived(cur, !cur.archived, renderDetail); };
$('mClose').onclick = () => $('menuDlg').close();
$('mEdit').onclick = () => { $('menuDlg').close(); openProjDlg(cur); };
$('mPdf').onclick = () => { $('menuDlg').close(); exportPdf([cur], {sinceDays: 0, photos: true, title: cur.name}); };
$('mDone').onclick = async () => {
  $('menuDlg').close();
  cur.status = cur.status === 'done' ? 'active' : 'done'; cur.updated = Date.now();
  await put('projects', cur); renderDetail();
};
$('mDel').onclick = async () => {
  $('menuDlg').close();
  if (!await ask(`Delete "${cur.name}" with all its updates and photos?`, 'Delete')) return;
  const p = cur;
  await deleteProject(p, () => history.back());
};

$('fab').onclick = () => $('detail').classList.contains('hidden') ? openProjDlg(null) : openUpdDlg(null);

/* ---------- photo viewer ---------- */
let vList = [], vi = 0;
function openViewer(list, i) { vList = list; vi = i; drawViewer(); $('viewDlg').showModal(); }
function drawViewer() {
  $('viewImg').src = urlFor(vList[vi]);
  $('viewN').textContent = vList.length > 1 ? `${vi + 1} of ${vList.length}` : '';
  $('viewPrev').classList.toggle('hidden', vList.length < 2); $('viewNext').classList.toggle('hidden', vList.length < 2);
}
$('viewPrev').onclick = () => { vi = (vi - 1 + vList.length) % vList.length; drawViewer(); };
$('viewNext').onclick = () => { vi = (vi + 1) % vList.length; drawViewer(); };
$('viewClose').onclick = () => $('viewDlg').close();
let sx = null;
$('viewDlg').addEventListener('touchstart', e => { sx = e.touches[0].clientX; }, {passive: true});
$('viewDlg').addEventListener('touchend', e => {
  if (sx == null || vList.length < 2) return; const dx = e.changedTouches[0].clientX - sx; sx = null;
  if (Math.abs(dx) > 50) (dx < 0 ? $('viewNext') : $('viewPrev')).click();
});

/* ---------- summary of open projects (to email) ---------- */
// Built straight from each project's own notes: no AI, nothing leaves the phone until you send it.
const STALE_DAYS = 14;
const DAY = 864e5;
// whole = keep every sentence (just cap the length); otherwise only the first sentence.
const short = (t, max, whole) => { t = String(t || '').replace(/\s+/g, ' ').trim(); const m = !whole && t.match(/^(.+?[.!?])(\s|$)/); if (m && m[1].length >= 12) t = m[1]; return t.length > max ? t.slice(0, max - 1).replace(/[\s,;:]+\S*$/, '') + '…' : t; };
const mdy = t => new Date(t).toLocaleDateString([], {month: 'short', day: 'numeric'});
const daysAgo = t => Math.max(0, Math.floor((Date.now() - t) / DAY));
// What one update says, in a few words.
const gist = (u, max, whole) => u.text ? short(u.text, max, whole) : u.next ? 'Next steps set: ' + short(u.next, max - 16, whole)
  : u.files?.length ? `Added ${u.files.length === 1 ? 'file ' + u.files[0].name : u.files.length + ' files'}` : u.photos?.length ? `${u.photos.length} photo${u.photos.length === 1 ? '' : 's'} added` : 'Update';
async function buildSummary() {
  const open = (await all('projects')).filter(p => !p.archived && (p.status === 'active' || p.status === 'hold'))
    .sort((a, b) => (ORDER[a.status] - ORDER[b.status]) || (b.priority - a.priority) || (b.updated - a.updated));
  const now = Date.now(), L = [], meta = [];
  const act = open.filter(p => p.status === 'active').length, hold = open.length - act, prio = open.filter(p => p.priority).length;
  L.push('McKinley Facilities: Open Projects Summary');
  L.push(new Date().toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'}));
  L.push('');
  if (!open.length) { L.push('There are no active or on-hold projects right now.'); return {text: L.join('\n'), count: 0, meta: 'No open projects'}; }
  const info = [];
  for (const p of open) {
    const ups = (await updatesOf(p.id)).sort((a, b) => a.created - b.created);   // oldest first
    const last = ups[ups.length - 1], lastAt = last ? last.created : p.created;
    const nextU = [...ups].reverse().find(u => u.next);
    info.push({p, ups, last, lastAt, next: nextOf(p, new Map(nextU ? [[p.id, nextU]] : [])), stale: daysAgo(lastAt) >= STALE_DAYS});
  }
  const stale = info.filter(x => x.stale);
  L.push(`${open.length} open project${open.length === 1 ? '' : 's'}: ${act} active, ${hold} on hold` + (prio ? ` · ${prio} high priority` : ''));
  if (stale.length) L.push(`Needs attention: ${stale.length} with no update in ${STALE_DAYS}+ days (${stale.map(x => x.p.name).join(', ')})`);
  await loadVendors();
  // Coming due: overdue, or due in the next 14 days.
  const coming = open.filter(p => dueInfo(p)?.open && dueInfo(p).d <= 14).sort((a, b) => dueDays(a) - dueDays(b));
  if (coming.length) {
    L.push('', `== COMING DUE (${coming.length}) ==`);
    for (const p of coming) L.push(`- ${dueInfo(p).label}: ${p.name}${p.property ? ' (' + p.property + ')' : ''}`);
  }
  // Money by property, for open projects that have a quote or final cost.
  const byProp = new Map();
  for (const p of open) if (p.quote != null || p.cost != null) {
    const k = p.property || 'No property', t = byProp.get(k) || {q: 0, c: 0, n: 0};
    t.q += p.quote || 0; t.c += p.cost || 0; t.n++; byProp.set(k, t);
  }
  if (byProp.size) {
    L.push('', '== COSTS BY PROPERTY ==');
    let tq = 0, tc = 0;
    for (const [k, t] of [...byProp].sort((a, b) => a[0].localeCompare(b[0]))) {
      tq += t.q; tc += t.c;
      L.push(`- ${k}: quoted ${usd(t.q)}${t.c ? ' · final ' + usd(t.c) : ''} (${t.n} project${t.n === 1 ? '' : 's'})`);
    }
    if (byProp.size > 1) L.push(`- Total: quoted ${usd(tq)}${tc ? ' · final ' + usd(tc) : ''}`);
  }
  for (const [status, head] of [['active', 'ACTIVE'], ['hold', 'ON HOLD']]) {
    const group = info.filter(x => x.p.status === status); if (!group.length) continue;
    L.push('', `== ${head} (${group.length}) ==`);
    group.forEach(({p, ups, last, lastAt, next, stale}, i) => {
      L.push('', `${i + 1}. ${p.name}${p.priority ? ' [HIGH PRIORITY]' : ''}`);
      const who = [p.property && 'Property: ' + p.property, where(p), p.owner && 'Owner: ' + p.owner, vendorOf(p) && 'Vendor: ' + vendorOf(p).name].filter(Boolean);
      if (who.length) L.push('   ' + who.join(' · '));
      const money2 = [dueInfo(p)?.label, p.quote != null && 'Quote ' + usd(p.quote), p.cost != null && 'Final ' + usd(p.cost)].filter(Boolean);
      if (money2.length) L.push('   ' + money2.join(' · '));
      L.push(`   Opened ${mdy(p.created)} (${daysAgo(p.created)} days) · ${ups.length} update${ups.length === 1 ? '' : 's'} · last activity ${daysAgo(lastAt) === 0 ? 'today' : mdy(lastAt)}`);
      L.push('   Status: ' + (last ? gist(last, 160, true) : p.desc ? short(p.desc, 160, true) : 'No updates yet.'));
      if (next) L.push('   Next steps: ' + short(next, 160, true));
      // Workflow so far: when it opened, then each update in order (older ones folded together when there are many).
      if (ups.length) {
        L.push('   Progress:', `     - ${mdy(p.created)}: Opened`);
        const shown = ups.length > 5 ? ups.slice(-4) : ups;
        if (ups.length > 5) L.push(`     - (${ups.length - 4} earlier updates)`);
        for (const u of shown) L.push(`     - ${mdy(u.created)}: ${gist(u, 70)}`);
      }
      if (stale) L.push(`   ! No update in ${daysAgo(lastAt)} days`);
    });
  }
  L.push('', '-- ', 'Sent from McKinley Facilities');
  meta.push(`${open.length} open project${open.length === 1 ? '' : 's'}`, `${act} active`, `${hold} on hold`);
  return {text: L.join('\n'), count: open.length, meta: meta.join(' · ')};
}
let summary = null;
const sumSubject = () => 'Open projects summary: ' + new Date().toLocaleDateString([], {month: 'short', day: 'numeric', year: 'numeric'});
$('sumBtn').onclick = async () => {
  summary = await buildSummary();
  $('sumText').textContent = summary.text;
  $('sumMeta').textContent = summary.meta + ' · built from your notes';
  try { $('sumTo').value = localStorage.getItem('sumTo') || ''; } catch {}
  $('sumDlg').showModal();
};
$('sumClose').onclick = () => $('sumDlg').close();
$('sumCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(summary.text); toast('Summary copied'); } catch { toast('Could not copy. Press and hold the text to select it.', 4000); }
};
$('sumShare').onclick = async () => {
  if (!navigator.share) return $('sumCopy').click();
  try { await navigator.share({title: sumSubject(), text: summary.text}); } catch {}
};
$('sumForm').addEventListener('submit', e => {
  e.preventDefault();
  const to = $('sumTo').value.split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
  if (!to.length || to.some(x => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) { toast('Enter a valid email address', 3500); $('sumTo').focus(); return; }
  try { localStorage.setItem('sumTo', to.join(', ')); } catch {}
  // Opens your Mail app with the address, subject and summary filled in, ready to send.
  const a = document.createElement('a');
  a.href = `mailto:${to.join(',')}?subject=${encodeURIComponent(sumSubject())}&body=${encodeURIComponent(summary.text.replace(/\n/g, '\r\n'))}`;
  document.body.appendChild(a); a.click(); a.remove();
  $('sumDlg').close();
});

/* ---------- PDF export ---------- */
$('pdfBtn').onclick = () => { segSet($('xScope'), 'active'); countExport(); $('pdfDlg').showModal(); };
$('pdfCancel').onclick = () => $('pdfDlg').close();
async function exportSel() {
  const scope = segValue($('xScope'));
  return (await all('projects')).filter(p => inFilter(p, scope));
}
async function countExport() {
  const n = (await exportSel()).length;
  $('xCount').textContent = `${n} project${n === 1 ? '' : 's'}`;
}
$('xScope').addEventListener('change', countExport);
$('pdfForm').addEventListener('submit', async e => {
  e.preventDefault(); $('pdfDlg').close();
  const scope = segValue($('xScope'));
  exportPdf(await exportSel(), {sinceDays: +$('xSince').value, photos: $('xPhotos').checked,
    title: {active: 'Active projects', hold: 'Projects on hold', done: 'Completed projects', all: 'All projects'}[scope]});
});

let jspdfP;
const loadJsPDF = () => jspdfP ??= new Promise((res, rej) => {
  if (window.jspdf) return res(window.jspdf);
  const s = document.createElement('script'); s.src = 'vendor/jspdf.umd.min.js';
  s.onload = () => res(window.jspdf); s.onerror = () => { jspdfP = null; rej(new Error('PDF tool failed to load')); };
  document.head.appendChild(s);
});
async function pdfImage(blob, max = 900) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return {url: c.toDataURL('image/jpeg', 0.7), w: c.width, h: c.height};
}
async function dataUrl(path) {
  const b = await (await fetch(path)).blob();
  return new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
}
const ORDER = {active: 0, hold: 1, done: 2};
const COLORS = {active: [47, 125, 79], hold: [183, 121, 31], done: [107, 103, 97], prio: [196, 22, 28]};

async function buildPdf(projects, {sinceDays, photos: withPhotos, title}) {
  const {jsPDF} = await loadJsPDF();
  const doc = new jsPDF({unit: 'pt', format: 'letter'});
  const W = 612, H = 792, M = 40, CW = W - M * 2, BOTTOM = H - 50;
  const ink = () => doc.setTextColor(22, 19, 15), mute = () => doc.setTextColor(93, 90, 85);
  const since = sinceDays ? Date.now() - sinceDays * 864e5 : 0;
  let y = M;
  const need = h => { if (y + h > BOTTOM) { doc.addPage(); y = M; } };
  const pill = (label, rgb, x, yy) => {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8);
    const w = doc.getTextWidth(label) + 10;
    doc.setFillColor(...rgb); doc.roundedRect(x, yy - 8, w, 13, 2, 2, 'F');
    doc.setTextColor(255, 255, 255); doc.text(label, x + 5, yy + 1);
    return x + w + 5;
  };
  const lines = (text, size, style = 'normal', color = ink, lh = size * 1.3, indent = 0) => {
    doc.setFont('helvetica', style); doc.setFontSize(size); color();
    for (const l of doc.splitTextToSize(text, CW - indent)) { need(lh); doc.text(l, M + indent, y + size); y += lh; }
  };
  const grid = async (blobs, indent) => {
    const imgs = await Promise.all(blobs.map(b => pdfImage(b)));
    const S = 120, G = 8, per = Math.floor((CW - indent + G) / (S + G));
    for (let i = 0; i < imgs.length; i += per) {
      y += 4; need(S);
      imgs.slice(i, i + per).forEach((im, j) => {
        const k = Math.min(S / im.w, S / im.h);
        doc.addImage(im.url, 'JPEG', M + indent + j * (S + G) + (S - im.w * k) / 2, y + (S - im.h * k) / 2, im.w * k, im.h * k);
      });
      y += S;
    }
  };
  const nexts = (await lastUpdates()).nexts;
  await loadVendors();
  const sorted = [...projects].sort((a, b) => (ORDER[a.status] - ORDER[b.status]) || (b.priority - a.priority) || (b.updated - a.updated));

  // Cover header
  try { doc.addImage(await dataUrl('logo-dark.jpg'), 'JPEG', M, y, 90, 22); } catch {}
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); mute();
  doc.text('Project status report', W - M, y + 14, {align: 'right'});
  y += 44;
  doc.setDrawColor(78, 111, 146); doc.setLineWidth(1.5); doc.line(M, y, W - M, y); y += 14;
  lines(title, 20, 'bold');
  y += 2;
  const counts = Object.keys(ORDER).map(s => [s, sorted.filter(p => p.status === s).length]).filter(([, n]) => n);
  lines([fmtDate(Date.now()), `${sorted.length} project${sorted.length === 1 ? '' : 's'}`, ...counts.map(([s, n]) => `${STATUS[s]}: ${n}`),
    sinceDays ? `Updates from the last ${sinceDays} days` : 'All updates'].join('   ·   '), 10, 'normal', mute);
  y += 12;

  // Summary table: one line per project
  if (sorted.length > 1) {
    lines('Summary', 13, 'bold'); y += 2;
    for (const p of sorted) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5);
      const nx = nextOf(p, nexts);
      const nxt = [p.owner && 'Owner: ' + p.owner, dueInfo(p)?.open && dueInfo(p).label, nx && 'Next: ' + nx].filter(Boolean).flatMap(t => doc.splitTextToSize(t, CW - 250));
      const h = Math.max(16, nxt.length * 12 + 4);
      need(h);
      let x = pill(STATUS[p.status].toUpperCase(), COLORS[p.status], M, y + 10);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10); ink();
      const nm = doc.splitTextToSize(p.name + (p.priority ? '  (priority)' : ''), 250 - (x - M) - 6)[0];
      doc.text(nm, x, y + 11);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); mute();
      nxt.forEach((l, i) => doc.text(l, M + 250, y + 11 + i * 12));
      y += h;
    }
    y += 12;
  }

  for (const p of sorted) {
    const allUps = await updatesOf(p.id), ups = allUps.filter(u => u.created >= since);
    need(90);
    doc.setFillColor(238, 236, 232);
    const prop = propOf(p.property);
    const boxH = prop || p.property ? 40 : 28;
    doc.rect(M, y, CW, boxH, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14); ink();
    let x = M + 10;
    const nameLine = doc.splitTextToSize(p.name, CW - 150)[0];
    doc.text(nameLine, x, y + 18);
    x = W - M - 10;
    // pills on the right
    const pills = [[STATUS[p.status].toUpperCase(), COLORS[p.status]]].concat(p.priority ? [['PRIORITY', COLORS.prio]] : []);
    doc.setFontSize(8);
    let px = x - pills.reduce((s, [l]) => s + doc.getTextWidth(l) + 15, 0) + 5;
    for (const [l, c] of pills) px = pill(l, c, px, y + 15);
    if (prop || p.property) { doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); mute(); doc.text([p.property, prop?.address].filter(Boolean).join('  ·  '), M + 10, y + 32); }
    y += boxH + 8;
    if (p.owner) { lines('Project Owner: ' + p.owner, 10.5, 'bold'); y += 2; }
    if (where(p)) { lines(where(p), 10, 'normal', mute); y += 2; }
    if (nextOf(p, nexts)) { lines('Next steps: ' + nextOf(p, nexts), 10.5, 'bold'); y += 2; }
    const facts = [dueInfo(p)?.label, vendorOf(p) && 'Vendor: ' + vendorOf(p).name + (vendorOf(p).phone ? ' ' + vendorOf(p).phone : ''), p.quote != null && 'Quote ' + usd(p.quote), p.cost != null && 'Final cost ' + usd(p.cost)].filter(Boolean);
    if (facts.length) { lines(facts.join('   ·   '), 10, 'normal', mute); y += 2; }
    const li = window.Links ? await window.Links.inspsOf(p.id) : [];
    if (li.length) { lines('Inspections: ' + li.map(i => (i.title ? i.name + ' · ' + i.title : i.name) + ' (' + fmtDate(i.created) + ')').join(', '), 10, 'normal', mute); y += 2; }
    if (p.desc) { lines(p.desc, 10, 'normal', mute); y += 2; }
    if (p.files?.length) { lines('Files: ' + p.files.map(f => f.name).join(', '), 10, 'normal', mute); y += 2; }
    lines(`Started ${fmtDate(p.created)}  ·  Last updated ${fmtDate(p.updated)}`, 9, 'normal', mute);
    y += 6;
    if (withPhotos && p.photos?.length) { lines('Baseline photos', 10.5, 'bold'); await grid(p.photos, 0); y += 10; }
    if (!ups.length) { lines(sinceDays ? `No updates in the last ${sinceDays} days.` : 'No updates yet.', 10, 'italic', mute); }
    for (const u of ups) {
      need(40);
      doc.setFillColor(217, 72, 28); doc.circle(M + 4, y + 7, 2.5, 'F');
      lines(fmtTime(u.created), 9.5, 'bold', mute, 13, 14);
      if (u.text) lines(u.text, 10.5, 'normal', ink, 13.5, 14);
      if (u.files?.length) lines('Files: ' + u.files.map(f => f.name).join(', '), 10, 'normal', mute, 13, 14);
      if (withPhotos && u.photos?.length) await grid(u.photos, 14);
      y += 10;
    }
    y += 6; need(10);
    doc.setDrawColor(216, 212, 205); doc.setLineWidth(0.5); doc.line(M, y, W - M, y); y += 18;
  }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); mute();
    doc.text(`McKinley  ·  ${title}  ·  ${fmtDate(Date.now())}`, M, H - 24);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 24, {align: 'right'});
  }
  return doc.output('blob');
}

// iOS only allows sharing right after a tap; if building took too long, offer a button.
async function shareFile(file, title) {
  const data = {title, files: [file]};
  try {
    if (navigator.canShare?.(data)) return await navigator.share(data);
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (err.name === 'NotAllowedError') return toast('PDF ready', 20000, {label: 'Share', run: () => shareFile(file, title)});
  }
  // No share sheet (e.g. desktop): download it instead.
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
}
async function exportPdf(projects, opts) {
  if (!projects.length) return toast('No projects to export');
  toast('Building PDF…', 3000);
  try {
    const blob = await buildPdf(projects, opts);
    const d = new Date(), stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const name = `${opts.title.replace(/[^\w-]+/g, '_').slice(0, 50)}_${stamp}.pdf`;
    await shareFile(new File([blob], name, {type: 'application/pdf'}), `McKinley ${opts.title}`);
  } catch (err) { toast('Could not build the PDF: ' + err.message, 5000); }
}

/* ---------- backup hooks ---------- */
// Used by the Backup card (app.js) so one file holds inspections and projects.
const toUrl = b => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = rej; f.readAsDataURL(b); });
window.pjBackup = {
  count: async () => (await all('projects')).length,
  async dump() {
    const updates = [];
    const filesOut = l => Promise.all((l || []).map(async f => ({...f, blob: await toUrl(f.blob)})));
    for (const u of await all('updates')) updates.push({...u, photos: await Promise.all((u.photos || []).map(toUrl)), files: await filesOut(u.files)});
    const projects = [];
    for (const p of await all('projects')) projects.push({...p, photos: await Promise.all((p.photos || []).map(toUrl)), files: await filesOut(p.files)});
    return {projects, updates};
  },
  async newIn(data) {
    const haveP = new Set((await all('projects')).map(p => p.id)), haveU = new Set((await all('updates')).map(u => u.id));
    return {projects: (data?.projects || []).filter(p => !haveP.has(p.id)), updates: (data?.updates || []).filter(u => !haveU.has(u.id))};
  },
  async restore({projects, updates}) {
    const filesIn = l => Promise.all((l || []).map(async f => ({...f, blob: new Blob([await (await fetch(f.blob)).blob()], {type: f.type || 'application/octet-stream'})})));
    for (const p of projects) await put('projects', {...p, photos: await Promise.all((p.photos || []).map(async x => (await fetch(x)).blob())), files: await filesIn(p.files)});
    for (const u of updates) await put('updates', {...u, photos: await Promise.all((u.photos || []).map(async x => (await fetch(x)).blob())), files: await filesIn(u.files)});
    renderHome();
  },
};

/* ---------- switching between Inspections, Projects, Properties and Vendors ---------- */
// All four share the page; only one is visible. The last one used opens next time,
// unless the link points at an inspection (#id).
const APPS = {insp: 'inspApp', proj: 'projApp', prop: 'propApp', vend: 'vendApp'};
function switchApp(name) {
  if (!APPS[name]) name = 'insp';
  for (const [k, id] of Object.entries(APPS)) document.getElementById(id).classList.toggle('hidden', name !== k);
  document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.app === name));
  try { localStorage.setItem('app', name); } catch {}
  scrollTo(0, 0);
  if (name === 'proj') renderHome();
  dispatchEvent(new CustomEvent('app-switch', {detail: name}));
}
document.addEventListener('click', e => { const b = e.target.closest('.tabs button'); if (b) switchApp(b.dataset.app); });
window.switchApp = switchApp;
// Used by the property dashboard and vendor pages to open a project.
window.ProjApp = {open: id => openProject(id)};

/* ---------- start ---------- */
show('home');
let start = 'insp';
try { start = localStorage.getItem('app') || 'insp'; } catch {}
switchApp(location.hash.length > 1 ? 'insp' : start);
}
