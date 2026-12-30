// Vendors, checklist templates and the property dashboard.
// Vendors and checklists are stored on this device (IndexedDB 'mck-more') and shared
// with your other devices through home PC sync, like inspections and projects.
'use strict';
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ic = n => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const fmtDate = t => new Date(t).toLocaleDateString([], {month: 'short', day: 'numeric', year: 'numeric'});
const PROPS = window.MCK_PROPS || [];
const propOf = name => PROPS.find(p => p.name.toLowerCase() === String(name || '').trim().toLowerCase());
const money = n => n == null || n === '' || isNaN(n) ? '' : '$' + (+n).toLocaleString('en-US', {minimumFractionDigits: +n % 1 ? 2 : 0, maximumFractionDigits: 2});
const telOf = p => String(p || '').replace(/[^\d+]/g, '');

/* ---------- storage ---------- */
let dbp;
const db = () => dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open('mck-more', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('vendors', {keyPath: 'id'}); r.result.createObjectStore('checklists', {keyPath: 'id'}); };
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    let out; const r = fn(s);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const SYNCED = ['vendors', 'checklists'];
const get = (store, k) => tx(store, 'readonly', s => s.get(k));
const all = store => tx(store, 'readonly', s => s.getAll());
const put = (store, v) => { v._v = Date.now(); window.SiteSync?.unqueue(v.id); return tx(store, 'readwrite', s => s.put(v)).then(r => { window.SiteSync?.dirty(v.id); return r; }); };
const del = (store, k) => tx(store, 'readwrite', s => s.delete(k)).then(r => { window.SiteSync?.queueDelete(store, k); return r; });
window.SyncStores = Object.assign(window.SyncStores || {}, Object.fromEntries(SYNCED.map(n => [n, {all: () => all(n), get: k => get(n, k),
  raw: v => tx(n, 'readwrite', s => s.put(v)), drop: k => tx(n, 'readwrite', s => s.delete(k))}])));

/* ---------- checklist templates ---------- */
// Starter checklists. Fixed ids so every device starts with the same ones; edit or delete freely.
const DEFAULTS = [
  ['ck-moveout', 'Move-out', ['Walls and paint', 'Flooring and carpet', 'Doors, locks and keys', 'Windows, blinds and screens', 'Kitchen appliances', 'Cabinets and countertops', 'Sinks, faucets and leaks', 'Toilets and tub/shower', 'Bathroom tile and caulk', 'Water heater', 'HVAC and filter', 'Smoke and CO detectors', 'Outlets, switches and lights', 'Closets and shelving', 'Patio or balcony', 'Signs of pests']],
  ['ck-pool', 'Pool', ['Gate self-closes and latches', 'Fence intact', 'Safety and rules signs posted', 'Rescue ring and hook in place', 'Water clear; chemical log current', 'Drain covers secure', 'Deck trip hazards', 'Furniture condition', 'Lighting works', 'Restrooms and showers', 'Equipment room locked', 'Emergency phone works']],
  ['ck-breezeway', 'Breezeway', ['Lights working', 'Stairs and treads', 'Handrails secure', 'Ceiling stains or leaks', 'Walls and paint', 'Fire extinguisher charged and tagged', 'Exit and emergency lights', 'Trash and debris', 'Unit numbers and signs', 'Trip hazards', 'Doors and closers']],
  ['ck-roof', 'Roof', ['Shingles or membrane', 'Flashing', 'Gutters and downspouts', 'Vents and penetrations', 'Ponding water', 'Debris', 'Soffit and fascia', 'Signs of leaks inside', 'Rooftop equipment']],
  ['ck-fire', 'Fire safety', ['Extinguishers tagged and charged', 'Smoke detectors tested', 'Exit signs lit', 'Emergency lights tested', 'Fire lanes clear', 'Hydrant and FDC access clear', 'Sprinkler heads unobstructed', 'Fire alarm panel normal', 'Fire doors close and latch', 'Evacuation maps posted']],
  ['ck-grounds', 'Exterior and grounds', ['Parking lot and striping', 'Sidewalk trip hazards', 'Site lighting', 'Landscaping and irrigation', 'Trash enclosures', 'Signs', 'Fences and gates', 'Drainage', 'Mailboxes', 'Pet stations']],
];
async function seed() {
  try { if (localStorage.getItem('ckSeeded')) return; } catch { return; }
  const have = new Set((await all('checklists')).map(c => c.id));
  // raw: same on every device, so nothing needs sending; _v 1 keeps any edit newer.
  for (const [id, name, items] of DEFAULTS) if (!have.has(id)) await tx('checklists', 'readwrite', s => s.put({id, name, items, created: 1, _v: 1}));
  try { localStorage.setItem('ckSeeded', '1'); } catch {}
}
const seeded = seed().catch(() => {});
window.Checklists = {
  all: async () => { await seeded; return (await all('checklists')).sort((a, b) => a.name.localeCompare(b.name)); },
  get: id => get('checklists', id),
  save: c => put('checklists', c),
  remove: id => del('checklists', id),
  newId: uid,
};

