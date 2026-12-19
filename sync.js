// Home PC sync: copies inspections, projects and their photos to the McKinley Facilities
// server on your home PC (over Tailscale). The iPhone stays the main copy; the PC
// keeps a full copy, and anything deleted here is moved to a trash folder there.
'use strict';
{
const KINDS = ['insp', 'items', 'projects', 'updates'];      // parents before children
const photosOf = (kind, r) => kind === 'items' ? [r.photo, ...(r.more || [])].filter(Boolean) : kind === 'updates' || kind === 'projects' ? (r.photos || []) : [];
const withPhotos = (kind, r, blobs) => kind === 'items' ? {...r, photo: blobs[0] || null, more: blobs.slice(1)} : kind === 'updates' || kind === 'projects' ? {...r, photos: blobs} : r;
const filesOf = (kind, r) => kind === 'updates' || kind === 'projects' ? (r.files || []).filter(f => f && f.blob) : [];
const sigOf = blobs => blobs.map(b => b.size).join('.');
// One signature covers photos and attached files; records without files keep their old signature.
const fullSig = (blobs, files) => sigOf(blobs) + (files.length ? '|f' + files.map(f => f.blob.size).join('.') : '');
const stores = () => window.SyncStores || {};

const cfg = () => { try { return JSON.parse(localStorage.getItem('syncCfg') || 'null'); } catch { return null; } };
const dels = () => { try { return JSON.parse(localStorage.getItem('syncDel') || '[]'); } catch { return []; } };
const setDels = l => localStorage.setItem('syncDel', JSON.stringify(l));
const normUrl = u => { u = String(u || '').trim().replace(/\/+$/, ''); if (u && !/^https?:\/\//i.test(u)) u = 'https://' + u; return u; };

let state = {s: cfg() ? 'idle' : 'off', msg: ''};
const listeners = new Set();
function setState(s, msg = '') { state = {s, msg, at: Date.now()}; listeners.forEach(f => { try { f(state); } catch {} }); }

async function call(c, method, path, body, type) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), body instanceof Blob ? 120000 : 20000);
  let r;
  try {
    r = await fetch(c.url + '/api/' + path, {method, body, signal: ctl.signal, cache: 'no-store',
      headers: Object.assign({'X-Key': c.key}, type ? {'Content-Type': type} : {})});
  } catch (e) { const err = new Error('offline'); err.code = 'offline'; throw err; }
  finally { clearTimeout(t); }
  if (r.status === 401) { const e = new Error('wrong key'); e.code = 'key'; throw e; }
  if (r.status === 503) { const e = new Error('drive'); e.code = 'drive'; throw e; }
  if (!r.ok) { const e = new Error('Server error ' + r.status); e.code = 'server'; throw e; }
  return r;
}

const queueDelete = (kind, id) => { if (!KINDS.includes(kind)) return; const l = dels().filter(d => d.id !== id); l.push({k: kind, id}); setDels(l); dirty(); };
const unqueue = id => { const l = dels(); if (l.some(d => d.id === id)) setDels(l.filter(d => d.id !== id)); };

let running = false, again = false, timer = null;
function dirty() { clearTimeout(timer); timer = setTimeout(run, 4000); }

