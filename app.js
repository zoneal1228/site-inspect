// McKinley Facilities — photo + dictated notes for property inspections, with GPS street addresses.
// All data lives in this device's IndexedDB. No server of our own.
'use strict';
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const fmtTime = t => new Date(t).toLocaleString([], {month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit'});
const fmtDate = t => new Date(t).toLocaleDateString([], {month:'short', day:'numeric', year:'numeric'});

/* ---------- storage (IndexedDB) ---------- */
let dbp;
function db() {
  return dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('site-inspect', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('insp', {keyPath: 'id'});
      d.createObjectStore('items', {keyPath: 'id'}).createIndex('insp', 'inspId');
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
const SYNCED = ['insp', 'items'];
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
const itemsOf = inspId => tx('items', 'readonly', s => s.index('insp').getAll(inspId));
navigator.storage?.persist?.().catch(() => {});

/* ---------- location ---------- */
let lastFix = null; // {lat, lon, acc, t}
function locate() {
  if (lastFix && Date.now() - lastFix.t < 20000) return Promise.resolve(lastFix);
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('Location not supported'));
    navigator.geolocation.getCurrentPosition(
      p => { lastFix = {lat: p.coords.latitude, lon: p.coords.longitude, acc: Math.round(p.coords.accuracy), t: Date.now()}; res(lastFix); },
      e => rej(new Error(e.code === 1 ? 'Location permission denied' : e.code === 3 ? 'Location timed out' : 'Location unavailable')),
      {enableHighAccuracy: true, timeout: 20000, maximumAge: 15000}
    );
  });
}

// Reverse geocoding through OpenStreetMap Nominatim (free; max 1 request/second).
const geoCache = new Map();
let geoQueue = Promise.resolve();
function reverseGeocode(lat, lon) {
  const key = lat.toFixed(4) + ',' + lon.toFixed(4); // ~11 m buckets
  if (geoCache.has(key)) return Promise.resolve(geoCache.get(key));
  const job = geoQueue.then(async () => {
    const u = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lon}`;
    const r = await fetch(u, {headers: {'Accept-Language': 'en-US'}});
    if (!r.ok) throw new Error('Address lookup failed');
    const j = await r.json();
    const a = j.address || {};
    const street = [a.house_number, a.road].filter(Boolean).join(' ');
    const city = a.city || a.town || a.village || a.hamlet || a.suburb || a.county || '';
    const tail = [a.state, a.postcode].filter(Boolean).join(' ');
    const addr = [street || a.amenity || a.building, city, tail].filter(Boolean).join(', ') || j.display_name || '';
    if (!addr) throw new Error('No address found');
    geoCache.set(key, addr);
    return addr;
  });
  geoQueue = job.catch(() => {}).then(() => new Promise(r => setTimeout(r, 1100)));
  return job;
}

/* ---------- images ---------- */
async function shrink(file, max = 1800) {
  let bmp;
  try { bmp = await createImageBitmap(file, {imageOrientation: 'from-image'}); }
  catch { bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); }); }
  const w = bmp.width, h = bmp.height, k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
}

function wrap(ctx, text, maxW) {
  const lines = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const w of para.split(' ')) {
      const t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
    }
    lines.push(line);
  }
  return lines;
}

// Burn address, unit, time and note into a copy of the photo for sharing.
const logoImg = new Image(); logoImg.src = 'logo-white.png';
const photosOf = it => [it.photo, ...(it.more || [])];
async function stamped(it, insp, blob = it.photo, part = '') {
  const bmp = await createImageBitmap(blob);
  const W = bmp.width, pad = Math.round(W * 0.025), fs = Math.max(18, Math.round(W * 0.03));
  const c = document.createElement('canvas'), x = c.getContext('2d');
  x.font = `600 ${fs}px -apple-system, Helvetica, Arial, sans-serif`;
  const head = [it.address || coordText(it) || 'No location', [it.unit, fmtTime(it.created), part].filter(Boolean).join(' · ')];
  x.font = `400 ${fs}px -apple-system, Helvetica, Arial, sans-serif`;
  const noteLines = it.note ? wrap(x, it.note, W - pad * 2).slice(0, 6) : [];
  const fl = catsOf(it);
  const lh = Math.round(fs * 1.3), band = pad * 2 + lh * (head.length + noteLines.length + (fl.length ? 1 : 0) + (logoImg.naturalWidth ? 1 : 0));
  c.width = W; c.height = bmp.height + band;
  x.drawImage(bmp, 0, 0);
  x.fillStyle = '#4e6f92'; x.fillRect(0, bmp.height, W, band);
  x.fillStyle = '#fff'; x.textBaseline = 'top';
  let y = bmp.height + pad;
  if (fl.length) {
    x.font = `800 ${fs}px -apple-system, Helvetica, Arial, sans-serif`;
    let fx = pad;
    for (const f of fl) {
      const t = f.label.toUpperCase(), w = x.measureText(t).width + fs * 0.8;
      x.fillStyle = f.color; x.fillRect(fx, y - fs * 0.12, w, fs * 1.2);
      x.fillStyle = '#fff'; x.fillText(t, fx + fs * 0.4, y); fx += w + fs * 0.4;
    }
    y += lh;
  }
  x.font = `700 ${fs}px -apple-system, Helvetica, Arial, sans-serif`;
  x.fillText(head[0], pad, y, W - pad * 2); y += lh;
  x.font = `400 ${fs}px -apple-system, Helvetica, Arial, sans-serif`;
  x.fillStyle = '#d3deea'; x.fillText(head[1] + ' · ' + siteOf(it, insp), pad, y, W - pad * 2); y += lh;
  x.fillStyle = '#fff';
  for (const l of noteLines) { x.fillText(l, pad, y, W - pad * 2); y += lh; }
  if (logoImg.naturalWidth) { const h = fs * 0.95; x.drawImage(logoImg, W - pad - logoImg.naturalWidth * h / logoImg.naturalHeight, y + (lh - h) / 2, logoImg.naturalWidth * h / logoImg.naturalHeight, h); }
  return new Promise(res => c.toBlob(res, 'image/jpeg', 0.85));
}
const FLAGS = [{k: 'life', label: 'Life Safety', color: '#c4161c'}, {k: 'vendor', label: 'Vendor Needed', color: '#1f5fbf'}];
const flagsOf = it => FLAGS.filter(f => it.flags?.includes(f.k));
// An issue with neither flag is a Standard issue.
const STD = {k: 'std', label: 'Standard', color: '#6b6761'};
const CATS = [...FLAGS, STD];
const catsOf = it => flagsOf(it).length ? flagsOf(it) : [STD];
// Open / Fixed work like categories in the filter chips.
const STATUSF = [{k: 'open', label: 'Open', color: '#ef6c49'}, {k: 'fixed', label: 'Fixed', color: '#5f8a55'}];
const FDEFS = [...STATUSF, ...CATS];
const inCat = (it, k) => k === 'open' ? !it.fixed : k === 'fixed' ? !!it.fixed : k === 'std' ? !flagsOf(it).length : !!it.flags?.includes(k);
const afterOf = it => it.after || [];
const mdy = t => new Date(t).toLocaleDateString([], {month: 'short', day: 'numeric'});
const vendorMap = async () => new Map((await (window.Vendors?.all() || [])).map(v => [v.id, v]));
/* ---------- McKinley properties ---------- */
const PROPS = window.MCK_PROPS || [];
const propByName = new Map(PROPS.map(p => [p.name.toLowerCase(), p]));
const propOf = name => propByName.get(String(name || '').trim().toLowerCase());
function meters(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180, dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
// Properties within `radius` meters, nearest first. Communities sharing a leasing office share coordinates.
const nearby = (lat, lon, radius) => PROPS.map(p => ({...p, d: meters(lat, lon, p.lat, p.lon)})).filter(p => p.d <= radius).sort((a, b) => a.d - b.d);
const fmtDist = m => m < 160 ? Math.round(m * 3.281) + ' ft' : (m / 1609).toFixed(1) + ' mi';
const chipsHtml = (list, label) => list.length ? `<span class="hint" style="margin:0">${label}</span>` + list.map(p => `<button type="button" data-name="${esc(p.name)}">${esc(p.name)} <small>${fmtDist(p.d)}</small></button>`).join('') : '';

const TITLE_PRESETS = ['Fireplace inspection', 'Annual unit inspection', 'Move-out inspection', 'Life safety inspection', 'Exterior & grounds', 'Pool & amenities'];
const fullName = insp => insp.title ? `${insp.name} — ${insp.title}` : insp.name;
const fileSafe = s => s.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '');
function recentTitles() { try { return JSON.parse(localStorage.getItem('titles') || '[]'); } catch { return []; } }
function rememberTitle(t) { if (!t) return; try { localStorage.setItem('titles', JSON.stringify([t, ...recentTitles().filter(x => x.toLowerCase() !== t.toLowerCase())].slice(0, 12))); } catch {} }

const siteOf = (it, insp) => it.site || insp?.name || '';
const coordText = it => it.lat != null ? `${it.lat.toFixed(5)}, ${it.lon.toFixed(5)}` : '';

/* ---------- UI helpers ---------- */
const ic = n => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
window.appToast = (...a) => toast(...a);
function toast(msg, ms = 2600, action) {
  document.querySelectorAll('.toast').forEach(x => x.remove());  // one message at a time
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  if (action) {
    const b = document.createElement('button'); b.textContent = action.label;
    b.onclick = () => { t.remove(); action.run(); }; t.appendChild(b);
  }
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
function ask(text, {input = null, ok = 'OK'} = {}) {
  const d = $('askDlg'), inp = $('askInput');
  $('askText').textContent = text; $('askYes').textContent = ok; $('askYes').className = /^(Delete|Remove)/.test(ok) ? 'danger' : 'primary';
  inp.classList.toggle('hidden', input === null); inp.value = input ?? '';
  d.returnValue = ''; d.showModal(); if (input !== null) inp.focus();
  return new Promise(res => d.addEventListener('close', () => res(d.returnValue === 'yes' ? (input !== null ? inp.value.trim() : true) : null), {once: true}));
}

/* ---------- state + views ---------- */
let cur = null;            // current inspection
const urls = new Map();    // item id -> object URL
let curSites = [];         // site names in the open inspection, in walk order
let filter = '';          // '' = all, or a flag key
let selecting = false;     // home screen: picking inspections to delete or combine
const selected = new Set();

function show(view) {
  $('home').classList.toggle('hidden', view !== 'home');
  $('detail').classList.toggle('hidden', view !== 'detail');
  $('back').classList.toggle('hidden', view === 'home');
  $('menuBtn').classList.toggle('hidden', view === 'home');
  $('weekBtn').classList.toggle('hidden', view !== 'home');
  $('combineBtn').classList.add('hidden');
  $('selBar').classList.add('hidden'); $('fab').classList.remove('hidden');
  $('fab').disabled = false;
  $('fab').innerHTML = view === 'home' ? ic('plus') + 'New inspection' : ic('camera') + 'Add photo';
  $('title').textContent = view === 'home' ? '' : cur.name;
  $('title').classList.toggle('hidden', view === 'home');
  $('logo').classList.toggle('hidden', view !== 'home');
}

let iq = '';                 // home search
let homeUrls = [];
async function renderHome() {
  cur = null; show('home'); history.replaceState(null, '', location.pathname);
  let list = (await all('insp')).sort((a, b) => b.created - a.created);
  const items = await all('items');
  homeUrls.forEach(u => URL.revokeObjectURL(u)); homeUrls = [];
  const openCount = id => items.filter(i => i.inspId === id && !i.fixed).length;
  const fixedCount = id => items.filter(i => i.inspId === id && i.fixed).length;
  // Search: inspections whose name, title or inspector match, then matching issues anywhere.
  const q = iq.toLowerCase();
  let hits = [];
  if (q) {
    const im = new Map(list.map(i => [i.id, i]));
    hits = items.filter(it => im.has(it.inspId) && [it.note, it.unit, it.address, siteOf(it, im.get(it.inspId)), it.fixedNote].join(' ').toLowerCase().includes(q))
      .sort((a, b) => b.created - a.created).slice(0, 80).map(it => ({it, insp: im.get(it.inspId)}));
    list = list.filter(i => [i.name, i.title, i.inspector].join(' ').toLowerCase().includes(q));
  }
  showBackupInfo(list.length);
  const count = id => items.filter(i => i.inspId === id).length;
  const siteCount = i => new Set(items.filter(x => x.inspId === i.id).map(x => siteOf(x, i))).size;
  const coverOf = i => propOf(i.name) || propOf(items.find(x => x.inspId === i.id && propOf(x.site))?.site);
  if (!list.length) selecting = false;
  $('combineBtn').classList.toggle('hidden', !list.length);
  $('combineBtn').textContent = selecting ? 'Cancel' : 'Select';
  $('fab').classList.toggle('hidden', selecting);
  $('selBar').classList.toggle('hidden', !selecting);
  if (selecting) {
    $('selDel').textContent = selected.size ? `Delete ${selected.size}` : 'Delete';
    $('selDel').disabled = !selected.size;
    $('selComb').textContent = selected.size > 1 ? `Combine ${selected.size}` : 'Combine';
    $('selComb').disabled = selected.size < 2;
  }
  $('inspList').innerHTML = (selecting ? `<p class="hint" style="margin:0 0 12px">Tap inspections to select them, then Delete or Combine.</p>` : '') + (list.length ? list.map(i => `
    <div class="sw" data-id="${esc(i.id)}">${selecting ? '' : `<div class="sw-acts" aria-hidden="true"><button class="pdf" data-sw="pdf" tabindex="-1">${ic('doc')}Share PDF</button><button class="del" data-sw="del" tabindex="-1">${ic('trash')}Delete</button></div>`}
    <button class="card insp${selected.has(i.id) ? ' sel' : ''}" data-id="${esc(i.id)}"${selecting ? ` aria-pressed="${selected.has(i.id)}"` : ''}>
      ${selecting ? `<span class="check">${selected.has(i.id) ? ic('check') : ''}</span>` : ''}
      ${coverOf(i)?.img ? `<img class="cover" src="${esc(coverOf(i).img)}" alt="" loading="lazy" onerror="this.remove()">` : ''}
      <span><b>${esc(i.name)}</b>${i.title ? `<span class="ttl">${esc(i.title)}</span>` : ''}<small>${esc(fmtDate(i.created))}${i.inspector ? ' · ' + esc(i.inspector) : ''}${siteCount(i) > 1 ? ' · ' + siteCount(i) + ' sites' : ''}${fixedCount(i.id) ? ` · ${fixedCount(i.id)} of ${count(i.id)} fixed` : ''}</small></span>
      <span class="n">${count(i.id)}</span>${selecting ? '' : ic('chev-r').replace('class="ic"', 'class="ic chev"')}
    </button></div>`).join('')
    : q ? (hits.length ? '' : '<div class="empty">Nothing matches.</div>') : `<div class="empty"><div class="eic">${ic('building')}</div><p>No inspections yet</p><p>Tap <b>New inspection</b> to start a walk.</p></div>`)
    + (hits.length ? `<h3 class="sec-h">Issues (${hits.length})</h3><div class="card plist">${hits.map(({it, insp}) => {
      const u = it.photo ? URL.createObjectURL(it.photo) : ''; if (u) homeUrls.push(u);
      return `<button class="prow" data-insp="${esc(insp.id)}" data-item="${esc(it.id)}">${u ? `<img src="${u}" alt="">` : ''}<span><b>${esc(it.note || 'No notes')}</b><small>${it.fixed ? '<em style="color:var(--ok);font-style:normal;font-weight:700">Fixed</em> · ' : ''}${esc(siteOf(it, insp))}${it.unit ? ' · ' + esc(it.unit) : ''} · ${esc(fmtDate(it.created))}</small></span></button>`;
    }).join('')}</div>` : '');
}
$('inspSearch').addEventListener('input', e => { iq = e.target.value.trim(); renderHome(); });

async function openInsp(id, itemId) {
  cur = await get('insp', id);
  if (!cur) return renderHome();
  filter = '';
  show('detail');
  history.replaceState(null, '', '#' + id);
  await renderItems();
  if (itemId) {
    const el = document.querySelector(`#itemList .item[data-id="${CSS.escape(itemId)}"]`);
    if (el) { el.scrollIntoView({block: 'center'}); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1700); }
  } else scrollTo(0, 0);
}
// Used by search, the property dashboard and vendor pages.
window.InspApp = {open: (id, itemId) => openInsp(id, itemId), save: async rec => { await put('insp', rec); if (cur?.id === rec.id) cur = rec; }};
// Projects this inspection is linked to (see Links in more.js).
async function renderLinks() {
  if (!cur || !window.Links) return;
  const list = await window.Links.projectsOf(cur);
  $('links').innerHTML = `<div class="lkbox">${list.length ? `<div class="lkh">Linked projects</div>` : ''}${window.Links.chips(list, 'proj', list.length ? 'Change' : 'Link to project')}</div>`;
}
$('links').addEventListener('click', e => {
  const p = e.target.closest('[data-lk-proj]');
  if (p) { window.switchApp?.('proj'); return window.ProjApp?.open(p.dataset.lkProj); }
  if (e.target.closest('[data-lk-add]')) window.Links.pickForInsp(cur);
});
$('mLink').addEventListener('click', () => { $('menuDlg').close(); window.Links.pickForInsp(cur); });
addEventListener('links-changed', async () => { if (cur) { cur = await get('insp', cur.id) || cur; renderLinks(); } });