/* ---------- vendors (shared API) ---------- */
const TRADES = ['Plumbing', 'Electrical', 'HVAC', 'Roofing', 'Fire protection', 'Pest control', 'Landscaping', 'Paving and striping', 'Pool service', 'Appliance repair', 'Painting', 'Flooring', 'Locksmith', 'Gates and access', 'Elevator', 'Cleaning', 'Waste and trash', 'General contractor', 'Restoration', 'Other'];
let vcache = null;
const vendorsAll = async () => vcache ??= (await all('vendors')).sort((a, b) => a.name.localeCompare(b.name));
const vbust = () => { vcache = null; };
window.Vendors = {
  all: vendorsAll,
  get: async id => id ? (await vendorsAll()).find(v => v.id === id) || null : null,
  // <option> list for a vendor picker.
  async options(sel) { return `<option value="">None</option>` + (await vendorsAll()).map(v => `<option value="${esc(v.id)}"${v.id === sel ? ' selected' : ''}>${esc(v.name)}${v.trade ? ' · ' + esc(v.trade) : ''}</option>`).join(''); },
  // Small "call / email" line for a vendor.
  chip(v) {
    if (!v) return '';
    const t = telOf(v.phone);
    return `<div class="vchip">${ic('truck')}<span><b>${esc(v.name)}</b>${v.trade ? ` · ${esc(v.trade)}` : ''}</span>${t ? `<a href="tel:${esc(t)}" aria-label="Call ${esc(v.name)}">${ic('phone')}</a>` : ''}${v.email ? `<a href="mailto:${esc(v.email)}" aria-label="Email ${esc(v.name)}">${ic('mail')}</a>` : ''}</div>`;
  },
  edit: v => openVendorForm(v),
};

/* ---------- Vendors tab ---------- */
let vquery = '';
async function renderVendors() {
  const list = await vendorsAll(), q = vquery.toLowerCase();
  const shown = list.filter(v => !q || [v.name, v.company, v.trade, v.contact, v.phone, v.email, v.notes].join(' ').toLowerCase().includes(q));
  $('v-list').innerHTML = !list.length
    ? `<div class="empty"><div class="eic">${ic('truck')}</div><p>No vendors yet</p><p>Tap <b>New vendor</b> to save a plumber, roofer or any company you call. Then assign them to issues and projects.</p></div>`
    : !shown.length ? '<div class="empty">Nothing matches.</div>'
    : shown.map(v => `<button class="card vend" data-id="${esc(v.id)}"><span class="vt"><b>${esc(v.name)}</b>${v.trade ? `<span class="trade">${esc(v.trade)}</span>` : ''}</span>
        <small>${esc([v.contact !== v.name && v.contact, v.phone, v.email].filter(Boolean).join(' · ') || 'No contact info yet')}</small></button>`).join('');
}
$('v-search').addEventListener('input', e => { vquery = e.target.value.trim(); renderVendors(); });
$('v-list').addEventListener('click', e => { const b = e.target.closest('.vend'); if (b) openVendor(b.dataset.id); });
$('v-fab').onclick = () => openVendorForm(null);

