// "Ask Claude" photo review: sends one photo plus what the app knows about it (property, unit,
// notes, labels) to Claude and shows advice on the course of action for an apartment community.
// The API key is entered once and kept only on this iPhone (never synced, never in backups).
// The app has no build step, so this calls the Messages API over plain HTTPS instead of the SDK.
'use strict';
{
const API = 'https://api.anthropic.com/v1/messages';
const MODEL = 'claude-opus-5-5';
const KEY = 'claudeKey';
const getKey = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

const SYSTEM = `You are an experienced multifamily maintenance and facilities advisor. You help the facilities manager of a company that owns and runs apartment communities decide how to handle issues found on inspections and projects: units, breezeways, stairs, roofs, parking lots, pools, amenities, mechanical rooms and grounds.

Look at the photo and the details given, then answer in this order, using these exact headings:

**What I see** - one to three sentences on the visible condition. If the photo is unclear or doesn't show enough, say so and say what other photo or information would help.
**Likely cause** - the most probable cause, and any other realistic one.
**Urgency** - start with exactly one of: Emergency (act now), Urgent (within 24-72 hours), Routine (schedule it), Monitor. Then one sentence on why. Treat resident safety, fire and life safety, active water intrusion, electrical hazards, gas, structural concerns, trip and fall hazards, and anything affecting habitability as higher urgency.
**Recommended action** - numbered steps. Say who should do each: the in-house maintenance team, or a licensed vendor (name the trade: plumber, electrician, roofer, HVAC, fire protection, pest control, paving, etc.). Include making the area safe first when that applies.
**Parts and materials** - only if the in-house team can do it; a short list.
**Rough cost** - a broad range for typical US pricing, labeled as an estimate that varies by market and scope.
**Before closing it out** - how to confirm it's fixed, what to document, and whether to notify residents or management.

Be practical and specific, as a seasoned maintenance supervisor would be. Don't overstate certainty from a single photo. Mention when local code, permits, or a licensed professional is required. Keep the whole answer under about 300 words. Plain text with those bold headings and simple "-" or numbered lists; no tables.`;

/* ---------- markup (added once) ---------- */
document.body.insertAdjacentHTML('beforeend', `
<dialog id="aiDlg">
  <form class="sheet" method="dialog" id="aiForm">
    <h2>Ask Claude</h2>
    <div class="ai-top"><img id="aiImg" alt="Photo to review"><div class="ai-ctx" id="aiCtx"></div></div>
    <div id="aiSetup" class="hidden">
      <p class="hint" style="margin:0 4px 10px">To use photo review, add your Claude API key once. It is saved only on this iPhone.</p>
      <ol class="hint ai-steps">
        <li>On a computer, go to <b>platform.claude.com</b> and sign in or create an account (separate from a Claude.ai chat account).</li>
        <li>Add a payment method under <b>Billing</b>. Each photo review costs a few cents.</li>
        <li>Open <b>API keys</b>, tap <b>Create key</b>, and copy it.</li>
        <li>Paste it below. Tip: send it to yourself in a note to paste on your iPhone, then delete the note.</li>
      </ol>
      <label for="aiKey">Claude API key</label>
      <input id="aiKey" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="sk-ant-…">
      <button type="button" class="primary" id="aiKeySave" style="width:100%;margin-top:12px">Save key</button>
    </div>
    <div id="aiAsk">
      <label for="aiQ">Question (optional)</label>
      <textarea id="aiQ" placeholder="e.g. Can our maintenance tech fix this, or do we need a vendor?" style="min-height:70px"></textarea>
      <button type="button" class="primary" id="aiGo" style="width:100%;margin-top:12px"><svg class="ic" aria-hidden="true"><use href="#i-spark"/></svg>Review this photo</button>
    </div>
    <div id="aiBusy" class="ai-busy hidden"><span class="spin"></span>Claude is looking at the photo… this takes about 20-40 seconds.</div>
    <div id="aiOut" class="ai-out hidden"></div>
    <p class="hint hidden" id="aiNote" style="margin:8px 4px 0">AI guidance can be wrong. Use your judgment and a licensed professional where required.</p>
    <div class="row foot hidden" id="aiActs"><button type="button" id="aiCopy"><svg class="ic" aria-hidden="true"><use href="#i-copy"/></svg>Copy</button><button type="button" class="primary" id="aiSave"></button></div>
    <button type="button" class="close" id="aiClose">Close</button>
    <button type="button" class="linkish" id="aiKeyChange">Change or remove API key</button>
  </form>
</dialog>`);
const $ = id => document.getElementById(id);

// Light formatting for the answer: **bold**, "- " bullets and "1. " steps; everything escaped first.
function render(text) {
  const lines = esc(text.trim()).split('\n');
  let html = '', list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const l = raw.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    let m;
    if ((m = l.match(/^\s*[-•]\s+(.*)/))) { if (list !== 'ul') { close(); html += '<ul>'; list = 'ul'; } html += `<li>${m[1]}</li>`; }
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== 'ol') { close(); html += '<ol>'; list = 'ol'; } html += `<li>${m[1]}</li>`; }
    else { close(); if (l.trim()) html += `<p>${l}</p>`; }
  }
  close();
  return html;
}

// Any image (JPEG, PNG, HEIC, large photos) -> a JPEG no bigger than 1568 px on its long side, as base64.
async function toJpeg64(blob) {
  let bmp;
  try { bmp = await createImageBitmap(blob, {imageOrientation: 'from-image'}); }
  catch { bmp = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('This photo could not be read')); i.src = URL.createObjectURL(blob); }); }
  const k = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', 0.85);
  return url.slice(url.indexOf(',') + 1);
}