// Items grouped by site, sites in the order they were first visited, items by time.
function groupBySite(items) {
  const m = new Map();
  for (const it of items) { const k = siteOf(it, cur); if (!m.has(k)) m.set(k, []); m.get(k).push(it); }
  return [...m].map(([site, items]) => ({site, items}));
}

async function renderItems() {
  const allItems = await sortedItems();
  for (const u of urls.values()) [].concat(u).forEach(x => URL.revokeObjectURL(x));
  urls.clear();
  curSites = groupBySite(allItems).map(g => g.site);
  const num = new Map(allItems.map((it, i) => [it.id, i + 1]));
  const counts = Object.fromEntries(FDEFS.map(f => [f.k, allItems.filter(it => inCat(it, f.k)).length]));
  if (filter && !counts[filter]) filter = '';
  const fLabel = FDEFS.find(f => f.k === filter)?.label;
  const showF = FLAGS.some(f => counts[f.k]) || counts.fixed;
  $('filters').innerHTML = showF ? [`<button data-f="" aria-pressed="${!filter}">All ${allItems.length}</button>`,
    ...FDEFS.filter(f => counts[f.k] && (f.k !== 'open' || counts.fixed)).map(f => `<button data-f="${f.k}" aria-pressed="${filter === f.k}">${f.label} ${counts[f.k]}</button>`)].join('') : '';
  const vmap = await vendorMap();
  const items = filter ? allItems.filter(it => inCat(it, filter)) : allItems;
  const groups = groupBySite(items);
  $('rTitle').textContent = cur.name + (fLabel ? ' — ' + fLabel : '');
  $('rSub').textContent = cur.title || '';
  $('inspSub').innerHTML = `<b>${esc(cur.title || 'No title')}</b><span>${esc(fmtDate(cur.created))}${cur.inspector ? ' · ' + esc(cur.inspector) : ''}</span>`
    + (allItems.length ? `<div class="prog" role="progressbar" aria-valuemin="0" aria-valuemax="${allItems.length}" aria-valuenow="${counts.fixed}"><i style="width:${Math.round(counts.fixed / allItems.length * 100)}%"></i></div><span class="progt">${counts.fixed} of ${allItems.length} fixed</span>` : '');
  $('inspSub').querySelector('b').style.color = cur.title ? '' : 'var(--mute)';
  renderLinks();
  $('rMeta').textContent = `${fmtDate(cur.created)}${cur.inspector ? ' · Inspector: ' + cur.inspector : ''}${groups.length > 1 ? ' · ' + groups.length + ' sites' : ''} · ${items.length} item${items.length === 1 ? '' : 's'}`
    + CATS.filter(f => counts[f.k]).map(f => ` · ${counts[f.k]} ${f.label}`).join('') + (counts.fixed ? ` · ${counts.fixed} fixed` : '');
  let n;
  const multi = curSites.length > 1;
  $('itemList').innerHTML = items.length ? groups.map(g => (multi ? `<h2 class="site-h"><span>${esc(g.site)} <small>${g.items.length} item${g.items.length === 1 ? '' : 's'}</small>${propOf(g.site) ? `<span class="site-addr">${esc(propOf(g.site).address)}</span>` : ''}</span></h2>` : '') + g.items.map(it => {
    n = num.get(it.id) - 1;
    const nb = photosOf(it).length, aft = afterOf(it);
    const allPh = [...photosOf(it), ...aft].map(p => URL.createObjectURL(p)); urls.set(it.id, allPh);
    const ph = allPh.slice(0, nb), v = vmap.get(it.vendorId);
    const addr = it.address
      ? `<div class="addr">${esc(it.address)}</div>`
      : `<div class="addr pending">${it.lat != null ? 'Address pending · ' + esc(coordText(it)) : 'No location'}</div>`;
    return `<div class="card item${it.fixed ? ' fixed' : it.flags?.includes('life') ? ' life' : ''}" data-id="${esc(it.id)}">
      <div>
        <div class="lead"><img class="main" src="${ph[0]}" alt="Photo ${n + 1}" loading="lazy" data-view="0">${aft.length ? '<span class="tagpic">BEFORE</span>' : ''}</div>
        ${ph.length > 1 ? `<div class="thumbs">${ph.slice(1).map((s, i) => i < 2 || ph.length === 4 ? `<img src="${s}" alt="Photo ${n + 1}, ${i + 2}" data-view="${i + 1}">` : '').join('')}${ph.length > 4 ? `<span class="more" data-view="3">+${ph.length - 3}</span>` : ''}</div>` : ''}
        ${aft.length ? `<div class="after"><img src="${allPh[nb]}" alt="After photo" data-view="${nb}"><span class="tagpic">AFTER${aft.length > 1 ? ' · ' + aft.length : ''}</span></div>` : ''}
      </div>
      <div>
        ${addr}
        <div class="meta">${it.unit ? `<span class="unit">${esc(it.unit)}</span>` : ''}#${n + 1} · ${esc(fmtTime(it.created))}${it.acc ? ` · ±${it.acc} m` : ''}</div>
        ${it.fixed ? `<span class="badge fixed">Fixed ${esc(mdy(it.fixed))}</span>` : ''}${catsOf(it).map(f => `<span class="badge ${f.k}">${f.label}</span>`).join('')}
        <div class="note">${esc(it.note) || '<span class="meta">No notes</span>'}</div>
        ${it.fixed && it.fixedNote ? `<div class="fixnote"><b>Fixed:</b> ${esc(it.fixedNote)}</div>` : ''}
        ${v ? window.Vendors.chip(v) : ''}
        </div>
      <div class="actions"><button data-act="edit">${ic('pencil')}Edit</button><button data-act="fix">${ic('check')}${it.fixed ? 'Fixed' : 'Mark fixed'}</button><button data-act="del">${ic('trash')}Delete</button></div>
    </div>`;
  }).join('')).join('')
    : `<div class="empty"><div class="eic">${ic('camera')}</div><p>No photos yet</p><p>Tap <b>Add photo</b>, snap the issue, then dictate what's wrong.</p></div>`;
  renderChecks();
  renderEarlier();
}