// What a vendor is assigned to: open issues and open projects.
async function workOf(id) {
  const items = (await window.SyncStores.items?.all() || []).filter(i => i.vendorId === id && !i.fixed);
  const insps = new Map((await window.SyncStores.insp?.all() || []).map(i => [i.id, i]));
  const projects = (await window.SyncStores.projects?.all() || []).filter(p => p.vendorId === id && !p.archived && p.status !== 'done');
  return {items: items.map(i => ({i, insp: insps.get(i.inspId)})).filter(x => x.insp), projects};
}
let curV = null;
async function openVendor(id) {
  curV = await get('vendors', id); if (!curV) return;
  const v = curV, t = telOf(v.phone), w = await workOf(v.id);
  $('v-vH').textContent = v.name;
  $('v-vInfo').innerHTML = [v.trade && `<span class="trade">${esc(v.trade)}</span>`, v.contact && v.contact !== v.name && esc(v.contact), v.phone && esc(v.phone), v.email && esc(v.email)].filter(Boolean).join('<br>') || 'No contact info yet';
  $('v-vNotes').textContent = v.notes || ''; $('v-vNotes').classList.toggle('hidden', !v.notes);
  $('v-vActs').innerHTML = (t ? `<a class="btn" href="tel:${esc(t)}">${ic('phone')}Call</a><a class="btn" href="sms:${esc(t)}">${ic('chat')}Text</a>` : '') + (v.email ? `<a class="btn" href="mailto:${esc(v.email)}">${ic('mail')}Email</a>` : '');
  const n = w.items.length + w.projects.length;
  $('v-vWork').innerHTML = n ? `<label>Assigned work (${n})</label><div class="list">`
    + w.projects.map(p => `<button data-proj="${esc(p.id)}">${ic('doc')}<span><b>${esc(p.name)}</b><small>Project${p.property ? ' · ' + esc(p.property) : ''}</small></span></button>`).join('')
    + w.items.map(({i, insp}) => `<button data-insp="${esc(insp.id)}" data-item="${esc(i.id)}">${ic('camera')}<span><b>${esc(i.note || 'Issue')}</b><small>Open issue · ${esc(i.site || insp.name)}${i.unit ? ' · ' + esc(i.unit) : ''}</small></span></button>`).join('') + '</div>'
    : '<p class="hint">Not assigned to any open issue or project.</p>';
  $('v-viewDlg').showModal();
}
$('v-vWork').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  $('v-viewDlg').close();
  if (b.dataset.proj) goProject(b.dataset.proj); else goIssue(b.dataset.insp, b.dataset.item);
});
$('v-vEdit').onclick = () => { $('v-viewDlg').close(); openVendorForm(curV); };
$('v-vClose').onclick = () => $('v-viewDlg').close();
$('v-vDel').onclick = async () => {
  const v = curV; $('v-viewDlg').close();
  if (!confirm(`Delete ${v.name}? Issues and projects assigned to them are kept.`)) return;
  await del('vendors', v.id); vbust(); renderVendors();
};

let editV = null;
$('v-tradeList').innerHTML = TRADES.map(t => `<option value="${esc(t)}">`).join('');
function openVendorForm(v) {
  editV = v;
  $('v-formH').textContent = v ? 'Edit vendor' : 'New vendor';
  for (const k of ['trade', 'contact', 'phone', 'email', 'notes']) $('v-f' + k).value = v?.[k] || '';
  // Vendors saved before there was a separate company field kept it in "name".
  $('v-fcompany').value = v ? (v.company ?? (v.name === v.contact ? '' : v.name)) : '';
  $('v-formDlg').showModal();
}
// The name shown everywhere: the company, or the person when there's no company.
const vName = v => v.company || v.contact || '';
$('v-formCancel').onclick = () => $('v-formDlg').close();
$('v-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = Object.fromEntries(['company', 'trade', 'contact', 'phone', 'email', 'notes'].map(k => [k, $('v-f' + k).value.trim()]));
  if (!f.company && !f.contact) { toast('Enter a company name or a contact name'); $('v-fcompany').focus(); return; }
  const v = Object.assign(editV || {id: uid(), created: Date.now()}, f, {name: vName(f)});
  await put('vendors', v); vbust();
  $('v-formDlg').close();
  renderVendors();
  dispatchEvent(new CustomEvent('vendors-changed', {detail: v}));
});

/* ---------- Links between inspections and projects ----------
   Stored on the inspection as projectIds: [...], so it syncs with the inspection. */