async function run() {
  const c = cfg();
  if (!c) return setState('off');
  if (running) { again = true; return; }
  running = true; again = false;
  let sent = 0;
  try {
    setState('syncing', 'Checking…');
    const man = await (await call(c, 'GET', 'manifest')).json();
    for (const d of dels()) {
      await call(c, 'DELETE', `rec/${d.k}/${encodeURIComponent(d.id)}`);
      setDels(dels().filter(x => x.id !== d.id));
    }
    const todo = [];
    for (const kind of KINDS) {
      const st = stores()[kind]; if (!st) continue;
      for (const r of await st.all()) {
        const v = r._v || r.created || 1, m = man[kind]?.[r.id];
        if (!m || m.u < v) todo.push({kind, r, v, m});
      }
    }
    for (const {kind, r, v, m} of todo) {
      setState('syncing', `Sending ${++sent} of ${todo.length}…`);
      const blobs = photosOf(kind, r), files = filesOf(kind, r), sig = fullSig(blobs, files);
      if ((blobs.length || files.length) && (!m || m.s !== sig)) {
        for (let i = 0; i < blobs.length; i++) await call(c, 'PUT', `photo/${encodeURIComponent(r.id)}/${i}`, blobs[i], 'image/jpeg');
        for (let i = 0; i < files.length; i++) {
          try { await call(c, 'PUT', `file/${encodeURIComponent(r.id)}/${i}?name=${encodeURIComponent(files[i].name || 'file')}`, files[i].blob, 'application/octet-stream'); }
          catch (e) { if (e.message === 'Server error 404') { e.message = 'The home PC sync program needs an update to store files'; } throw e; }
        }
      }
      const rec = {...r, _v: v};
      if (kind === 'items') { delete rec.photo; delete rec.more; }
      if (kind === 'updates' || kind === 'projects') { delete rec.photos; rec.files = files.map(({blob, ...meta}) => meta); if (!files.length) delete rec.files; }
      if (blobs.length || files.length) { rec.photoCount = blobs.length; rec.photoSig = sig; }
      if (files.length) rec.fileCount = files.length;
      await call(c, 'PUT', `rec/${kind}/${encodeURIComponent(r.id)}`, JSON.stringify(rec), 'application/json');
    }
    localStorage.setItem('lastSync', Date.now());
    setState('ok');
  } catch (e) {
    setState(e.code === 'offline' ? 'offline' : e.code === 'key' ? 'key' : e.code === 'drive' ? 'drive' : 'error', e.message);
  } finally {
    running = false;
    if (again) dirty();
  }
}

// Bring back anything on the PC that is not on this iPhone (e.g. after reinstalling the app).
async function restore(onProgress) {
  const c = cfg(); if (!c) throw new Error('Sync is not set up');
  const man = await (await call(c, 'GET', 'manifest')).json();
  const pending = new Set(dels().map(d => d.id));
  let added = 0;
  for (const kind of KINDS) {
    const st = stores()[kind]; if (!st) continue;
    const have = new Set((await st.all()).map(r => r.id));
    for (const id of Object.keys(man[kind] || {})) {
      if (have.has(id) || pending.has(id)) continue;
      const rec = await (await call(c, 'GET', `rec/${kind}/${encodeURIComponent(id)}`)).json();
      const blobs = [];
      for (let i = 0; i < (rec.photoCount || 0); i++) {
        const b = await (await call(c, 'GET', `photo/${encodeURIComponent(id)}/${i}`)).blob();
        blobs.push(b.type === 'image/jpeg' ? b : new Blob([b], {type: 'image/jpeg'}));
      }
      const out = withPhotos(kind, rec, blobs);
      if (rec.fileCount && Array.isArray(rec.files)) {
        out.files = [];
        for (let i = 0; i < rec.fileCount; i++) {
          const meta = rec.files[i] || {name: 'File ' + (i + 1)}, type = meta.type || 'application/octet-stream';
          const b = await (await call(c, 'GET', `file/${encodeURIComponent(id)}/${i}`)).blob();
          out.files.push({...meta, blob: new Blob([b], {type})});
        }
      }
      delete out.photoCount; delete out.photoSig; delete out.fileCount;
      await st.put(out);
      onProgress?.(++added);
    }
  }
  return added;
}

async function test(url, key) {
  const c = {url: normUrl(url), key: String(key || '').trim().toUpperCase()};
  await call(c, 'GET', 'health');
  return c;
}