// Issues still open from earlier inspections at the same properties, so nothing gets forgotten.
let earlierUrls = [];
async function renderEarlier() {
  earlierUrls.forEach(u => URL.revokeObjectURL(u)); earlierUrls = [];
  const here = cur; if (!here) return;
  const im = new Map((await all('insp')).map(i => [i.id, i]));
  const sites = new Set([here.name, ...curSites].map(x => x.toLowerCase()));
  const list = (await all('items')).filter(it => it.inspId !== here.id && !it.fixed && im.has(it.inspId) && sites.has(siteOf(it, im.get(it.inspId)).toLowerCase()))
    .sort((a, b) => (b.flags?.includes('life') - a.flags?.includes('life')) || a.created - b.created);
  if (cur !== here) return;
  const wasOpen = $('earlier').querySelector('details')?.open;
  $('earlier').innerHTML = list.length ? `<details class="card earlier"${wasOpen ? ' open' : ''}><summary>${ic('archive')}Still open from earlier (${list.length})</summary>
    <p class="hint">Open issues from past inspections at ${sites.size > 1 ? 'these properties' : 'this property'}. Tap one to see it, or mark it fixed.</p>
    ${list.map(it => { const insp = im.get(it.inspId), u = it.photo ? URL.createObjectURL(it.photo) : ''; if (u) earlierUrls.push(u);
      return `<div class="erow" data-insp="${esc(insp.id)}" data-item="${esc(it.id)}" role="button" tabindex="0">${u ? `<img src="${u}" alt="">` : ''}<span class="et"><b>${esc(it.note || 'No notes')}</b><small>${it.flags?.includes('life') ? '<em class="bad">Life Safety</em> · ' : ''}${it.unit ? esc(it.unit) + ' · ' : ''}${esc(fmtDate(it.created))}${insp.title ? ' · ' + esc(insp.title) : ''}</small></span><button type="button" data-fix="${esc(it.id)}">Mark fixed</button></div>`; }).join('')}
  </details>` : '';
}
$('earlier').addEventListener('click', e => {
  const f = e.target.closest('[data-fix]'); if (f) return openFix(f.dataset.fix);
  const r = e.target.closest('.erow'); if (r) openInsp(r.dataset.insp, r.dataset.item);
});

/* ---------- new inspection ---------- */
$('fab').addEventListener('click', () => {
  if (!cur) {
    $('newName').value = ''; $('newInspector').value = localStorage.getItem('inspector') || '';
    openTitleFields('');
    $('newHead').textContent = 'New inspection'; $('newSave').textContent = 'Start'; delete $('newDlg').dataset.edit;
    $('propList').innerHTML = PROPS.map(p => `<option value="${esc(p.name)}">${esc(p.address)}</option>`).join('');
    $('newNear').innerHTML = PROPS.length ? '<span class="hint" style="margin:0">Finding nearby properties…</span>' : '';
    $('newDlg').showModal();
    locPromise = locate();
    locPromise.then(f => {
      if (!$('newDlg').open) return;
      const near = nearby(f.lat, f.lon, 1500).slice(0, 4);
      if (near.length && !$('newName').value) $('newName').value = near[0].name;
      $('newNear').innerHTML = chipsHtml(near, 'Nearby:') || '<span class="hint" style="margin:0">No McKinley property nearby. Type a name.</span>';
    }, () => { $('newNear').innerHTML = ''; });
    return;
  }
  ckPhoto = null;
  locPromise = locate(); locPromise.catch(() => {}); // start GPS while the camera opens
  $('cam').value = ''; $('cam').click();
});
$('newCancel').addEventListener('click', () => $('newDlg').close());
function openTitleFields(value) {
  $('newTitle').value = value;
  const opts = [...new Set([...recentTitles(), ...TITLE_PRESETS])];
  $('titleList').innerHTML = opts.map(t => `<option value="${esc(t)}">`).join('');
  $('titleChips').innerHTML = opts.slice(0, 4).map(t => `<button type="button" data-title="${esc(t)}">${esc(t)}</button>`).join('');
}
$('titleChips').addEventListener('click', e => { const b = e.target.closest('[data-title]'); if (b) $('newTitle').value = b.dataset.title; });
$('newNear').addEventListener('click', e => { const b = e.target.closest('[data-name]'); if (b) $('newName').value = b.dataset.name; });
$('siteNear').addEventListener('click', e => {
  const b = e.target.closest('[data-name]'); if (!b) return;
  $('site').value = b.dataset.name; $('site').dataset.touched = '1'; $('siteNear').innerHTML = '';
});
$('site').addEventListener('input', e => { e.target.dataset.touched = '1'; });

// After a GPS fix: file the photo under the nearest McKinley property, or offer it.
function suggestSite(it, f) {
  if (editing !== it) return;
  const near = nearby(f.lat, f.lon, 400).slice(0, 4), el = $('site');
  if (!near.length) { $('siteNear').innerHTML = ''; return; }
  const current = el.value.trim();
  const others = near.filter(p => p.name.toLowerCase() !== current.toLowerCase());
  if (others.length === near.length && !propOf(current) && !el.dataset.touched) {
    el.value = near[0].name;  // site wasn't a McKinley property yet: use the nearest one
    $('siteNear').innerHTML = chipsHtml(near.slice(1), 'Also nearby:');
  } else {
    $('siteNear').innerHTML = chipsHtml(others, others.length === near.length ? 'You\'re near:' : 'Also here:');
  }
}
$('newForm').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('newName').value.trim(); if (!name) return;
  const inspector = $('newInspector').value.trim(), title = $('newTitle').value.trim();
  try { localStorage.setItem('inspector', inspector); } catch {}
  rememberTitle(title);
  if ($('newDlg').dataset.edit) {  // editing the open inspection
    const old = cur.name;
    if (name !== old) {  // photos filed under the old name follow the rename
      for (const it of await itemsOf(cur.id)) if (it.site === old) { it.site = name; await put('items', it); }
      try { if (localStorage.getItem('site:' + cur.id) === old) localStorage.setItem('site:' + cur.id, name); } catch {}
    }
    Object.assign(cur, {name, title, inspector}); await put('insp', cur);
    $('newDlg').close(); $('title').textContent = name; renderItems(); return;
  }
  const insp = {id: uid(), name, title, inspector, created: Date.now()};
  await put('insp', insp);
  $('newDlg').close();
  openInsp(insp.id);
});

/* ---------- photo editor ---------- */
let locPromise = null, editing = null, pendingPhotos = [];
let edPhotos = [], edSel = 0, edUrls = [];   // photos of the issue being edited

function drawStrip() {
  edUrls.forEach(u => URL.revokeObjectURL(u));
  edUrls = edPhotos.map(p => URL.createObjectURL(p));
  edSel = Math.min(edSel, edPhotos.length - 1);
  $('prev').src = edUrls[edSel];
  $('strip').innerHTML = edUrls.map((u, i) => `<div class="th${i === edSel ? ' on' : ''}"><img src="${u}" alt="Photo ${i + 1}" data-i="${i}">${edPhotos.length > 1 ? `<button type="button" data-rm="${i}" aria-label="Remove photo ${i + 1}">×</button>` : ''}</div>`).join('')
;
}
$('addMore').addEventListener('click', e => {
  const t = e.target.closest('[data-add]'); if (!t) return;
  if (t.dataset.add === 'mark') return markSelected();
  const i = $(t.dataset.add === 'cam' ? 'cam2' : 'lib2'); i.value = ''; i.click();
});
// Draw circles, arrows and notes on the selected photo (markup.js).
async function markSelected() {
  if (!window.Markup || !edPhotos[edSel]) return;
  const b = await window.Markup.edit(edPhotos[edSel]);
  if (b) { edPhotos[edSel] = b; drawStrip(); }
}
$('strip').addEventListener('click', async e => {
  const t = e.target;
  if (t.dataset.i) { edSel = +t.dataset.i; drawStrip(); }
  else if (t.dataset.rm) {
    if (!await ask('Remove this photo from the issue?', {ok: 'Remove'})) return;
    edPhotos.splice(+t.dataset.rm, 1); drawStrip();
  }
});
for (const id of ['cam2', 'lib2']) $(id).addEventListener('change', async e => {
  const files = [...e.target.files]; if (!files.length) return;
  for (const f of files) edPhotos.push(await shrink(f));
  edSel = edPhotos.length - 1; drawStrip();
});