const lkName = i => i.title ? `${i.name} · ${i.title}` : i.name;
const LS = k => window.SyncStores[k];
const Links = {
  async projectsOf(insp) {
    const ids = insp?.projectIds || []; if (!ids.length) return [];
    const all = await LS('projects').all();
    return ids.map(id => all.find(p => p.id === id)).filter(Boolean);
  },
  async inspsOf(projectId) {
    return (await LS('insp').all()).filter(i => (i.projectIds || []).includes(projectId)).sort((a, b) => b.created - a.created);
  },
  // Little rounded buttons, plus one to add a link.
  chips(list, kind, addLabel) {
    return `<div class="lkchips">${list.map(x => kind === 'proj'
      ? `<button type="button" class="lkchip" data-lk-proj="${esc(x.id)}">${ic('doc')}<span>${esc(x.name)}</span></button>`
      : `<button type="button" class="lkchip" data-lk-insp="${esc(x.id)}">${ic('camera')}<span>${esc(lkName(x))}</span><small>${fmtDate(x.created)}</small></button>`).join('')}
      <button type="button" class="lkchip lkadd" data-lk-add>${ic('link')}<span>${addLabel}</span></button></div>`;
  },
  // Pick projects for one inspection.
  async pickForInsp(insp) {
    const projects = (await LS('projects').all()).filter(p => !p.archived || (insp.projectIds || []).includes(p.id));
    const site = String(insp.name || '').toLowerCase();
    const rows = projects.map(p => ({id: p.id, on: (insp.projectIds || []).includes(p.id), t: p.name,
      sub: [p.property, p.status === 'done' ? 'Complete' : p.status === 'hold' ? 'On hold' : 'Active', p.archived && 'Archived'].filter(Boolean).join(' · '),
      near: (p.property || '').toLowerCase() === site, at: p.updated || p.created}));
    const picked = await pickList('Link to projects', 'Search projects', rows, 'No projects yet. Add one in the Projects tab.');
    if (!picked) return false;
    insp.projectIds = picked; if (!picked.length) delete insp.projectIds;
    await window.InspApp.save(insp);
    dispatchEvent(new CustomEvent('links-changed'));
    return true;
  },
  // Pick inspections for one project.
  async pickForProject(p) {
    const insps = await LS('insp').all(), prop = String(p.property || '').toLowerCase();
    const rows = insps.map(i => ({id: i.id, on: (i.projectIds || []).includes(p.id), t: lkName(i), sub: fmtDate(i.created) + (i.inspector ? ' · ' + i.inspector : ''),
      near: !!prop && String(i.name || '').toLowerCase() === prop, at: i.created}));
    const picked = await pickList('Link inspections', 'Search inspections', rows, 'No inspections yet. Start one in the Inspections tab.');
    if (!picked) return false;
    for (const i of insps) {
      const has = (i.projectIds || []).includes(p.id), want = picked.includes(i.id);
      if (has === want) continue;
      const fresh = await LS('insp').get(i.id); if (!fresh) continue;
      fresh.projectIds = want ? [...(fresh.projectIds || []), p.id] : (fresh.projectIds || []).filter(x => x !== p.id);
      if (!fresh.projectIds.length) delete fresh.projectIds;
      await window.InspApp.save(fresh);
    }
    dispatchEvent(new CustomEvent('links-changed'));
    return true;
  },
};
window.Links = Links;
// A searchable tick list. Same property first, then newest. Resolves to the ticked ids, or null if cancelled.
let lkRows = [], lkDone = null;
function pickList(title, ph, rows, empty) {
  lkRows = rows.sort((a, b) => (b.on - a.on) || (b.near - a.near) || (b.at - a.at));
  $('lk-h').textContent = title; $('lk-search').placeholder = ph; $('lk-search').value = '';
  $('lk-list').dataset.empty = empty;
  drawLk(); $('lk-dlg').showModal();
  return new Promise(r => { lkDone = r; });
}
function drawLk() {
  const q = $('lk-search').value.trim().toLowerCase();
  const shown = lkRows.map((x, i) => [x, i]).filter(([x]) => !q || (x.t + ' ' + x.sub).toLowerCase().includes(q));
  $('lk-list').innerHTML = !lkRows.length ? `<p class="hint" style="padding:12px 14px;margin:0">${esc($('lk-list').dataset.empty)}</p>`
    : shown.length ? shown.map(([x, i]) => `<label><input type="checkbox" data-i="${i}"${x.on ? ' checked' : ''}><span><b>${esc(x.t)}</b><small>${esc(x.sub)}${x.near ? ' · Same property' : ''}</small></span></label>`).join('')
    : '<p class="hint" style="padding:12px 14px;margin:0">Nothing matches.</p>';
}
$('lk-search').addEventListener('input', drawLk);
$('lk-list').addEventListener('change', e => { const i = e.target.dataset.i; if (i != null) lkRows[+i].on = e.target.checked; });
const lkFinish = v => { const d = lkDone; lkDone = null; if ($('lk-dlg').open) $('lk-dlg').close(); d?.(v); };
$('lk-cancel').onclick = () => lkFinish(null);
$('lk-dlg').addEventListener('close', () => lkFinish(null));
$('lk-form').addEventListener('submit', e => { e.preventDefault(); lkFinish(lkRows.filter(x => x.on).map(x => x.id)); });