async function call(key, body, withFallback) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 150000);
  try {
    const headers = {'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true'};
    if (withFallback) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    return await fetch(API, {method: 'POST', headers, signal: ctl.signal,
      body: JSON.stringify(withFallback ? {...body, fallbacks: 'default'} : body)});
  } finally { clearTimeout(t); }
}

async function review(blob, context, question) {
  const key = getKey();
  const data = await toJpeg64(blob);
  const text = [context && 'Details from the inspection app:\n' + context, question ? 'My question: ' + question : 'What should we do about this?'].filter(Boolean).join('\n\n');
  const body = {
    model: MODEL, max_tokens: 16000, system: SYSTEM,
    output_config: {effort: 'medium'},
    messages: [{role: 'user', content: [{type: 'image', source: {type: 'base64', media_type: 'image/jpeg', data}}, {type: 'text', text}]}],
  };
  let r;
  try {
    r = await call(key, body, true);
    // If the account can't use automatic fallbacks, ask again without them.
    if (r.status === 400) { const e = await r.clone().json().catch(() => null); if (/fallback|beta/i.test(e?.error?.message || '')) r = await call(key, body, false); }
  } catch (e) { throw new Error(e.name === 'AbortError' ? 'Claude took too long to answer. Try again.' : "Can't reach Claude. Check your internet connection."); }
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    const msg = j?.error?.message || '';
    if (r.status === 401) throw new Error('Claude did not accept the API key. Tap "Change or remove API key" to fix it.');
    if (r.status === 402 || /credit|billing/i.test(msg)) throw new Error('Your Claude account needs credit. Add a payment method or credits at platform.claude.com.');
    if (r.status === 429) throw new Error('Too many requests right now. Wait a minute and try again.');
    if (r.status === 529 || r.status >= 500) throw new Error('Claude is busy right now. Try again in a minute.');
    throw new Error('Claude could not review this photo' + (msg ? ': ' + msg : '.'));
  }
  if (j.stop_reason === 'refusal') throw new Error('Claude declined to review this photo. Try a different photo or add a question with more detail.');
  const out = (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  if (!out) throw new Error('Claude did not return an answer. Try again.');
  return out;
}

/* ---------- the sheet ---------- */
let job = null, answer = '', imgUrl = null;
const plain = t => t.replace(/\*\*(.+?)\*\*/g, '$1');   // notes and copies read better without the ** marks
function show(part) {
  const key = !!getKey();
  $('aiSetup').classList.toggle('hidden', key && part !== 'setup');
  $('aiAsk').classList.toggle('hidden', !key || part === 'setup' || part === 'busy' || part === 'done');
  $('aiBusy').classList.toggle('hidden', part !== 'busy');
  $('aiOut').classList.toggle('hidden', part !== 'done' && part !== 'error');
  $('aiNote').classList.toggle('hidden', part !== 'done');
  $('aiActs').classList.toggle('hidden', part !== 'done');
  $('aiKeyChange').classList.toggle('hidden', !key || part === 'setup');
  $('aiSave').classList.toggle('hidden', !job?.save);
}
// opts: {blob, context: "lines of text", title, save: {label, run(text)}}
window.ClaudeReview = {
  hasKey: () => !!getKey(),
  open(opts) {
    job = opts; answer = '';
    if (imgUrl) URL.revokeObjectURL(imgUrl);
    imgUrl = URL.createObjectURL(opts.blob); $('aiImg').src = imgUrl;
    $('aiCtx').textContent = opts.title || '';
    $('aiQ').value = ''; $('aiKey').value = ''; $('aiOut').innerHTML = '';
    if (opts.save) $('aiSave').textContent = opts.save.label;
    show(getKey() ? 'ask' : 'setup');
    $('aiDlg').showModal();
  },
  settings() { job = null; $('aiImg').removeAttribute('src'); $('aiCtx').textContent = ''; $('aiKey').value = ''; show('setup'); $('aiDlg').showModal(); },
};
$('aiKeySave').onclick = () => {
  const k = $('aiKey').value.trim();
  if (!/^sk-ant-/.test(k) || k.length < 30) { $('aiKey').focus(); return; }
  try { localStorage.setItem(KEY, k); } catch {}
  $('aiKey').value = '';
  dispatchEvent(new Event('claude-key'));
  if (job) show('ask'); else $('aiDlg').close();
};
$('aiKeyChange').onclick = () => {
  if (getKey() && confirm('Remove the saved Claude API key from this iPhone?')) { try { localStorage.removeItem(KEY); } catch {} dispatchEvent(new Event('claude-key')); }
  show('setup');
};
$('aiGo').onclick = async () => {
  if (!job) return;
  document.activeElement?.blur();
  show('busy');
  try {
    answer = await review(job.blob, job.context, $('aiQ').value.trim());
    $('aiOut').innerHTML = render(answer);
    show('done');
  } catch (e) {
    $('aiOut').innerHTML = `<p class="ai-err">${esc(e.message)}</p>`;
    show('error'); $('aiAsk').classList.remove('hidden');
    $('aiGo').lastChild.textContent = 'Try again';
  }
};
$('aiCopy').onclick = async () => { try { await navigator.clipboard.writeText(plain(answer)); $('aiCopy').lastChild.textContent = 'Copied'; setTimeout(() => { $('aiCopy').lastChild.textContent = 'Copy'; }, 1500); } catch {} };
$('aiSave').onclick = async () => { if (job?.save && answer) { await job.save.run(plain(answer)); $('aiDlg').close(); } };
$('aiClose').onclick = () => $('aiDlg').close();
$('aiDlg').addEventListener('close', () => { $('aiGo').lastChild.textContent = 'Review this photo'; });
}