$('cam').addEventListener('change', e => { const f = e.target.files[0]; if (f) newItem(f); });
$('lib').addEventListener('change', async e => {
  const files = [...e.target.files]; if (!files.length) return;
  locPromise = locate(); locPromise.catch(() => {});
  pendingPhotos = files.slice(1);
  newItem(files[0]);
});

const currentSite = () => localStorage.getItem('site:' + cur.id) || curSites[curSites.length - 1] || cur.name;

async function newItem(file) {
  const photo = await shrink(file);
  editing = {id: uid(), inspId: cur.id, created: Date.now(), photo, note: '', site: currentSite(), unit: localStorage.getItem('unit:' + cur.id) || '', address: '', lat: null, lon: null, acc: null, isNew: true};
  if (ckPhoto) { editing.ck = ckPhoto; editing.note = ckPhoto.t + ': '; ckPhoto = null; }
  openEditor();
  resolveLocation(editing);
}

function setLoc(state, text, sub = '') {
  $('loc').className = 'loc ' + state;
  $('locText').textContent = text;
  $('locText').className = 'addr' + (state === 'ok' ? '' : ' pending');
  $('locSub').textContent = sub;
  $('locRetry').classList.toggle('hidden', state !== 'bad');
}

async function resolveLocation(it, fresh = false) {
  setLoc('', 'Getting location…');
  try {
    if (fresh || !locPromise) { lastFix = null; locPromise = locate(); }
    const f = await locPromise;
    if (editing !== it) return;
    Object.assign(it, {lat: f.lat, lon: f.lon, acc: f.acc});
    if (it.isNew) suggestSite(it, f);
    setLoc('', 'Looking up address…', `${coordText(it)} · ±${f.acc} m`);
    try {
      const a = await reverseGeocode(f.lat, f.lon);
      if (editing !== it) return;
      it.address = a; delete it.addrSrc;
      if (!$('addrEdit').dataset.touched) $('addrEdit').value = a;
      setLoc('ok', a, `GPS ±${f.acc} m`);
    } catch {
      if (editing !== it) return;
      const p = nearby(it.lat, it.lon, 300)[0];
      if (p) {  // offline: use the property's address until the street lookup can run
        it.address = p.address; it.addrSrc = 'property';
        if (!$('addrEdit').dataset.touched) $('addrEdit').value = p.address;
        setLoc('ok', p.address, 'Property address · exact street address will fill in when online');
      } else setLoc('bad', 'Address lookup failed — saved GPS, will retry later', coordText(it));
    }
  } catch (err) {
    if (editing !== it) return;
    setLoc('bad', err.message, err.message.includes('denied') ? 'Settings › Privacy › Location Services › Safari Websites › While Using' : '');
  }
}
$('locRetry').addEventListener('click', () => editing && resolveLocation(editing, true));

function openEditor() {
  const it = editing;
  edPhotos = photosOf(it); edSel = 0; drawStrip();
  $('note').value = it.note; $('unit').value = it.unit;
  for (const b of document.querySelectorAll('.flag')) b.setAttribute('aria-pressed', String(!!it.flags?.includes(b.dataset.flag)));
  $('site').value = siteOf(it, cur);
  $('siteList').innerHTML = [...new Set([...curSites, ...PROPS.map(p => p.name)])].map(x => `<option value="${esc(x)}">`).join('');
  $('siteNear').innerHTML = ''; delete $('site').dataset.touched;
  $('addrEdit').value = it.address; delete $('addrEdit').dataset.touched;
  if (!it.isNew) {
    if (it.address) setLoc('ok', it.address, it.acc ? `GPS ±${it.acc} m` : '');
    else if (it.lat != null) setLoc('bad', 'Address pending', coordText(it));
    else setLoc('bad', 'No location saved');
  }
  $('itemSave').textContent = pendingPhotos.length ? `Save & next (${pendingPhotos.length})` : 'Save';
  $('vendSel').innerHTML = '<option value="">None</option>';
  window.Vendors?.options(it.vendorId).then(h => { if (editing === it) $('vendSel').innerHTML = h; });
  showVendRow();
  $('itemDlg').showModal();
}
// The vendor picker shows when the issue is marked Vendor Needed.
const showVendRow = () => $('vendRow').classList.toggle('hidden', document.querySelector('.flag.vendor').getAttribute('aria-pressed') !== 'true');
for (const b of document.querySelectorAll('.flag')) b.addEventListener('click', () => { b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); showVendRow(); });
$('filters').addEventListener('click', e => { const b = e.target.closest('button[data-f]'); if (b) { filter = b.dataset.f; renderItems(); } });
$('addrEdit').addEventListener('input', e => { e.target.dataset.touched = '1'; });

function closeEditor() {
  stopMic();
  edUrls.forEach(u => URL.revokeObjectURL(u)); edUrls = []; edPhotos = [];
  $('itemDlg').close();
  editing = null;
}
$('itemCancel').addEventListener('click', () => { pendingPhotos = []; closeEditor(); if ($('ckDlg').open) drawCheck(); });
$('itemForm').addEventListener('submit', async e => {
  e.preventDefault();
  const it = editing; if (!it) return;
  [it.photo, ...it.more] = edPhotos;
  it.note = $('note').value.trim();
  it.unit = $('unit').value.trim();
  it.flags = [...document.querySelectorAll('.flag[aria-pressed=true]')].map(b => b.dataset.flag);
  it.vendorId = it.flags.includes('vendor') ? $('vendSel').value : '';
  if (!it.vendorId) delete it.vendorId;
  it.site = $('site').value.trim() || cur.name;
  if (it.isNew) try { localStorage.setItem('site:' + cur.id, it.site); } catch {}
  const typed = $('addrEdit').value.trim();
  if ($('addrEdit').dataset.touched || !it.address) it.address = typed;
  it.manualAddr = !!$('addrEdit').dataset.touched;
  try { localStorage.setItem('unit:' + cur.id, it.unit); } catch {}
  const {isNew, ck, ...rec} = it;
  await put('items', rec);
  closeEditor();
  if (ck) await linkCheck(ck, rec.id);
  await renderItems();
  if (isNew) window.scrollTo({top: document.body.scrollHeight, behavior: 'smooth'});
  if (pendingPhotos.length) newItem(pendingPhotos.shift());
});

/* ---------- item actions ---------- */
$('itemList').addEventListener('click', async e => {
  const v = e.target.closest('[data-view]');
  if (v) return openViewer(urls.get(v.closest('.item').dataset.id), +v.dataset.view);
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const id = b.closest('.item').dataset.id;
  const it = await get('items', id); if (!it) return;
  if (b.dataset.act === 'del') {
    if (await ask('Delete this issue, its photos and notes?', {ok: 'Delete'})) {
      await del('items', id); renderItems();
      toast('Issue deleted', 8000, {label: 'Undo', run: async () => { await put('items', it); if (cur?.id === it.inspId) renderItems(); }});
    }
  } else if (b.dataset.act === 'fix') openFix(id);
  else { editing = it; openEditor(); }
});

/* ---------- mark fixed (before and after) ---------- */
let fixing = null, fixPhotos = [], fixUrls = [];
async function openFix(id) {
  const it = await get('items', id); if (!it) return;
  fixing = it; fixPhotos = [...afterOf(it)];
  $('fixH').textContent = it.fixed ? 'Fixed' : 'Mark fixed';
  $('fixSave').textContent = it.fixed ? 'Save' : 'Mark fixed';
  $('fixReopen').classList.toggle('hidden', !it.fixed);
  $('fixInfo').textContent = [it.note && (it.note.length > 90 ? it.note.slice(0, 89) + '…' : it.note), it.fixed && 'Fixed ' + fmtDate(it.fixed)].filter(Boolean).join(' · ');
  $('fixNote').value = it.fixedNote || '';
  drawFix(); $('fixDlg').showModal();
}
function drawFix() {
  fixUrls.forEach(u => URL.revokeObjectURL(u));
  fixUrls = [fixing.photo, ...fixPhotos].map(b => b ? URL.createObjectURL(b) : '');
  $('fixBefore').src = fixUrls[0];
  if (fixPhotos.length) $('fixAfter').src = fixUrls[1]; else $('fixAfter').removeAttribute('src');
  $('fixAfterFig').classList.toggle('empty-after', !fixPhotos.length);
  $('fixStrip').innerHTML = fixPhotos.map((b, i) => `<div class="th"><img src="${fixUrls[i + 1]}" alt="After photo ${i + 1}" data-i="${i}"><button type="button" data-rm="${i}" aria-label="Remove after photo ${i + 1}">×</button></div>`).join('');
  $('fixTip').classList.toggle('hidden', !fixPhotos.length || !window.Markup);
}
$('fixCam').onclick = () => { $('fixCamIn').value = ''; $('fixCamIn').click(); };
$('fixLib').onclick = () => { $('fixLibIn').value = ''; $('fixLibIn').click(); };
for (const id of ['fixCamIn', 'fixLibIn']) $(id).addEventListener('change', async e => {
  const files = [...e.target.files]; if (!files.length) return;
  $('fixSave').disabled = true;
  try { for (const f of files) fixPhotos.push(await shrink(f)); } catch (err) { toast('Could not read a photo: ' + err.message); }
  $('fixSave').disabled = false; drawFix();
});
$('fixStrip').addEventListener('click', async e => {
  const rm = e.target.dataset.rm, i = e.target.dataset.i;
  if (rm != null) { fixPhotos.splice(+rm, 1); drawFix(); }
  else if (i != null && window.Markup) { const b = await window.Markup.edit(fixPhotos[+i]); if (b) { fixPhotos[+i] = b; drawFix(); } }
});
function closeFix() { fixUrls.forEach(u => URL.revokeObjectURL(u)); fixUrls = []; fixing = null; $('fixDlg').close(); }
$('fixCancel').onclick = closeFix;
$('fixForm').addEventListener('submit', async e => {
  e.preventDefault();
  const it = fixing; if (!it) return;
  const was = it.fixed;
  it.fixed = it.fixed || Date.now(); it.after = fixPhotos; it.fixedNote = $('fixNote').value.trim();
  await put('items', it); closeFix();
  if (cur) await renderItems(); else renderHome();
  if (!was) toast('Marked fixed', 6000, {label: 'Undo', run: async () => { delete it.fixed; await put('items', it); if (cur) renderItems(); }});
});
$('fixReopen').onclick = async () => {
  const it = fixing; if (!it) return;
  const at = it.fixed; delete it.fixed;
  await put('items', it); closeFix();
  if (cur) await renderItems();
  toast('Issue reopened', 6000, {label: 'Undo', run: async () => { it.fixed = at; await put('items', it); if (cur) renderItems(); }});
};