/* ---------- Import vendors from Contacts ---------- */
// Reads contact cards (.vcf), the format iPhone and Mac Contacts share and export.
function parseVcf(text) {
  const lines = text.replace(/\r\n|\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');   // unfold long lines
  const un = v => v.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();
  const out = []; let c = null;
  for (const line of lines) {
    const i = line.indexOf(':'); if (i < 0) continue;
    const head = line.slice(0, i).toUpperCase(), val = line.slice(i + 1), key = head.split(';')[0].replace(/^ITEM\d+\./, '');
    if (key === 'BEGIN') c = {tel: [], email: []};
    else if (key === 'END' && c) { out.push(c); c = null; }
    else if (!c) continue;
    else if (key === 'FN') c.fn = un(val);
    else if (key === 'N') { const [last, first] = val.split(';').map(un); c.n = [first, last].filter(Boolean).join(' '); }
    else if (key === 'ORG') c.org = un(val.split(';')[0]);
    else if (key === 'TEL') c.tel.push(un(val).replace(/^tel:/i, ''));
    else if (key === 'EMAIL') c.email.push(un(val));
    else if (key === 'NOTE') c.note = un(val);
    else if (key === 'TITLE') c.title = un(val);
  }
  return out.map(c => {
    const person = c.fn || c.n || '', company = c.org || '';
    return {company, contact: person !== company ? person : '', phone: c.tel[0] || '', email: c.email[0] || '',
      notes: [c.title && 'Title: ' + c.title, c.tel.length > 1 && 'Other phones: ' + c.tel.slice(1).join(', '), c.email.length > 1 && 'Other emails: ' + c.email.slice(1).join(', '), c.note].filter(Boolean).join('\n')};
  }).map(v => ({...v, name: vName(v)})).filter(v => v.name);
}
const toast = (...a) => window.appToast ? window.appToast(...a) : alert(a[0]);
const digits = p => String(p || '').replace(/\D/g, '').slice(-10);
async function importVendors(found, fromPicker) {
  if (!found.length) return toast('No contacts found in that file');
  const have = await vendorsAll(), names = new Set(have.map(v => v.name.toLowerCase())), phones = new Set(have.map(v => digits(v.phone)).filter(Boolean));
  const dup = v => names.has(v.name.toLowerCase()) || (digits(v.phone) && phones.has(digits(v.phone)));
  $('v-impDlg').close();
  const fresh = found.filter(v => !dup(v));
  if (!fresh.length) return toast(found.length === 1 ? `${found[0].name} is already in your vendors` : 'All of those are already in your vendors', 4000);
  // Just one: open it so a trade can be picked before saving.
  if (found.length === 1) return fillForm(fresh[0]);
  // Several: a list to search and tick. Contacts picked on purpose start ticked; a whole address book starts empty.
  chooseList = found.map(v => ({v, have: dup(v), on: !dup(v) && (fromPicker || found.length <= 10)}))
    .sort((x, y) => x.v.name.localeCompare(y.v.name));
  $('v-cSearch').value = ''; drawChoose(); $('v-chooseDlg').showModal();
}
function fillForm(v) {
  openVendorForm(null);
  for (const k of ['company', 'contact', 'phone', 'email', 'notes']) $('v-f' + k).value = v[k] || '';
  $('v-ftrade').focus();
}
let chooseList = [];
function drawChoose() {
  const q = $('v-cSearch').value.trim().toLowerCase(), qd = q.replace(/\D/g, '');
  const shown = chooseList.map((x, i) => [x, i]).filter(([x]) => !q || [x.v.company, x.v.contact, x.v.email].join(' ').toLowerCase().includes(q) || (qd.length >= 3 && digits(x.v.phone).includes(qd)));
  $('v-cList').innerHTML = shown.length ? shown.slice(0, 300).map(([x, i]) => `<label class="${x.have ? 'have' : ''}"><input type="checkbox" data-i="${i}"${x.on ? ' checked' : ''}${x.have ? ' disabled' : ''}>
      <span><b>${esc(x.v.contact || x.v.company)}</b><small>${esc([x.v.contact && x.v.company, x.v.phone, x.have && 'Already in your vendors'].filter(Boolean).join(' · ') || 'No phone')}</small></span></label>`).join('')
    : '<p class="hint" style="padding:12px 14px;margin:0">No contacts match.</p>';
  const n = chooseList.filter(x => x.on).length;
  $('v-cMeta').textContent = `${chooseList.length} contacts${shown.length < chooseList.length ? ` · ${shown.length} match` : ''}${shown.length > 300 ? ' · showing first 300, search to narrow' : ''}`;
  $('v-cAdd').textContent = n ? `Add ${n}` : 'Add'; $('v-cAdd').disabled = !n;
}
$('v-cSearch').addEventListener('input', drawChoose);
$('v-cList').addEventListener('change', e => { const i = e.target.dataset.i; if (i != null) { chooseList[+i].on = e.target.checked; drawChoose(); } });
$('v-cCancel').onclick = () => $('v-chooseDlg').close();
$('v-chooseForm').addEventListener('submit', async e => {
  e.preventDefault();
  const pick = chooseList.filter(x => x.on).map(x => x.v); $('v-chooseDlg').close();
  if (pick.length === 1) return fillForm(pick[0]);
  const added = [];
  for (const v of pick) { const rec = {id: uid(), created: Date.now(), trade: '', ...v}; await put('vendors', rec); added.push(rec); }
  vbust(); renderVendors(); dispatchEvent(new CustomEvent('vendors-changed', {}));
  toast(`Added ${added.length} vendors. Tap one and Edit to set its trade.`, 6000, {label: 'Undo', run: async () => { for (const v of added) await del('vendors', v.id); vbust(); renderVendors(); }});
});
const canPick = () => 'contacts' in navigator && 'select' in navigator.contacts;
$('v-import').onclick = () => {
  $('v-pick').classList.toggle('hidden', !canPick()); $('v-pickOff').classList.toggle('hidden', canPick());
  $('v-impDlg').showModal();
};
$('v-impClose').onclick = () => $('v-impDlg').close();
$('v-pick').onclick = async () => {
  try {
    const got = await navigator.contacts.select(['name', 'tel', 'email'], {multiple: true});
    importVendors(got.map(c => ({company: '', contact: (c.name || [])[0] || '', phone: (c.tel || [])[0] || '', email: (c.email || [])[0] || '',
      notes: (c.tel || []).length > 1 ? 'Other phones: ' + c.tel.slice(1).join(', ') : ''})).map(v => ({...v, name: v.contact})).filter(v => v.name), true);
  } catch (e) { if (e.name !== 'AbortError') toast('Could not open Contacts: ' + e.message, 4000); }
};
$('v-vcf').onclick = () => $('v-vcfIn').click();
$('v-vcfIn').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = ''; if (!files.length) return;
  try { importVendors((await Promise.all(files.map(f => f.text()))).flatMap(parseVcf)); }
  catch (err) { toast('Could not read that file: ' + err.message, 4000); }
});