window.SiteSync = {
  get state() { return state; }, get config() { return cfg(); },
  onChange: f => { listeners.add(f); f(state); },
  dirty, queueDelete, unqueue, run, restore, test,
  save(c) { localStorage.setItem('syncCfg', JSON.stringify(c)); setState('idle'); run(); },
  forget() { localStorage.removeItem('syncCfg'); setState('off'); },
  lastSync: () => +localStorage.getItem('lastSync') || null,
};

/* ---------- card on the home screen + setup sheet ---------- */
const $ = id => document.getElementById(id);
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : new Date(t).toLocaleDateString([], {month: 'short', day: 'numeric'}); };
function paint() {
  if (!$('syncCard')) return;
  const c = cfg(), last = window.SiteSync.lastSync();
  const [dot, text] = !c ? ['', 'Not set up. Keep a copy of every inspection, project and photo on your home PC.']
    : state.s === 'syncing' ? ['busy', state.msg || 'Syncing…']
    : state.s === 'ok' || (state.s === 'idle' && last) ? ['ok', `Synced ${last ? ago(last) : ''}. Everything is saved on your home PC.`]
    : state.s === 'offline' ? ['warn', `Can't reach your home PC right now. Check that Tailscale is on. Changes stay on this iPhone and sync when it's back.`]
    : state.s === 'drive' ? ['warn', "Your home PC's storage drive (E:) isn't connected. Changes will sync once it's back."]
    : state.s === 'key' ? ['bad', 'The home PC did not accept the sync key. Tap Settings to fix it.']
    : state.s === 'error' ? ['bad', 'Sync problem: ' + state.msg]
    : ['', 'Waiting to sync…'];
  $('syncDot').className = 'sdot ' + dot;
  $('syncInfo').textContent = text;
  $('syncNow').classList.toggle('hidden', !c);
  $('syncNow').disabled = state.s === 'syncing';
  $('syncSet').textContent = c ? 'Settings' : 'Set up';
}
listeners.add(paint);
setInterval(paint, 60000);
if ($('syncCard')) {
  paint();
  $('syncNow').onclick = () => run();
  $('syncSet').onclick = () => {
    const c = cfg();
    $('syncUrl').value = c?.url.replace(/^https:\/\//, '') || '';
    $('syncKey').value = c?.key || '';
    $('syncMsg').textContent = '';
    $('syncMore').classList.toggle('hidden', !c);
    $('syncSave').textContent = c ? 'Save' : 'Connect';
    $('syncDlg').showModal();
  };
  $('syncCancel').onclick = () => $('syncDlg').close();
  $('syncForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('syncMsg').textContent = 'Connecting…'; $('syncSave').disabled = true;
    try {
      const c = await test($('syncUrl').value, $('syncKey').value);
      window.SiteSync.save(c);
      $('syncDlg').close();
    } catch (err) {
      $('syncMsg').textContent = err.code === 'key' ? 'Connected, but the sync key is wrong.'
        : err.code === 'drive' ? "Connected, but the PC's E: drive isn't available."
        : err.code === 'offline' ? "Couldn't reach that address. Check the address, and that Tailscale is on on this iPhone and the PC."
        : err.message;
    } finally { $('syncSave').disabled = false; }
  });
  $('syncOff').onclick = () => { window.SiteSync.forget(); $('syncDlg').close(); };
  $('syncRestore').onclick = async () => {
    $('syncMsg').textContent = 'Looking for anything missing on this iPhone…';
    try {
      const n = await restore(k => { $('syncMsg').textContent = `Restored ${k}…`; });
      $('syncMsg').textContent = n ? `Restored ${n} item${n === 1 ? '' : 's'}. Reloading…` : 'Everything on the home PC is already on this iPhone.';
      if (n) setTimeout(() => location.reload(), 1200);
    } catch (err) {
      $('syncMsg').textContent = err.code === 'offline' ? "Couldn't reach your home PC." : err.message;
    }
  };
}

addEventListener('online', () => run());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') run(); });
setInterval(() => { if (document.visibilityState === 'visible') run(); }, 5 * 60 * 1000);
setTimeout(run, 1500);
}