function openViewer(srcs, start) {
  $('slides').innerHTML = srcs.map((s, i) => `<div><img src="${s}" alt="Photo ${i + 1} of ${srcs.length}"></div>`).join('');
  const count = () => { $('viewCount').textContent = srcs.length > 1 ? `${Math.round($('slides').scrollLeft / $('slides').clientWidth) + 1} of ${srcs.length}` : ''; };
  $('slides').onscroll = count;
  $('viewDlg').showModal();
  $('slides').children[start]?.scrollIntoView({inline: 'center'});
  count();
}
$('viewClose').addEventListener('click', () => $('viewDlg').close());
addEventListener('keydown', e => {
  if (!$('viewDlg').open || !/Arrow(Left|Right)/.test(e.key)) return;
  const s = $('slides'); s.scrollBy({left: (e.key === 'ArrowRight' ? 1 : -1) * s.clientWidth, behavior: 'smooth'});
});
$('inspList').addEventListener('click', async e => {
  const hit = e.target.closest('.prow'); if (hit) return openInsp(hit.dataset.insp, hit.dataset.item);
  const act = e.target.closest('[data-sw]');
  if (act) {
    const id = act.closest('.sw').dataset.id, insp = await get('insp', id);
    closeSwipe();
    if (!insp) return;
    if (act.dataset.sw === 'pdf') return sharePdf(insp, await itemsOf(id));
    await deleteInspections([insp]); renderHome();   // Undo is offered in the message at the bottom
    return;
  }
  const b = e.target.closest('.insp'); if (!b) return;
  if (swipes.swallow()) return;
  if (!selecting) return openInsp(b.dataset.id);
  const id = b.dataset.id;
  selected.has(id) ? selected.delete(id) : selected.add(id);
  renderHome();
});
$('combineBtn').addEventListener('click', () => { selecting = !selecting; selected.clear(); renderHome(); });

/* ---------- swipe left on an inspection: Share PDF / Delete (see swipe.js) ---------- */
const swipes = makeSwipeList($('inspList'), {enabled: () => !selecting});
const closeSwipe = () => swipes.close();
$('selComb').addEventListener('click', () => combine());
$('selDel').addEventListener('click', async () => {
  const list = (await all('insp')).filter(i => selected.has(i.id));
  if (!list.length) return;
  const n = list.length;
  if (!await ask(n === 1 ? `Delete "${list[0].name}" and all its photos?` : `Delete these ${n} inspections and all their photos?`, {ok: 'Delete'})) return;
  await deleteInspections(list);
  selecting = false; selected.clear();
  renderHome();
});

// Delete inspections with their photos; an Undo button puts them back for a few seconds.
async function deleteInspections(list) {
  const saved = [];
  for (const i of list) {
    const items = await itemsOf(i.id);
    saved.push({i, items});
    for (const it of items) await del('items', it.id);
    await del('insp', i.id);
  }
  toast(list.length === 1 ? `Deleted "${list[0].name}"` : `Deleted ${list.length} inspections`, 8000, {label: 'Undo', run: async () => {
    for (const {i, items} of saved) { await put('insp', i); for (const it of items) await put('items', it); }
    toast('Restored'); if (!cur) renderHome();
  }});
}

// Merge the selected inspections into one. Each photo keeps its original
// inspection's name as its site, so the report stays grouped by property.
async function combine() {
  const list = (await all('insp')).filter(i => selected.has(i.id)).sort((a, b) => a.created - b.created);
  if (list.length < 2) return;
  const name = await ask(`Combine ${list.length} inspections into one? Photos are moved into the new inspection and grouped by site; the separate inspections are removed.\n\nName for the combined inspection:`,
    {input: list.map(i => i.name).join(' + ').slice(0, 80), ok: 'Combine'});
  if (!name) return;
  const titles = [...new Set(list.map(i => i.title || ''))];
  const merged = {id: uid(), name, title: titles.length === 1 ? titles[0] : '', inspector: list.find(i => i.inspector)?.inspector || '', created: list[0].created};
  await put('insp', merged);
  for (const src of list) {
    for (const it of await itemsOf(src.id)) { it.site = siteOf(it, src); it.inspId = merged.id; await put('items', it); }
    await del('insp', src.id);
  }
  selecting = false; selected.clear();
  toast('Inspections combined');
  openInsp(merged.id);
}
$('back').addEventListener('click', () => { selecting = false; selected.clear(); renderHome(); });

/* ---------- dictation ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
if (!SR) { $('micBtn').classList.add('hidden'); $('micHint').textContent = 'Tip: tap the 🎤 on your keyboard to dictate.'; }
function stopMic() { if (rec) { try { rec.stop(); } catch {} } }
$('micBtn').addEventListener('click', () => {
  if (rec) return stopMic();
  const ta = $('note');
  const base = ta.value ? ta.value.replace(/\s*$/, ' ') : '';
  let finals = '';
  rec = new SR();
  rec.lang = navigator.language || 'en-US'; rec.continuous = true; rec.interimResults = true;
  rec.onresult = ev => {
    let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) finals += r[0].transcript.trim() + ' '; else interim += r[0].transcript;
    }
    let t = (base + finals + interim).replace(/\s+/g, ' ').trimStart();
    ta.value = t.charAt(0).toUpperCase() + t.slice(1);
  };
  rec.onerror = ev => {
    $('micHint').textContent = ev.error === 'not-allowed' || ev.error === 'service-not-allowed'
      ? 'Microphone blocked here. Use the 🎤 on your keyboard instead.'
      : 'Dictation stopped (' + ev.error + '). Tap to try again, or use the keyboard 🎤.';
  };
  rec.onend = () => { rec = null; $('micBtn').classList.remove('on'); $('micBtn').innerHTML = ic('mic') + 'Dictate'; ta.value = ta.value.trim(); };
  try {
    rec.start();
    $('micHint').textContent = '';
    $('micBtn').classList.add('on'); $('micBtn').innerHTML = ic('stop') + 'Stop dictating';
  } catch { rec = null; $('micHint').textContent = 'Dictation unavailable. Use the 🎤 on your keyboard.'; }
});

/* ---------- checklists ---------- */
// A checklist run lives on the inspection: cur.checks = [{id, tpl, name, started, items: [{t, r, itemId}]}]
// r: 'pass' | 'fail' | 'na' | undefined. "Issue" items can get a photo, which becomes a normal issue.
let ckPhoto = null, ckOpen = null, ckEdit = null;
const ckStats = c => ({n: c.items.length, done: c.items.filter(x => x.r).length, fail: c.items.filter(x => x.r === 'fail').length});
function renderChecks() {
  const list = cur?.checks || [];
  $('checks').innerHTML = list.map(c => { const s = ckStats(c);
    return `<button class="card ckcard" data-ck="${esc(c.id)}">${ic('list')}<span><b>${esc(c.name)} checklist</b><small>${s.done} of ${s.n} checked${s.fail ? ` · ${s.fail} issue${s.fail === 1 ? '' : 's'}` : ''}${s.done === s.n ? ' · Done' : ''}</small><div class="prog"><i style="width:${Math.round(s.done / Math.max(1, s.n) * 100)}%"></i></div></span>${ic('chev-r')}</button>`; }).join('');
}
$('checks').addEventListener('click', e => { const b = e.target.closest('[data-ck]'); if (b) openCheck(b.dataset.ck); });
$('mCheck').addEventListener('click', () => { $('menuDlg').close(); openPicker(); });
async function openPicker() {
  const tpls = await window.Checklists.all();
  $('ckTpls').innerHTML = tpls.length ? tpls.map(t => `<div class="ckt"><button data-run="${esc(t.id)}">${ic('list')}<span><b>${esc(t.name)}</b><small>${t.items.length} items</small></span></button><button data-edit="${esc(t.id)}" aria-label="Edit ${esc(t.name)}">${ic('pencil')}</button></div>`).join('')
    : '<p class="hint" style="padding:12px 16px;margin:0">No checklists yet. Tap New checklist.</p>';
  $('ckPickDlg').showModal();
}
$('ckPickClose').onclick = () => $('ckPickDlg').close();
$('ckTpls').addEventListener('click', async e => {
  const r = e.target.closest('[data-run]'), ed = e.target.closest('[data-edit]');
  if (ed) return openCkEdit(await window.Checklists.get(ed.dataset.edit));
  if (!r) return;
  const t = await window.Checklists.get(r.dataset.run); if (!t) return;
  const c = {id: uid(), tpl: t.id, name: t.name, started: Date.now(), items: t.items.map(x => ({t: x}))};
  cur.checks = [...(cur.checks || []), c];
  await put('insp', cur);
  $('ckPickDlg').close(); renderChecks(); openCheck(c.id);
});
$('ckNew').onclick = () => openCkEdit(null);
function openCkEdit(t) {
  ckEdit = t;
  $('ckEditH').textContent = t ? 'Edit checklist' : 'New checklist';
  $('ckName').value = t?.name || ''; $('ckItems').value = (t?.items || []).join('\n');
  $('ckDel').classList.toggle('hidden', !t);
  $('ckEditDlg').showModal();
}
$('ckEditCancel').onclick = () => $('ckEditDlg').close();
$('ckEditForm').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('ckName').value.trim(), items = $('ckItems').value.split('\n').map(x => x.trim()).filter(Boolean);
  if (!name) return;
  if (!items.length) { toast('Add at least one item'); return; }
  await window.Checklists.save(Object.assign(ckEdit || {id: 'ck-' + uid(), created: Date.now()}, {name, items}));
  $('ckEditDlg').close(); if ($('ckPickDlg').open) openPicker();
});
$('ckDel').onclick = async () => {
  const t = ckEdit; if (!t) return;
  if (!await ask(`Delete the "${t.name}" checklist? Checklists already run on inspections are kept.`, {ok: 'Delete'})) return;
  await window.Checklists.remove(t.id); $('ckEditDlg').close(); if ($('ckPickDlg').open) openPicker();
};
function openCheck(id) { ckOpen = id; drawCheck(); if (!$('ckDlg').open) $('ckDlg').showModal(); }
const curCheck = () => cur?.checks?.find(c => c.id === ckOpen);
async function drawCheck() {
  const c = curCheck(); if (!c) return;
  const s = ckStats(c), nums = new Map((await sortedItems()).map((it, i) => [it.id, i + 1]));
  $('ckH').textContent = c.name;
  $('ckMeta').textContent = `${s.done} of ${s.n} checked${s.fail ? ` · ${s.fail} issue${s.fail === 1 ? '' : 's'}` : ''} · started ${fmtTime(c.started)}`;
  $('ckRows').innerHTML = c.items.map((x, i) => `<div class="ckrow${x.r ? ' r-' + x.r : ''}" data-i="${i}"><span class="t">${esc(x.t)}</span>
    <div class="ckb"><button type="button" data-r="pass" aria-pressed="${x.r === 'pass'}">${ic('check')}Pass</button><button type="button" data-r="fail" aria-pressed="${x.r === 'fail'}">Issue</button><button type="button" data-r="na" aria-pressed="${x.r === 'na'}">N/A</button></div>
    ${x.r === 'fail' ? `<div class="ckissue">${x.itemId && nums.has(x.itemId) ? `Photo added as issue #${nums.get(x.itemId)}` : `<button type="button" data-photo="${i}">${ic('camera')}Add photo of this issue</button>`}</div>` : ''}</div>`).join('');
}
$('ckRows').addEventListener('click', async e => {
  const row = e.target.closest('.ckrow'); if (!row) return;
  const c = curCheck(), x = c?.items[+row.dataset.i]; if (!x) return;
  const p = e.target.closest('[data-photo]');
  if (p) { ckPhoto = {check: c.id, i: +row.dataset.i, t: x.t}; locPromise = locate(); locPromise.catch(() => {}); $('cam').value = ''; $('cam').click(); return; }
  const b = e.target.closest('[data-r]'); if (!b) return;
  x.r = x.r === b.dataset.r ? undefined : b.dataset.r;
  await put('insp', cur); drawCheck(); renderChecks();
});
async function linkCheck(ck, itemId) {
  const c = cur?.checks?.find(x => x.id === ck.check); if (!c || !c.items[ck.i]) return;
  c.items[ck.i].itemId = itemId; c.items[ck.i].r = 'fail';
  await put('insp', cur); renderChecks(); if ($('ckDlg').open) drawCheck();
}
$('ckDone').onclick = () => $('ckDlg').close();
$('ckRemove').onclick = async () => {
  const c = curCheck(); if (!c) return;
  if (!await ask(`Remove the ${c.name} checklist from this inspection? Issues it created are kept.`, {ok: 'Remove'})) return;
  cur.checks = cur.checks.filter(x => x !== c); await put('insp', cur);
  $('ckDlg').close(); renderChecks();
};

