// Home PC sync: keeps inspections, projects, photos and files the same on every device,
// through the McKinley Facilities server on your home PC (over Tailscale).
// Two-way: each device sends what changed on it and takes what is newer on the PC.
// When the same record changed in two places, the newest change wins. Anything deleted
// is moved to a trash folder on the PC and then removed from the other devices.
'use strict';
{
const KINDS = ['insp', 'items', 'projects', 'updates', 'vendors', 'checklists'];      // parents before children
// An issue's photos go up as one list: before photos first, then any after (fixed) photos.
const photosOf = (kind, r) => kind === 'items' ? [r.photo, ...(r.more || []), ...(r.after || [])].filter(Boolean) : kind === 'updates' || kind === 'projects' ? (r.photos || []) : [];
const withPhotos = (kind, r, blobs) => kind === 'items' ? (({afterCount = 0, ...x}) => ({...x, photo: blobs[0] || null, more: blobs.slice(1, blobs.length - afterCount), after: afterCount ? blobs.slice(blobs.length - afterCount) : undefined}))(r) : kind === 'updates' || kind === 'projects' ? {...r, photos: blobs} : r;
const filesOf = (kind, r) => kind === 'updates' || kind === 'projects' ? (r.files || []).filter(f => f && f.blob) : [];
const sigOf = blobs => blobs.map(b => b.size).join('.');
// One signature covers photos and attached files; records without files keep their old signature.
const fullSig = (blobs, files) => sigOf(blobs) + (files.length ? '|f' + files.map(f => f.blob.size).join('.') : '');
const stores = () => window.SyncStores || {};

const cfg = () => { try { return JSON.parse(localStorage.getItem('syncCfg') || 'null'); } catch { return null; } };
const dels = () => { try { return JSON.parse(localStorage.getItem('syncDel') || '[]'); } catch { return []; } };
const setDels = l => localStorage.setItem('syncDel', JSON.stringify(l));
// Records changed on this device since they were last sent. A record that was deleted on
// another device is removed here unless it changed here since (for example, Undo).
const touched = () => { try { return new Set(JSON.parse(localStorage.getItem('syncTouched') || '[]')); } catch { return new Set(); } };
const setTouched = t => localStorage.setItem('syncTouched', JSON.stringify([...t]));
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
function dirty(id) {
  if (id) { const t = touched(); if (!t.has(id)) { t.add(id); setTouched(t); } }
  clearTimeout(timer); timer = setTimeout(run, 4000);
}

// Copy one record (with its photos and files) from the PC into this device.
async function pull(c, kind, id, local) {
  let rec;
  try { rec = await (await call(c, 'GET', `rec/${kind}/${encodeURIComponent(id)}`)).json(); }
  catch (e) { if (e.message === 'Server error 404') return false; throw e; }   // deleted in the meantime
  const mine = local ? photosOf(kind, local) : [], myFiles = local ? filesOf(kind, local) : [];
  const same = !!local && (rec.photoSig || '') === fullSig(mine, myFiles);   // photos and files unchanged: keep ours
  let blobs = same ? mine : [];
  if (!same) for (let i = 0; i < (rec.photoCount || 0); i++) {
    const b = await (await call(c, 'GET', `photo/${encodeURIComponent(id)}/${i}`)).blob();
    blobs.push(b.type === 'image/jpeg' ? b : new Blob([b], {type: 'image/jpeg'}));
  }
  const out = withPhotos(kind, rec, blobs);
  if (rec.fileCount && Array.isArray(rec.files)) {
    out.files = [];
    for (let i = 0; i < rec.fileCount; i++) {
      const meta = rec.files[i] || {name: 'File ' + (i + 1)}, type = meta.type || 'application/octet-stream';
      if (same && myFiles[i]) { out.files.push({...meta, blob: myFiles[i].blob}); continue; }
      const b = await (await call(c, 'GET', `file/${encodeURIComponent(id)}/${i}`)).blob();
      out.files.push({...meta, blob: new Blob([b], {type})});
    }
  } else if (kind === 'updates' || kind === 'projects') out.files = [];
  delete out.photoCount; delete out.photoSig; delete out.fileCount;
  await stores()[kind].raw(out);
  return true;
}

async function run() {
  const c = cfg();
  if (!c) return setState('off');
  if (running) { again = true; return; }
  running = true; again = false;
  let sent = 0;
  try {
    setState('syncing', 'Checking…');
    const man = await (await call(c, 'GET', 'manifest')).json();
    const pend = new Set(dels().map(d => d.id));   // deleted here: never fetch these back
    for (const d of dels()) {
      await call(c, 'DELETE', `rec/${d.k}/${encodeURIComponent(d.id)}`);
      setDels(dels().filter(x => x.id !== d.id));
    }
    const trash = new Set(man.trash || []), t = touched(), changed = new Set();
    const todo = [], gets = [];
    for (const kind of KINDS) {
      const st = stores()[kind]; if (!st || !(kind in man)) continue;   // an older home PC program doesn't keep this kind yet
      const mine = new Map((await st.all()).map(r => [r.id, r]));
      for (const [id, r] of mine) {
        const v = r._v || r.created || 1, m = man[kind]?.[id];
        if (!m && trash.has(id) && !t.has(id)) { await st.drop(id); changed.add(kind); }   // deleted on another device
        else if (!m || m.u < v) todo.push({kind, r, v, m});                                // newer here: send it
        else if (m.u > v) gets.push({kind, id, local: r});                                 // newer on the PC: take it
      }
      for (const id of Object.keys(man[kind] || {}))
        if (!mine.has(id) && !pend.has(id)) gets.push({kind, id});                         // new from another device
    }
    let got = 0;
    for (const {kind, id, local} of gets) {
      setState('syncing', `Getting ${++got} of ${gets.length}…`);
      if (await pull(c, kind, id, local)) changed.add(kind);
    }
    if (changed.size) dispatchEvent(new CustomEvent('sync-pulled', {detail: [...changed]}));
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
      if (kind === 'items') { delete rec.photo; delete rec.more; delete rec.after; if (r.after?.length) rec.afterCount = r.after.length; }
      if (kind === 'updates' || kind === 'projects') { delete rec.photos; rec.files = files.map(({blob, ...meta}) => meta); if (!files.length) delete rec.files; }
      if (blobs.length || files.length) { rec.photoCount = blobs.length; rec.photoSig = sig; }
      if (files.length) rec.fileCount = files.length;
      await call(c, 'PUT', `rec/${kind}/${encodeURIComponent(r.id)}`, JSON.stringify(rec), 'application/json');
      // Sent. It only counts as "changed here" again if it was edited while sending.
      const now = await stores()[kind].get(r.id);
      if (!now || (now._v || now.created || 1) === v) { const tt = touched(); tt.delete(r.id); setTouched(tt); }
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

// "Get everything now": a full sync, which also brings over anything on the PC that is missing here.
async function restore() {
  if (!cfg()) throw new Error('Sync is not set up');
  while (running) await new Promise(r => setTimeout(r, 300));
  await run();
  if (state.s !== 'ok') { const e = new Error(state.msg || "Couldn't reach your home PC."); e.code = state.s; throw e; }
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
    : state.s === 'ok' || (state.s === 'idle' && last) ? ['ok', `Synced ${last ? ago(last) : ''}. Your devices share everything through your home PC.`]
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
    $('syncMsg').textContent = 'Syncing with your home PC…';
    try { await restore(); $('syncMsg').textContent = 'Done. This device has everything from your home PC.'; }
    catch (err) { $('syncMsg').textContent = err.code === 'offline' ? "Couldn't reach your home PC." : err.message; }
  };
}

addEventListener('online', () => run());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') run(); });
// While the app is open, check for changes from other devices every minute.
setInterval(() => { if (document.visibilityState === 'visible') run(); }, 60 * 1000);
setTimeout(run, 1500);
}