/* ---------- Properties tab: one dashboard per community ---------- */
const S = k => window.SyncStores[k]?.all() || [];
async function gather() {
  const [insps, items, projects] = await Promise.all([S('insp'), S('items'), S('projects')]);
  const im = new Map(insps.map(i => [i.id, i]));
  const map = new Map();
  const at = name => {
    const key = String(name || '').trim(); if (!key) return null;
    const k = key.toLowerCase();
    if (!map.has(k)) map.set(k, {name: propOf(key)?.name || key, prop: propOf(key), open: [], fixed: 0, life: 0, projects: [], insps: new Set(), last: 0, quote: 0, cost: 0});
    return map.get(k);
  };
  for (const pr of PROPS) at(pr.name);   // every McKinley community, even with nothing logged yet
  for (const it of items) {
    const insp = im.get(it.inspId); if (!insp) continue;
    const p = at(it.site || insp.name); if (!p) continue;
    p.insps.add(insp); p.last = Math.max(p.last, insp.created);
    if (it.fixed) p.fixed++; else { p.open.push({it, insp}); if (it.flags?.includes('life')) p.life++; }
  }
  for (const i of insps) { const p = at(i.name); if (p) { p.insps.add(i); p.last = Math.max(p.last, i.created); } }
  for (const pr of projects) {
    if (pr.archived) continue;
    const p = at(pr.property); if (!p) continue;
    if (pr.status !== 'done') p.projects.push(pr);
    p.quote += +pr.quote || 0; p.cost += +pr.cost || 0;
  }
  return [...map.values()];
}
let pquery = '', curP = null;
// State and city come from the community's page address on mckinley.com (…/apartments/florida/orlando/…).
const STATES = {florida: 'Florida', michigan: 'Michigan'};
const where = p => { const m = p.prop?.url?.match(/apartments\/([^/]+)\/([^/]+)\//); if (!m) return {state: 'Other', city: ''};
  const cap = w => w.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  return {state: STATES[m[1]] || cap(m[1]), city: cap(m[2])}; };
async function renderProps() {
  const q = pquery.toLowerCase();
  const list = (await gather()).filter(p => !q || [p.name, p.prop?.address, where(p).city, where(p).state].join(' ').toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  const groups = new Map();
  for (const p of list) { const st = where(p).state; if (!groups.has(st)) groups.set(st, []); groups.get(st).push(p); }
  const order = [...groups.keys()].sort((a, b) => (a === 'Other') - (b === 'Other') || a.localeCompare(b));
  $('pr-list').innerHTML = list.length ? order.map(st => `<h3 class="sec-h">${esc(st)} <small class="cnt">${groups.get(st).length}</small></h3>` + groups.get(st).map(p => `<button class="card pcard" data-name="${esc(p.name)}">
      ${p.prop?.img ? `<img src="${esc(p.prop.img)}" alt="" loading="lazy" onerror="this.remove()">` : `<span class="pimg">${ic('building')}</span>`}
      <span class="pb"><b>${esc(p.name)}</b>
        <span class="stats"><span class="${p.open.length ? 'warn' : ''}">${p.open.length} open issue${p.open.length === 1 ? '' : 's'}</span>${p.life ? `<span class="bad">${p.life} life safety</span>` : ''}<span>${p.projects.length} active project${p.projects.length === 1 ? '' : 's'}</span></span>
        <small>${[where(p).city, p.last ? 'Last inspection ' + fmtDate(p.last) : 'No inspections yet'].filter(Boolean).join(' · ')}</small></span>${ic('chev-r').replace('class="ic"', 'class="ic chev"')}
    </button>`).join('')).join('')
    : `<div class="empty"><div class="eic">${ic('building')}</div><p>${pquery ? 'Nothing matches' : 'No properties yet'}</p><p>${pquery ? '' : 'Properties show up here once they have an inspection or a project.'}</p></div>`;
}
$('pr-search').addEventListener('input', e => { pquery = e.target.value.trim(); renderProps(); });
$('pr-list').addEventListener('click', e => { const b = e.target.closest('.pcard'); if (b) openProp(b.dataset.name); });
function showProp(on) {
  $('pr-home').classList.toggle('hidden', on); $('pr-detail').classList.toggle('hidden', !on);
  $('pr-back').classList.toggle('hidden', !on); $('pr-logo').classList.toggle('hidden', on);
  $('pr-title').classList.toggle('hidden', !on); scrollTo(0, 0);
}
const thumbs = new Map();
const thumb = b => { if (!b) return ''; let u = thumbs.get(b); if (!u) { u = URL.createObjectURL(b); thumbs.set(b, u); } return u; };
async function openProp(name) {
  const p = (await gather()).find(x => x.name === name); if (!p) return;
  curP = name;
  $('pr-title').textContent = p.name;
  const insps = [...p.insps].sort((a, b) => b.created - a.created);
  const open = p.open.sort((a, b) => (b.it.flags?.includes('life') - a.it.flags?.includes('life')) || a.it.created - b.it.created);
  const vids = new Set([...open.map(x => x.it.vendorId), ...p.projects.map(x => x.vendorId)].filter(Boolean));
  const vendors = (await vendorsAll()).filter(v => vids.has(v.id));
  const due = p.projects.filter(x => x.due).sort((a, b) => a.due.localeCompare(b.due));
  $('pr-body').innerHTML = `
    <div class="card phead">${p.prop?.img ? `<img src="${esc(p.prop.img)}" alt="" onerror="this.remove()">` : ''}<div><b>${esc(p.name)}</b>${p.prop ? `<span>${esc(p.prop.address)}</span>` : ''}</div></div>
    <div class="tiles">
      <div class="tile ${p.open.length ? 'warn' : ''}"><b>${p.open.length}</b><span>Open issues</span></div>
      <div class="tile ${p.life ? 'bad' : ''}"><b>${p.life}</b><span>Life safety open</span></div>
      <div class="tile"><b>${p.projects.length}</b><span>Active projects</span></div>
      <div class="tile"><b>${p.fixed}</b><span>Issues fixed</span></div>
    </div>
    <p class="meta" style="margin:0 4px 6px">${p.last ? 'Last inspection ' + fmtDate(p.last) : 'No inspections yet'}${p.quote || p.cost ? ` · Project quotes ${money(p.quote)} · spent ${money(p.cost)}` : ''}${due.length ? ` · Next due: ${esc(due[0].name)} (${new Date(due[0].due + 'T12:00').toLocaleDateString([], {month: 'short', day: 'numeric'})})` : ''}</p>
    <h3 class="sec-h">Open issues (${open.length})</h3>
    ${open.length ? `<div class="card plist">${open.slice(0, 60).map(({it, insp}) => `<button class="prow" data-insp="${esc(insp.id)}" data-item="${esc(it.id)}">
        ${it.photo ? `<img src="${thumb(it.photo)}" alt="">` : ''}<span><b>${esc(it.note || 'No notes')}</b><small>${it.flags?.includes('life') ? '<em class="bad">Life Safety</em> · ' : ''}${it.unit ? esc(it.unit) + ' · ' : ''}${fmtDate(it.created)} · ${esc(insp.title || insp.name)}</small></span></button>`).join('')}</div>`
      : '<p class="hint" style="margin:0 4px">Nothing open. Nice work.</p>'}
    <h3 class="sec-h">Active projects (${p.projects.length})</h3>
    ${p.projects.length ? `<div class="card plist">${p.projects.map(x => `<button class="prow" data-proj="${esc(x.id)}"><span><b>${esc(x.name)}</b><small>${x.status === 'hold' ? 'On hold' : 'Active'}${x.owner ? ' · ' + esc(x.owner) : ''}${x.due ? ' · Due ' + new Date(x.due + 'T12:00').toLocaleDateString([], {month: 'short', day: 'numeric'}) : ''}</small></span></button>`).join('')}</div>`
      : '<p class="hint" style="margin:0 4px">No active projects.</p>'}
    <h3 class="sec-h">Inspections (${insps.length})</h3>
    ${insps.length ? `<div class="card plist">${insps.slice(0, 30).map(i => `<button class="prow" data-insp="${esc(i.id)}"><span><b>${esc(i.title || i.name)}</b><small>${fmtDate(i.created)}${i.inspector ? ' · ' + esc(i.inspector) : ''}</small></span></button>`).join('')}</div>`
      : '<p class="hint" style="margin:0 4px">No inspections yet.</p>'}
    ${vendors.length ? `<h3 class="sec-h">Vendors on open work</h3>${vendors.map(v => window.Vendors.chip(v)).join('')}` : ''}`;
  if ($('pr-detail').classList.contains('hidden')) { showProp(true); history.pushState({pr: name}, ''); }
}
$('pr-body').addEventListener('click', e => {
  if (e.target.closest('a')) return;
  const b = e.target.closest('.prow'); if (!b) return;
  if (b.dataset.proj) goProject(b.dataset.proj); else goIssue(b.dataset.insp, b.dataset.item);
});
$('pr-back').onclick = () => history.back();
addEventListener('popstate', () => { if (!$('pr-detail').classList.contains('hidden')) { curP = null; showProp(false); renderProps(); } });

/* ---------- jumping to an issue or a project ---------- */
function goIssue(inspId, itemId) { window.switchApp('insp'); window.InspApp?.open(inspId, itemId); }
function goProject(id) { window.switchApp('proj'); window.ProjApp?.open(id); }

/* ---------- keep screens current ---------- */
function refresh() {
  if (!$('vendApp').classList.contains('hidden')) renderVendors();
  if (!$('propApp').classList.contains('hidden')) curP ? openProp(curP) : renderProps();
}
addEventListener('app-switch', e => {
  if (e.detail === 'vend') renderVendors();
  if (e.detail === 'prop') { if (curP) { curP = null; showProp(false); } renderProps(); }
});
addEventListener('sync-pulled', e => { if ((e.detail || []).includes('vendors')) vbust(); if (!document.querySelector('dialog[open]')) refresh(); });

/* ---------- backup hooks (used by the Backup card) ---------- */
window.moreBackup = {
  dump: async () => ({vendors: await all('vendors'), checklists: await all('checklists')}),
  async restore(data) {
    let n = 0;
    for (const k of SYNCED) {
      const have = new Set((await all(k)).map(x => x.id));
      for (const x of data?.[k] || []) if (!have.has(x.id)) { await put(k, x); n++; }
    }
    vbust(); return n;
  },
};
}