/* ---------- weekly inspection report (to email) ---------- */
const shortT = (t, max) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1).replace(/[\s,;:]+\S*$/, '') + '…' : t; };
async function buildWeek() {
  const DAY = 864e5, now = Date.now(), since = now - 7 * DAY;
  const insps = await all('insp'), im = new Map(insps.map(i => [i.id, i]));
  const items = (await all('items')).filter(it => im.has(it.inspId));
  const at = it => siteOf(it, im.get(it.inspId));
  const life = it => it.flags?.includes('life'), vend = it => it.flags?.includes('vendor');
  const week = insps.filter(i => i.created >= since).sort((a, b) => a.created - b.created);
  const found = items.filter(it => it.created >= since), fixedW = items.filter(it => it.fixed >= since);
  const open = items.filter(it => !it.fixed), props = new Set(open.map(at));
  const L = ['McKinley Facilities: Weekly Inspection Report', `${mdy(since)} to ${new Date(now).toLocaleDateString([], {month: 'short', day: 'numeric', year: 'numeric'})}`, ''];
  const pl = (n, w, ws) => `${n} ${n === 1 ? w : ws || w + 's'}`;
  L.push(`This week: ${pl(week.length, 'inspection')} · ${pl(found.length, 'issue')} found` + (found.filter(life).length ? ` (${found.filter(life).length} life safety)` : '') + ` · ${fixedW.length} fixed`);
  L.push(`Still open: ${pl(open.length, 'issue')} at ${pl(props.size, 'property', 'properties')}` + (open.filter(life).length ? ` · ${open.filter(life).length} life safety` : '') + (open.filter(vend).length ? ` · ${open.filter(vend).length} need a vendor` : ''));
  const line = it => `${life(it) ? '[LIFE SAFETY] ' : vend(it) ? '[VENDOR] ' : ''}${at(it)}${it.unit ? ' · ' + it.unit : ''}: ${shortT(it.note || 'No notes', 110)}`;
  if (week.length) {
    L.push('', `== INSPECTIONS THIS WEEK (${week.length}) ==`);
    for (const i of week) { const its = items.filter(x => x.inspId === i.id); L.push(`- ${mdy(i.created)}: ${i.name}${i.title ? ' (' + i.title + ')' : ''} · ${pl(its.length, 'issue')}, ${its.filter(x => x.fixed).length} fixed${i.inspector ? ' · ' + i.inspector : ''}`); }
  }
  if (fixedW.length) {
    L.push('', `== FIXED THIS WEEK (${fixedW.length}) ==`);
    for (const it of fixedW.sort((a, b) => a.fixed - b.fixed)) L.push(`- ${line(it)} (fixed ${mdy(it.fixed)})` + (it.fixedNote ? `\n    Done: ${shortT(it.fixedNote, 110)}` : ''));
  }
  const newOpen = found.filter(it => !it.fixed).sort((a, b) => life(b) - life(a) || a.created - b.created);
  if (newOpen.length) { L.push('', `== NEW THIS WEEK, STILL OPEN (${newOpen.length}) ==`); for (const it of newOpen) L.push(`- ${line(it)} (${mdy(it.created)})`); }
  const older = open.filter(it => it.created < since);
  if (older.length) {
    L.push('', `== OLDER OPEN ISSUES (${older.length}) ==`);
    const by = new Map(); for (const it of older) { const k = at(it); if (!by.has(k)) by.set(k, []); by.get(k).push(it); }
    for (const [k, l] of [...by].sort((a, b) => b[1].length - a[1].length)) L.push(`- ${k}: ${pl(l.length, 'open issue')}${l.filter(life).length ? ` (${l.filter(life).length} life safety)` : ''}, oldest from ${mdy(Math.min(...l.map(x => x.created)))}`);
    const oldLife = older.filter(life).sort((a, b) => a.created - b.created);
    for (const it of oldLife.slice(0, 10)) L.push(`  ! ${line(it)} (open since ${mdy(it.created)})`);
  }
  L.push('', '-- ', 'Sent from McKinley Facilities');
  return {text: L.join('\n'), meta: `${pl(week.length, 'inspection')} · ${found.length} found · ${fixedW.length} fixed · ${open.length} open`};
}
let week = null;
const weekSubject = () => 'Weekly inspection report: ' + new Date().toLocaleDateString([], {month: 'short', day: 'numeric', year: 'numeric'});
$('weekBtn').addEventListener('click', async () => {
  week = await buildWeek();
  $('weekText').textContent = week.text; $('weekMeta').textContent = week.meta + ' · last 7 days';
  try { $('weekTo').value = localStorage.getItem('sumTo') || ''; } catch {}
  $('weekDlg').showModal();
});
$('weekClose').onclick = () => $('weekDlg').close();
$('weekCopy').onclick = async () => { try { await navigator.clipboard.writeText(week.text); toast('Report copied'); } catch { toast('Could not copy. Press and hold the text to select it.', 4000); } };
$('weekShare').onclick = async () => { if (!navigator.share) return $('weekCopy').click(); try { await navigator.share({title: weekSubject(), text: week.text}); } catch {} };
$('weekForm').addEventListener('submit', e => {
  e.preventDefault();
  const to = $('weekTo').value.split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
  if (!to.length || to.some(x => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) { toast('Enter a valid email address', 3500); $('weekTo').focus(); return; }
  try { localStorage.setItem('sumTo', to.join(', ')); } catch {}
  const a = document.createElement('a');
  a.href = `mailto:${to.join(',')}?subject=${encodeURIComponent(weekSubject())}&body=${encodeURIComponent(week.text.replace(/\n/g, '\r\n'))}`;
  document.body.appendChild(a); a.click(); a.remove();
  $('weekDlg').close();
});
addEventListener('vendors-changed', () => { if (cur) renderItems(); });

/* ---------- report menu ---------- */
$('menuBtn').addEventListener('click', () => $('menuDlg').showModal());
$('mClose').addEventListener('click', () => $('menuDlg').close());

function reportText(items, num) {
  const fLabel = FDEFS.find(f => f.k === filter)?.label;
  const lines = [`McKinley — ${cur.name} — ${cur.title || 'Inspection'} — ${fmtDate(cur.created)}${fLabel ? ' — ' + fLabel + ' items only' : ''}`];
  if (cur.inspector) lines.push(`Inspector: ${cur.inspector}`);
  const sum = [...CATS, STATUSF[1]].map(f => [f, items.filter(it => inCat(it, f.k)).length]).filter(([, c]) => c);
  if (sum.length) lines.push(sum.map(([f, c]) => `${f.label}: ${c}`).join(' · '));
  lines.push('');
  const groups = groupBySite(items), multi = groups.length > 1;
  let n;
  for (const g of groups) {
  if (multi) lines.push(`=== ${g.site} (${g.items.length}) ===`, ...(propOf(g.site) ? [propOf(g.site).address] : []), '');
  g.items.forEach(it => {
    n = num.get(it.id) - 1;
    lines.push(`#${n + 1}${it.unit ? ' — ' + it.unit : ''} — ${fmtTime(it.created)}`);
    lines.push(`Location: ${it.address || coordText(it) || 'not recorded'}`);
    if (it.lat != null) lines.push(`Map: https://maps.apple.com/?ll=${it.lat.toFixed(6)},${it.lon.toFixed(6)}`);
    lines.push(`Category: ${catsOf(it).map(f => f.label.toUpperCase()).join(', ')}`);
    lines.push(`Issue: ${it.note || '(none)'}`);
    lines.push(it.fixed ? `Status: FIXED ${fmtDate(it.fixed)}${it.fixedNote ? ': ' + it.fixedNote : ''}` : 'Status: Open');
    if (it.more?.length) lines.push(`Photos: ${it.more.length + 1}`);
    if (afterOf(it).length) lines.push(`After photos: ${afterOf(it).length}`);
    lines.push('');
  });
  }
  for (const c of cur.checks || []) {
    const st = ckStats(c);
    lines.push(`=== ${c.name} checklist: ${st.done} of ${st.n} checked${st.fail ? ', ' + st.fail + ' issues' : ''} ===`);
    for (const x of c.items) lines.push(`${x.r === 'pass' ? '[PASS]' : x.r === 'fail' ? '[ISSUE]' : x.r === 'na' ? '[N/A]' : '[ -- ]'} ${x.t}${x.itemId && num.has(x.itemId) ? ' (see #' + num.get(x.itemId) + ')' : ''}`);
    lines.push('');
  }
  return lines.join('\n');
}
const sortedItems = async () => groupBySite((await itemsOf(cur.id)).sort((a, b) => a.created - b.created)).flatMap(g => g.items);

// What Share/Copy send: the items under the active filter, numbered as in the full report.
async function reportItems() {
  const all = await sortedItems();
  const num = new Map(all.map((it, i) => [it.id, i + 1]));
  return {items: filter ? all.filter(it => inCat(it, filter)) : all, num};
}
$('mPdf').addEventListener('click', async () => {
  $('menuDlg').close();
  const {items} = await reportItems();
  sharePdf(cur, items, FDEFS.find(f => f.k === filter)?.label);
});
$('mShare').addEventListener('click', async () => {
  const {items, num} = await reportItems();
  if (!items.length) return toast('No photos to share yet');
  toast('Preparing photos…', 1500);
  const safe = fileSafe(cur.name + (cur.title ? ' ' + cur.title : '')).slice(0, 60);
  const files = [];
  for (const it of items) {
    const ps = photosOf(it), base = `${safe}_${String(num.get(it.id)).padStart(2, '0')}`;
    for (const [i, p] of ps.entries())
      files.push(new File([await stamped(it, cur, p, ps.length > 1 ? `photo ${i + 1} of ${ps.length}` : '')], ps.length > 1 ? `${base}${'abcdefghijklmnopqrstuvwxyz'[i] || '_' + (i + 1)}.jpg` : base + '.jpg', {type: 'image/jpeg'}));
  }
  await shareFiles({title: fullName(cur), text: reportText(items, num), files});
});
$('mCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText((({items, num}) => reportText(items, num))(await reportItems())); toast('Notes copied'); }
  catch { toast('Copy failed'); }
});
$('mPrint').addEventListener('click', () => { $('menuDlg').close(); setTimeout(() => window.print(), 300); });
$('mLib').addEventListener('click', () => { $('menuDlg').close(); $('lib').value = ''; $('lib').click(); });
$('mSite').addEventListener('click', async () => {
  $('menuDlg').close();
  const s = await ask('Name of the next site. New photos will be filed under it.', {input: '', ok: 'Start site'});
  if (!s) return;
  try { localStorage.setItem('site:' + cur.id, s); } catch {}
  toast('New photos go to ' + s);
});
$('mRename').addEventListener('click', async () => {
  $('menuDlg').close();
  $('newName').value = cur.name; $('newInspector').value = cur.inspector || '';
  $('propList').innerHTML = PROPS.map(p => `<option value="${esc(p.name)}">${esc(p.address)}</option>`).join('');
  $('newNear').innerHTML = '';
  openTitleFields(cur.title || '');
  $('newHead').textContent = 'Edit inspection'; $('newSave').textContent = 'Save'; $('newDlg').dataset.edit = cur.id;
  $('newDlg').showModal();
});
$('mDelete').addEventListener('click', async () => {
  $('menuDlg').close();
  if (!await ask(`Delete "${cur.name}" and all its photos?`, {ok: 'Delete'})) return;
  await deleteInspections([cur]);
  renderHome();
});

/* ---------- PDF report ---------- */
let jspdfP;
const loadJsPDF = () => jspdfP ??= new Promise((res, rej) => {
  if (window.jspdf) return res(window.jspdf);
  const s = document.createElement('script'); s.src = 'vendor/jspdf.umd.min.js';
  s.onload = () => res(window.jspdf); s.onerror = () => { jspdfP = null; rej(new Error('PDF tool failed to load')); };
  document.head.appendChild(s);
});
// Photo as a smaller JPEG data URL with its size, to keep the PDF email-friendly.
async function pdfImage(blob, max = 1000) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return {url: c.toDataURL('image/jpeg', 0.72), w: c.width, h: c.height};
}
async function urlOf(path) {
  const b = await (await fetch(path)).blob();
  return new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
}

async function buildPdf(insp, items, filterLabel) {
  const {jsPDF} = await loadJsPDF();
  const doc = new jsPDF({unit: 'pt', format: 'letter'});
  const W = 612, H = 792, M = 40, CW = W - M * 2, BOTTOM = H - 48;
  const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const ink = () => doc.setTextColor(22, 19, 15), mute = () => doc.setTextColor(93, 90, 85);
  const sorted = [...items].sort((a, b) => a.created - b.created);
  const groups = new Map();
  for (const it of sorted) { const k = siteOf(it, insp); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it); }
  const ordered = [...groups.values()].flat(), num = new Map(ordered.map((it, i) => [it.id, i + 1]));
  const multi = groups.size > 1;
  let y = M;
  const pill = (label, color, x, yy, size = 8) => {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(size);
    const w = doc.getTextWidth(label.toUpperCase()) + 10;
    doc.setFillColor(...hex(color)); doc.roundedRect(x, yy - size, w, size + 6, 2, 2, 'F');
    doc.setTextColor(255, 255, 255); doc.text(label.toUpperCase(), x + 5, yy);
    return x + w + 5;
  };
  const newPage = () => { doc.addPage(); y = M; };

  // Cover header
  try { doc.addImage(await urlOf('logo-dark.jpg'), 'JPEG', M, y, 90, 22); } catch {}
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); mute();
  doc.text('Property inspection report', W - M, y + 14, {align: 'right'});
  y += 44;
  doc.setDrawColor(78, 111, 146); doc.setLineWidth(1.5); doc.line(M, y, W - M, y); y += 26;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(20); ink();
  for (const l of doc.splitTextToSize(insp.name + (filterLabel ? ` (${filterLabel} only)` : ''), CW)) { doc.text(l, M, y); y += 24; }
  if (insp.title) { doc.setFontSize(14); doc.setTextColor(78, 111, 146); for (const l of doc.splitTextToSize(insp.title, CW)) { doc.text(l, M, y - 2); y += 18; } y += 2; }
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); mute();
  doc.text([fmtDate(insp.created), insp.inspector && 'Inspector: ' + insp.inspector, `${ordered.length} issue${ordered.length === 1 ? '' : 's'}`, multi && `${groups.size} sites`].filter(Boolean).join('   ·   '), M, y);
  y += 20;
  const linked = window.Links ? await window.Links.projectsOf(insp) : [];
  if (linked.length) { doc.setTextColor(78, 111, 146); for (const l of doc.splitTextToSize('Projects: ' + linked.map(p => p.name).join(', '), CW)) { doc.text(l, M, y - 4); y += 14; } y += 4; mute(); }
  let px = M;
  for (const c of [...CATS, ...STATUSF]) { const n = ordered.filter(it => inCat(it, c.k)).length; if (n && (c.k !== 'open' || ordered.some(it => it.fixed))) px = pill(`${c.label}: ${n}`, c.color, px, y + 2, 9); }
  y += 26;

  for (const [site, list] of groups) {
    if (multi || propOf(site)) {
      if (y + 60 > BOTTOM) newPage();
      doc.setFillColor(238, 236, 232); doc.rect(M, y, CW, propOf(site) ? 36 : 24, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(13); ink(); doc.text(`${site}  (${list.length})`, M + 10, y + 16);
      if (propOf(site)) { doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); mute(); doc.text(propOf(site).address, M + 10, y + 29); }
      y += (propOf(site) ? 36 : 24) + 14;
    }
    for (const it of list) {
      const photos = await Promise.all(photosOf(it).map(p => pdfImage(p)));
      const afters = await Promise.all(afterOf(it).map(p => pdfImage(p)));
      const PW = 210, main = photos[0];
      // With an after photo, show before and after side by side.
      const half = (PW - 6) / 2, BH = 118;
      const fitIn = (im, w, h) => { const k = Math.min(w / im.w, h / im.h); return [im.w * k, im.h * k]; };
      const mh = afters.length ? BH + 12 : Math.min(158, PW * main.h / main.w), mw = afters.length ? 0 : mh * main.w / main.h;
      const extras = [...photos.slice(1), ...afters.slice(1)], TW = 46, TH = 36, perRow = 4;
      const leftH = mh + (extras.length ? Math.ceil(extras.length / perRow) * (TH + 4) + 4 : 0);
      const TX = M + PW + 16, TWD = CW - PW - 16;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5);
      const noteLines = doc.splitTextToSize(it.note || 'No notes', TWD);
      const fixLines = it.fixed ? doc.splitTextToSize(`Fixed ${fmtDate(it.fixed)}${it.fixedNote ? ': ' + it.fixedNote : ''}`, TWD) : [];
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10);
      const addrLines = doc.splitTextToSize(it.address || coordText(it) || 'No location recorded', TWD);
      const rightH = 18 + 14 + addrLines.length * 12 + 6 + noteLines.length * 13 + (fixLines.length ? 6 + fixLines.length * 13 : 0);
      const blockH = Math.max(leftH, rightH) + 18;
      if (y + Math.min(blockH, BOTTOM - M) > BOTTOM) newPage();
      const top = y;
      if (afters.length) {
        for (const [k, im, label] of [[0, main, 'BEFORE'], [1, afters[0], 'AFTER']]) {
          const [w, h] = fitIn(im, half, BH), x0 = M + k * (half + 6);
          doc.addImage(im.url, 'JPEG', x0 + (half - w) / 2, top + (BH - h) / 2, w, h);
          doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(...(k ? [95, 138, 85] : [93, 90, 85]));
          doc.text(label, x0 + half / 2, top + BH + 9, {align: 'center'});
        }
      } else doc.addImage(main.url, 'JPEG', M + (PW - mw) / 2, top, mw, mh);
      extras.forEach((p, i) => {
        const r = Math.floor(i / perRow), c = i % perRow, s = Math.min(TW / p.w, TH / p.h);
        doc.addImage(p.url, 'JPEG', M + c * (TW + 4) + (TW - p.w * s) / 2, top + mh + 4 + r * (TH + 4) + (TH - p.h * s) / 2, p.w * s, p.h * s);
      });
      let ty = top + 10;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12); ink();
      const tag = `#${num.get(it.id)}`; doc.text(tag, TX, ty);
      let bx = TX + doc.getTextWidth(tag) + 8;
      if (it.fixed) bx = pill('Fixed', '#5f8a55', bx, ty - 1);
      for (const c of catsOf(it)) bx = pill(c.label, c.color, bx, ty - 1);
      ty += 16;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); mute();
      doc.text([it.unit, fmtTime(it.created), photos.length > 1 && `${photos.length} photos`].filter(Boolean).join('  ·  '), TX, ty); ty += 14;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10); ink();
      for (const l of addrLines) { doc.text(l, TX, ty); ty += 12; }
      ty += 6;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5);
      for (const l of noteLines) { if (ty > BOTTOM) { newPage(); ty = y + 10; } doc.text(l, TX, ty); ty += 13; }
      if (fixLines.length) { ty += 6; doc.setFont('helvetica', 'bold'); doc.setTextColor(95, 138, 85); for (const l of fixLines) { if (ty > BOTTOM) { newPage(); ty = y + 10; } doc.text(l, TX, ty); ty += 13; } ink(); }
      y = Math.max(top + leftH, ty) + 12;
      doc.setDrawColor(216, 212, 205); doc.setLineWidth(0.5); doc.line(M, y - 6, W - M, y - 6);
      y += 6;
    }
  }
  for (const c of insp.checks || []) {
    const st = ckStats(c);
    if (y + 70 > BOTTOM) newPage();
    y += 6;
    doc.setFillColor(238, 236, 232); doc.rect(M, y, CW, 24, 'F');
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13); ink(); doc.text(`${c.name} checklist`, M + 10, y + 16);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); mute();
    doc.text(`${st.done} of ${st.n} checked${st.fail ? `  ·  ${st.fail} issue${st.fail === 1 ? '' : 's'}` : ''}`, W - M - 10, y + 16, {align: 'right'});
    y += 34;
    for (const x of c.items) {
      const lab = {pass: ['PASS', '#5f8a55'], fail: ['ISSUE', '#c4161c'], na: ['N/A', '#6b7280']}[x.r] || ['NOT CHECKED', '#a3a3a3'];
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5);
      const tl = doc.splitTextToSize(x.t + (x.itemId && num.has(x.itemId) ? `  (see #${num.get(x.itemId)})` : ''), CW - 90);
      if (y + tl.length * 13 > BOTTOM) newPage();
      pill(lab[0], lab[1], M, y + 9, 7.5);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); ink();
      tl.forEach((l, i) => doc.text(l, M + 84, y + 9 + i * 13));
      y += Math.max(16, tl.length * 13 + 3);
    }
    y += 8;
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); mute();
    doc.text(`McKinley  ·  ${fullName(insp)}  ·  ${fmtDate(insp.created)}`.replace(' — ', '  ·  '), M, H - 24);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 24, {align: 'right'});
  }
  return doc.output('blob');
}

// Share a file. iOS only allows sharing right after a tap, so if building the
// file took too long, offer a button that shares it with a fresh tap.
async function shareFiles(data) {
  try {
    if (navigator.canShare?.(data)) await navigator.share(data);
    else if (navigator.share) await navigator.share({title: data.title, text: data.text});
    else toast('Sharing not supported on this browser');
  } catch (err) {
    if (err.name === 'NotAllowedError') toast('Report ready', 20000, {label: 'Share', run: () => shareFiles(data)});
    else if (err.name !== 'AbortError') toast('Share failed: ' + err.message);
  }
}
async function sharePdf(insp, items, filterLabel) {
  if (!items.length && !insp.checks?.length) return toast('No issues to put in a report yet');
  toast('Building PDF…', 2500);
  try {
    const blob = await buildPdf(insp, items, filterLabel);
    const name = `${fileSafe(insp.name + ' ' + (insp.title || 'inspection')).slice(0, 70)}_${(d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)(new Date(insp.created))}.pdf`;
    await shareFiles({title: `${fullName(insp)} report`, text: `McKinley inspection report: ${fullName(insp)} (${fmtDate(insp.created)})`, files: [new File([blob], name, {type: 'application/pdf'})]});
  } catch (err) { toast('Could not build the PDF: ' + err.message, 5000); }
}

// Refresh the home screen (and the Backup card's counts) when coming back from Projects.
addEventListener('app-switch', e => { if (e.detail === 'insp' && !cur && !selecting) renderHome(); });

/* ---------- backup / restore ---------- */
// One JSON file with every inspection, issue and photo (photos as data URLs).
const blobToUrl = b => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = rej; f.readAsDataURL(b); });
const urlToBlob = async u => (await fetch(u)).blob();
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function showBackupInfo(count) {
  count += (await window.pjBackup?.count().catch(() => 0)) || 0;
  let last = null; try { last = +localStorage.getItem('lastBackup') || null; } catch {}
  const days = last ? Math.floor((Date.now() - last) / 864e5) : null;
  $('backupInfo').textContent = !count ? 'Inspections and projects are stored only on this iPhone. Restore a backup file here.'
    : last ? `Last backup: ${fmtTime(last)}${days >= 1 ? ` (${days} day${days === 1 ? '' : 's'} ago)` : ''}. Inspections and projects are stored only on this iPhone.`
    : 'Not backed up yet. Inspections and projects are stored only on this iPhone. Save a backup to iCloud Drive.';
  const synced = +localStorage.getItem('lastSync') || 0;  // a recent home-PC sync counts as a backup
  $('backupCard').classList.toggle('due', !!count && (!last || days >= 7) && Date.now() - synced > 7 * 864e5);
  $('bkSave').disabled = !count;
}

$('bkSave').addEventListener('click', async () => {
  toast('Preparing backup…', 2500);
  try {
    const insps = await all('insp'), items = await all('items');
    const out = {app: 'site-inspect', version: 1, created: Date.now(), inspections: insps, items: []};
    for (const it of items) {
      const {photo, more, after, ...rest} = it;
      out.items.push({...rest, photo: await blobToUrl(photo), more: await Promise.all((more || []).map(blobToUrl)), after: await Promise.all((after || []).map(blobToUrl))});
    }
    if (window.pjBackup) Object.assign(out, await window.pjBackup.dump());
    if (window.moreBackup) Object.assign(out, await window.moreBackup.dump());
    const np = out.projects?.length || 0;
    const file = new File([JSON.stringify(out)], `McKinley_Facilities_backup_${localDay()}.json`, {type: 'application/json'});
    await shareFiles({title: 'McKinley Facilities backup', text: `Backup of ${insps.length} inspection${insps.length === 1 ? '' : 's'} (${items.length} issues) and ${np} project${np === 1 ? '' : 's'}`, files: [file]});
    // Count it as backed up once the share sheet was offered (we can't see where it was saved).
    try { localStorage.setItem('lastBackup', String(Date.now())); } catch {}
    showBackupInfo(insps.length);
  } catch (err) { toast('Backup failed: ' + err.message, 5000); }
});

$('bkLoad').addEventListener('click', () => { $('bkFile').value = ''; $('bkFile').click(); });
$('bkFile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch { return toast('That file is not a McKinley Facilities backup', 4000); }
  if (data?.app !== 'site-inspect' || !Array.isArray(data.inspections) || !Array.isArray(data.items)) return toast('That file is not a McKinley Facilities backup', 4000);
  const have = new Set((await all('insp')).map(i => i.id)), haveItems = new Set((await all('items')).map(i => i.id));
  const newInsps = data.inspections.filter(i => !have.has(i.id));
  const newItems = data.items.filter(i => !haveItems.has(i.id));
  const pj = window.pjBackup ? await window.pjBackup.newIn(data) : {projects: [], updates: []};
  const haveMore = window.moreBackup ? await window.moreBackup.dump() : {}, moreIds = new Set(Object.values(haveMore).flat().map(x => x.id));
  const newMore = ['vendors', 'checklists'].reduce((n, k) => n + (data[k] || []).filter(x => !moreIds.has(x.id)).length, 0);
  if (!newInsps.length && !newItems.length && !pj.projects.length && !pj.updates.length && !newMore) return toast('Everything in this backup is already on this iPhone', 4000);
  const parts = [`${newInsps.length} inspection${newInsps.length === 1 ? '' : 's'} with ${newItems.length} issue${newItems.length === 1 ? '' : 's'}`];
  if (pj.projects.length || pj.updates.length) parts.push(`${pj.projects.length} project${pj.projects.length === 1 ? '' : 's'} with ${pj.updates.length} update${pj.updates.length === 1 ? '' : 's'}`);
  if (newMore) parts.push(`${newMore} vendor${newMore === 1 ? '' : 's'} and checklist${newMore === 1 ? '' : 's'}`);
  if (!await ask(`Restore ${parts.join(' and ')} from this backup (made ${fmtTime(data.created)})? Anything already on this iPhone is kept as it is.`, {ok: 'Restore'})) return;
  toast('Restoring…', 2500);
  try {
    for (const i of newInsps) await put('insp', i);
    for (const it of newItems) await put('items', {...it, photo: await urlToBlob(it.photo), more: await Promise.all((it.more || []).map(urlToBlob)), after: await Promise.all((it.after || []).map(urlToBlob))});
    if (pj.projects.length || pj.updates.length) await window.pjBackup.restore(pj);
    if (newMore) await window.moreBackup.restore(data);
    toast(`Restored ${parts.join(' and ')}`);
  } catch (err) { toast('Restore stopped: ' + err.message, 5000); }
  renderHome();
});

/* ---------- backfill addresses that failed while offline ---------- */
async function backfill() {
  if (!navigator.onLine) return;
  const pend = (await all('items')).filter(i => (!i.address || i.addrSrc === 'property') && !i.manualAddr && i.lat != null);
  let changed = false;
  for (const it of pend) {
    try { it.address = await reverseGeocode(it.lat, it.lon); delete it.addrSrc; await put('items', it); changed = true; } catch { break; }
  }
  if (changed && cur) renderItems();
}
addEventListener('online', backfill);

/* ---------- boot ---------- */
if ('serviceWorker' in navigator) {
  // Check for a new version every time the app opens or comes back on screen, and reload once when it arrives.
  const hadSW = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSW && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', {updateViaCache: 'none'}).then(reg => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
}
// Changes from other devices arrived through home PC sync: redraw what's on screen.
async function syncRefresh(kinds) {
  if (!kinds.some(k => k === 'insp' || k === 'items')) return;
  const open = document.querySelector('dialog[open]');
  if (open) return open.addEventListener('close', () => syncRefresh(kinds), {once: true});
  if (!$('detail').classList.contains('hidden') && cur) {
    const fresh = await get('insp', cur.id);
    if (!fresh) return renderHome();
    cur = fresh; $('title').textContent = cur.name; return renderItems();
  }
  if (!$('home').classList.contains('hidden')) renderHome();
}
addEventListener('sync-pulled', e => syncRefresh(e.detail || []));
// Ask Claude photo review was removed (version 39): forget any saved key.
try { localStorage.removeItem('claudeKey'); } catch {}
const startId = location.hash.slice(1);
(startId ? openInsp(startId) : renderHome()).then(backfill).catch(err => {
  document.querySelector('main').innerHTML = `<div class="empty">Storage unavailable: ${esc(err.message)}</div>`;
});
}
