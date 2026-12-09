// One Device UI, shared by the laptop dashboard (Electron, ?desk=1) and the phone browser.
import { spring, flipCapture, flipPlay, enter, leave, flyTo, reduced } from './motion.js';

const $ = (s, r = document) => r.querySelector(s);
const isDesk = new URLSearchParams(location.search).has('desk') && !!window.desk;
document.body.classList.add(isDesk ? 'desk' : 'phone');
if (isDesk && window.desk.platform === 'darwin') document.body.classList.add('mac');

// ---------- identity & key ----------
// The pairing arrives in the QR link (#r=ROOM&k=KEY) or in the app's own address (?p=ROOM.KEY).
const hashP = new URLSearchParams(location.hash.slice(1));
let inK = hashP.get('k'), inR = hashP.get('r');
const qP = new URLSearchParams(location.search).get('p');
if (!inK && !isDesk && qP && /^[\w-]*\.[\w-]+$/.test(qP)) [inR, inK] = qP.split('.');
if (inK) {
  localStorage.setItem('od.key', inK);
  if (inR) localStorage.setItem('od.room', inR);
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}
const KEY = localStorage.getItem('od.key');
// Opened from the hosted site: talk to the laptop through its private relay room (works on any network).
// Opened from the laptop's LAN address (plain http): talk to it directly (works with no internet at all).
const ROOM = localStorage.getItem('od.room');
const VIA_RELAY = !isDesk && location.protocol === 'https:' && !!ROOM;
const BASE = VIA_RELAY ? `/r/${ROOM}` : '';
// iPhone home-screen apps get their own storage, separate from Safari and Chrome, and open the address they
// were added from. So the pairing lives in the page address and the install manifest: "Add to Home Screen"
// then carries it, and the home-screen app is paired from its very first launch.
const PAIR_Q = !isDesk && KEY ? `${VIA_RELAY ? ROOM : ''}.${KEY}` : '';
const pairedHome = () => (PAIR_Q ? `/?p=${PAIR_Q}` : '/');
if (PAIR_Q) {
  const q = new URLSearchParams(location.search); q.set('p', PAIR_Q);
  history.replaceState(null, '', '/?' + q.toString().replace(/%7E/g, '~'));
  document.querySelector('link[rel=manifest]')?.setAttribute('href', `/app.webmanifest?p=${encodeURIComponent(PAIR_Q)}`);
}
const unpair = () => { localStorage.removeItem('od.key'); localStorage.removeItem('od.room'); location.replace('/'); };
let hubOnline = true;
const DEVICE = (() => {
  if (isDesk) return { id: 'laptop', name: 'This laptop', type: 'laptop' };
  let id = localStorage.getItem('od.id');
  if (!id) { id = crypto.randomUUID?.() || String(Math.random()).slice(2); localStorage.setItem('od.id', id); }
  const ua = navigator.userAgent;
  const name = localStorage.getItem('od.name') || (/iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : 'Phone');
  return { id, name, type: 'phone' };
})();
const headers = (extra = {}) => ({ 'x-key': KEY, 'x-device-id': encodeURIComponent(DEVICE.id), 'x-device-name': encodeURIComponent(DEVICE.name), ...extra });
const itemUrl = (id, dl) => `${BASE}/api/item/${id}?k=${encodeURIComponent(KEY)}${dl ? '&dl=1' : ''}`;

// ---------- state ----------
const feed = $('#feed');
const items = new Map();   // id -> item
const nodes = new Map();   // id -> <li>
const pending = new Map(); // id -> {name,total,received,...}
let presence = [], paired = [], lan = null;

// ---------- formatting ----------
const fmtBytes = (n) => { if (!n && n !== 0) return ''; const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (n >= 1024 && i < 3) { n /= 1024; i++; } return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`; };
const ago = (ts) => {
  const s = (Date.now() - ts) / 1000;
  if (s < 45) return 'Just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + time;
};
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const linkify = (s) => esc(s).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
const looksLikeCode = (s) => /[{};=<>]|^\s{2,}\S/m.test(s) && s.split('\n').length > 2;
const ext = (n) => (n.match(/\.([a-z0-9]{1,5})$/i)?.[1] || 'file').slice(0, 4);
const kindOf = (it) => it.kind === 'text' ? 'text' : /^image\//.test(it.mime) && !/heic|heif/.test(it.mime) ? 'image' : /^video\//.test(it.mime) ? 'video' : 'file';
const mine = (it) => isDesk ? it.fromType === 'laptop' : it.deviceId === DEVICE.id;

const ICON = {
  laptop: '<svg viewBox="0 0 16 16"><rect x="2.5" y="3" width="11" height="7.5" rx="1.5"/><path d="M1 13h14"/></svg>',
  phone: '<svg viewBox="0 0 16 16"><rect x="4.5" y="1.5" width="7" height="13" rx="2"/><path d="M7 12h2"/></svg>',
  copy: '<svg viewBox="0 0 16 16"><rect x="5" y="5" width="9" height="9" rx="2"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"/></svg>',
  check: '<svg viewBox="0 0 16 16"><path d="M3 8.5l3.2 3L13 4.5"/></svg>',
  save: '<svg viewBox="0 0 16 16"><path d="M8 2v8.5M4.5 7 8 10.5 11.5 7M2.5 13.5h11"/></svg>',
  folder: '<svg viewBox="0 0 16 16"><path d="M1.8 5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.4 1.6h5.4a1.5 1.5 0 0 1 1.5 1.5v5.4a1.5 1.5 0 0 1-1.5 1.5H3.3A1.5 1.5 0 0 1 1.8 12z"/></svg>',
  open: '<svg viewBox="0 0 16 16"><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"/></svg>',
  trash: '<svg viewBox="0 0 16 16"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9a1 1 0 0 0 1 .9h4.6a1 1 0 0 0 1-.9L12 4"/></svg>',
  more: '<svg viewBox="0 0 16 16"><path d="M8 3v.01M8 8v.01M8 13v.01" stroke-width="2.4"/></svg>',
};

// ---------- card rendering ----------
function originHtml(it) {
  const laptop = it.fromType === 'laptop';
  const label = laptop ? (isDesk ? 'This laptop' : 'Laptop') : (mine(it) ? 'This phone' : esc(it.from || 'Phone'));
  return `<span class="origin">${laptop ? ICON.laptop : ICON.phone}${label}</span>`;
}
function actionsHtml(it) {
  const k = kindOf(it), a = [];
  const btn = (act, icon, label) => `<button class="act" data-act="${act}" type="button">${icon}<span class="lbl">${label}</span></button>`;
  if (k === 'text') a.push(btn('copy', ICON.copy, 'Copy'));
  if (isDesk) {
    if (k === 'image') a.push(btn('copy', ICON.copy, 'Copy'));
    if (k !== 'text') { a.push(btn('open', ICON.open, 'Open')); a.push(btn('reveal', ICON.folder, 'Show')); }
  } else if (k !== 'text') a.push(btn('save', ICON.save, 'Save'));
  a.push(`<button class="act" data-act="delete" type="button" aria-label="Remove">${ICON.trash}</button>`);
  return `<div class="actions">${a.join('')}</div>`;
}
function bodyHtml(it) {
  const k = kindOf(it);
  if (k === 'text') return `<div class="text-body${looksLikeCode(it.text) ? ' code' : ''}">${linkify(it.text)}</div>`;
  if (k === 'image') return `<div class="media"><img alt="${esc(it.name)}" src="${itemUrl(it.id)}" decoding="async" loading="lazy" draggable="${isDesk}"></div>`;
  if (k === 'video') return `<div class="media"><video src="${itemUrl(it.id)}#t=0.1" preload="metadata" controls playsinline></video></div>`;
  return `<div class="file-row"><span class="file-ico">${esc(ext(it.name))}</span><div><div class="file-name">${esc(it.name)}</div><div class="file-size">${fmtBytes(it.size)}</div></div></div>`;
}
function metaHtml(it) {
  const bits = [originHtml(it), '<span class="sep"></span>', `<time data-ts="${it.ts}">${ago(it.ts)}</time>`];
  if (it.kind === 'file' && kindOf(it) !== 'file') bits.push('<span class="sep size-sep"></span>', `<span class="size">${fmtBytes(it.size)}</span>`);
  return `<div class="meta">${bits.join('')}${actionsHtml(it)}</div>`;
}
function fillCard(li, it) {
  li.className = `card ${it.fromType === 'laptop' ? 'from-laptop' : 'from-phone'} k-${kindOf(it)}`;
  li.dataset.id = it.id;
  li.innerHTML = metaHtml(it) + bodyHtml(it);
  const img = li.querySelector('img');
  if (img) { const done = () => img.classList.add('loaded'); img.complete && img.naturalWidth ? done() : img.addEventListener('load', done, { once: true }); }
  if (isDesk && it.kind === 'file') li.draggable = true;
}
function makeCard(it) { const li = document.createElement('li'); fillCard(li, it); return li; }

function pendingHtml(p) {
  const pct = p.total ? Math.min(100, (p.received / p.total) * 100) : 0;
  const preview = p.localUrl && /^image\//.test(p.mime || '') ? `<div class="media"><img class="loaded" src="${p.localUrl}" alt=""></div>` : '';
  const dir = p.fromType === 'laptop' || p.mineUpload ? 'Sending' : 'Receiving';
  return `<div class="meta">${originHtml(p)}<span class="sep"></span><span class="stat">${dir} · ${p.total ? Math.round(pct) + '%' : fmtBytes(p.received)}</span></div>
    ${preview || `<div class="file-row"><span class="file-ico">${esc(ext(p.name))}</span><div><div class="file-name">${esc(p.name)}</div><div class="file-size">${fmtBytes(p.received)} of ${fmtBytes(p.total)}</div></div></div>`}
    <div class="progress"><i style="width:${pct}%"></i></div>`;
}

// ---------- feed operations (all layout changes animate with FLIP springs) ----------
function updateEmpty() { const has = feed.children.length > 0; $('#empty').hidden = has; $('#btn-clear').style.visibility = has ? '' : 'hidden'; }
function insertTop(li, { glow = false } = {}) {
  const snap = flipCapture(feed.children);
  feed.prepend(li);
  flipPlay(snap);
  enter(li);
  if (glow) { li.classList.add('arrived'); setTimeout(() => li.classList.remove('arrived'), 1700); }
  if (feed.scrollTop < 200) feed.scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' });
  updateEmpty();
}
function addItem(it, { animate = true } = {}) {
  items.set(it.id, it);
  const existing = nodes.get(it.id);
  if (existing) { // a pending transfer finished: morph it in place into the final card
    pending.delete(it.id);
    const h0 = existing.offsetHeight;
    const snap = flipCapture(feed.children);
    fillCard(existing, it);
    const h1 = existing.offsetHeight;
    flipPlay(snap);
    existing.animate([{ height: h0 + 'px' }, { height: h1 + 'px' }], { duration: 420, easing: spring.soft });
    existing.querySelector('.meta')?.insertAdjacentHTML('beforeend', '');
    const stat = existing.querySelector('time');
    stat?.insertAdjacentHTML('beforebegin', `<svg class="check" viewBox="0 0 16 16"><path d="M3 8.5l3.2 3L13 4.5"/></svg>`);
    existing.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.015)' }, { transform: 'scale(1)' }], { duration: 500, easing: spring.bouncy });
    if (!mine(it)) { existing.classList.add('arrived'); setTimeout(() => existing.classList.remove('arrived'), 1700); }
    return;
  }
  const li = makeCard(it);
  nodes.set(it.id, li);
  if (animate) insertTop(li, { glow: !mine(it) }); else { feed.append(li); }
  updateEmpty();
}
function showPending(id, p) {
  let li = nodes.get(id);
  const prev = pending.get(id) || {};
  p = { ...prev, ...p, received: Math.max(prev.received || 0, p.received || 0) };
  pending.set(id, p);
  if (!li) {
    li = document.createElement('li');
    li.className = `card pending ${p.fromType === 'laptop' ? 'from-laptop' : 'from-phone'}`;
    li.dataset.id = id;
    li.innerHTML = pendingHtml(p);
    nodes.set(id, li);
    insertTop(li, { glow: false });
    return li;
  }
  if (!li.classList.contains('pending')) return li;
  const pct = p.total ? Math.min(100, (p.received / p.total) * 100) : 0;
  li.querySelector('.progress i').style.width = pct + '%';
  li.querySelector('.stat').textContent = `${p.fromType === 'laptop' || p.mineUpload ? 'Sending' : 'Receiving'} · ${p.total ? Math.round(pct) + '%' : fmtBytes(p.received)}`;
  const fs = li.querySelector('.file-size'); if (fs) fs.textContent = `${fmtBytes(p.received)} of ${fmtBytes(p.total)}`;
  return li;
}
async function removeNode(id) {
  const li = nodes.get(id);
  items.delete(id); nodes.delete(id); pending.delete(id);
  if (!li) return;
  await leave(li);
  const snap = flipCapture(feed.children);
  li.remove();
  flipPlay(snap);
  updateEmpty();
}
function renderAll(list) {
  feed.innerHTML = ''; items.clear(); nodes.clear();
  list.forEach((it) => addItem(it, { animate: false }));
  [...feed.children].slice(0, 14).forEach((li, i) => enter(li, i * 28));
  updateEmpty();
}
setInterval(() => document.querySelectorAll('time[data-ts]').forEach((t) => (t.textContent = ago(+t.dataset.ts))), 30000);

// ---------- live connection ----------
let ws, retry = 0, retryTimer = 0;
function connect() {
  const u = new URL(BASE + '/ws', location.href);
  u.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  u.search = new URLSearchParams({ k: KEY, d: DEVICE.id, n: DEVICE.name, t: DEVICE.type });
  ws = new WebSocket(u);
  ws.onopen = () => { retry = 0; };
  ws.onmessage = (e) => {
    if (e.data === 'pong') return;
    const m = JSON.parse(e.data);
    if (m.paired) paired = m.paired;
    if (m.lan) lan = m.lan;
    if (m.type === 'hello') { renderAll(m.history); setPresence(m.presence, true); }
    else if (m.type === 'presence') setPresence(m.presence, true);
    else if (m.type === 'hub') { hubOnline = m.online; setPresence(presence, true); }
    else if (m.type === 'item') addItem(m.item);
    else if (m.type === 'remove') removeNode(m.id);
    else if (m.type === 'clear') [...nodes.keys()].forEach(removeNode);
    else if (m.type === 'progress') showPending(m.id, m);
    else if (m.type === 'progress-failed') removeNode(m.id);
  };
  ws.onclose = (e) => {
    setPresence([], false);
    if (e.code === 4001) return unpair();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, Math.min(8000, 400 * 2 ** retry++));
  };
}
// iPhone freezes web pages in the background and their connection silently dies.
// Coming back to the app: reconnect at once, or check that the open connection still answers.
function wake() {
  if (!KEY || document.visibilityState !== 'visible') return;
  if (!ws || ws.readyState > 1) { clearTimeout(retryTimer); retry = 0; connect(); return; }
  if (ws.readyState !== 1) return;
  const s = ws; let alive = false;
  s.addEventListener('message', () => { alive = true; }, { once: true });
  try { s.send('ping'); } catch {}
  setTimeout(() => { if (!alive && s === ws) { retry = 0; s.close(); } }, 2500);
}
document.addEventListener('visibilitychange', wake);
addEventListener('pageshow', (e) => e.persisted && wake());
addEventListener('online', wake);
function setPresence(list, online) {
  const el = $('#presence'), label = el.querySelector('.presence-label');
  const prevCount = presence.length;
  presence = list;
  el.classList.toggle('on', online && (isDesk ? list.length > 0 : true));
  el.classList.toggle('off', !online);
  let text;
  if (!online) text = isDesk ? 'Starting…' : 'Reconnecting…';
  else if (isDesk) text = list.length ? `${[...new Set(list.map((d) => d.name))].join(', ')} connected` : paired.length ? `${paired.join(', ')} ready` : 'No phone connected';
  else text = hubOnline ? (VIA_RELAY ? 'Laptop connected · anywhere' : 'Laptop connected') : 'Laptop is offline';
  if (!isDesk && !hubOnline) { el.classList.remove('on'); el.classList.add('off'); }
  if (label.textContent !== text) {
    label.textContent = text;
    el.animate([{ transform: 'scale(.94)' }, { transform: 'scale(1)' }], { duration: 500, easing: spring.bouncy });
  }
  if (isDesk) $('#drop-target').textContent = list[0]?.name || 'your phone';
  if (isDesk && list.length > prevCount && $('#sheet').dataset.kind === 'pair') { closeSheet(); toast(`${list.at(-1).name} connected`); }
}

// ---------- sending ----------
function uid() { return crypto.randomUUID?.() || ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) => (c ^ (Math.random() * 16) >> (c / 4)).toString(16)); }
async function sendText(text) {
  text = text.replace(/\s+$/, '');
  if (!text.trim()) return;
  const r = await fetch(BASE + '/api/text', { method: 'POST', headers: headers({ 'content-type': 'text/plain;charset=utf-8' }), body: text });
  if (!r.ok) throw new Error('send failed');
  haptic();
}
const PART = 8 * 1024 * 1024; // resumable parts: a dropped connection only re-sends the last 8 MB
function postPart(id, file, offset, end, onProgress) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', BASE + '/api/file');
    const h = headers({ 'x-filename': encodeURIComponent(file.name), 'x-upload-id': id, 'x-offset': String(offset), 'x-total': String(file.size), 'x-final': end >= file.size ? '1' : '0' });
    for (const [k, v] of Object.entries(h)) xhr.setRequestHeader(k, v);
    if (isDesk) xhr.setRequestHeader('x-from', 'laptop');
    xhr.upload.onprogress = (e) => onProgress(offset + e.loaded);
    xhr.onload = () => { let body = {}; try { body = JSON.parse(xhr.responseText); } catch {} resolve({ status: xhr.status, body }); };
    xhr.onerror = () => resolve({ status: 0, body: {} });
    xhr.send(file.slice(offset, end));
  });
}
async function uploadFile(file, fromRect) {
  const id = uid();
  const localUrl = /^image\//.test(file.type) ? URL.createObjectURL(file) : null;
  const p = { name: file.name, total: file.size, received: 0, mime: file.type, fromType: isDesk ? 'laptop' : 'phone', deviceId: DEVICE.id, from: DEVICE.name, mineUpload: true, localUrl };
  const li = showPending(id, p);
  if (fromRect) flyTo(fromRect, li, localUrl, file.name);
  let offset = 0, failures = 0;
  for (;;) {
    const end = Math.min(file.size, offset + PART);
    const r = await postPart(id, file, offset, end, (n) => showPending(id, { received: n, total: file.size }));
    if (r.status === 200) { failures = 0; if (end >= file.size) break; offset = end; continue; }
    if (r.status === 409 && typeof r.body.expected === 'number') { offset = r.body.expected; continue; } // resume where the laptop is
    if (r.status === 503) { toast('Your laptop is offline'); removeNode(id); return; }
    if (++failures > 6) { toast('Upload failed. Try again'); removeNode(id); return; }
    await new Promise((res) => setTimeout(res, 600 * 2 ** failures)); // network blip: back off and resume
  }
  haptic();
}
async function sendFiles(files, fromRect) {
  files = [...files];
  if (!files.length) return;
  if (isDesk) { // share by path: instant, nothing copied
    const paths = files.map((f) => window.desk.pathForFile(f)).filter(Boolean);
    if (paths.length === files.length) {
      const its = await window.desk.sharePaths(paths);
      if (fromRect && its[0]) requestAnimationFrame(() => { const li = nodes.get(its[0].id); if (li) flyTo(fromRect, li, null, files.length > 1 ? `${files.length} files` : files[0].name); });
      return;
    }
  }
  for (const f of files) await uploadFile(f, fromRect); // sequential keeps phones happy with big videos
}

// ---------- card actions ----------
feed.addEventListener('click', async (e) => {
  const li = e.target.closest('.card'); if (!li) return;
  const it = items.get(li.dataset.id);
  const b = e.target.closest('[data-act]');
  if (!b) {
    if (it?.kind === 'text' && !e.target.closest('a') && !getSelection().toString()) {
      if (!isDesk) { await copyText(it.text); flash(li.querySelector('[data-act="copy"]')); }
      else li.classList.toggle('expanded');
    }
    return;
  }
  if (!it) return;
  const act = b.dataset.act;
  if (act === 'copy') {
    const ok = isDesk ? await window.desk.copy(it.id) : await copyText(it.text);
    if (ok !== false) flash(b);
  } else if (act === 'save') {
    const a = Object.assign(document.createElement('a'), { href: itemUrl(it.id, true), download: it.name });
    document.body.append(a); a.click(); a.remove();
    toast(/iPhone|iPad/.test(navigator.userAgent) && kindOf(it) === 'image' ? 'Tip: long-press the photo › Save to Photos' : 'Saving…');
  } else if (act === 'open') window.desk.open(it.id);
  else if (act === 'reveal') window.desk.reveal(it.id);
  else if (act === 'delete') fetch(`${BASE}/api/item/${it.id}`, { method: 'DELETE', headers: headers() });
});
function flash(b) {
  if (!b) return;
  const lbl = b.querySelector('.lbl'); const old = b.innerHTML;
  b.classList.add('done'); b.innerHTML = ICON.check + (lbl ? '<span class="lbl">Copied</span>' : '');
  b.animate([{ transform: 'scale(.85)' }, { transform: 'scale(1)' }], { duration: 450, easing: spring.bouncy });
  haptic();
  clearTimeout(b._t); b._t = setTimeout(() => { b.classList.remove('done'); b.innerHTML = old; }, 1400);
}
async function copyText(text) {
  try { if (navigator.clipboard && isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch {}
  // Plain-http fallback (phones on the LAN): execCommand works inside a user gesture.
  const ta = Object.assign(document.createElement('textarea'), { value: text, readOnly: true });
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  document.body.append(ta); ta.select(); ta.setSelectionRange(0, text.length);
  const ok = document.execCommand('copy'); ta.remove(); return ok;
}
const haptic = () => navigator.vibrate?.(8);

// drag a card out of the dashboard straight into Explorer, Finder, Slack, etc.
if (isDesk) feed.addEventListener('dragstart', (e) => {
  const li = e.target.closest('.card'); const it = li && items.get(li.dataset.id);
  if (!it || it.kind !== 'file') return;
  e.preventDefault(); window.desk.drag(it.id);
});

$('#btn-clear').onclick = async () => {
  if (!items.size) return;
  const cards = [...feed.children];
  await Promise.all(cards.map((c, i) => leave(c, Math.min(i, 10) * 22)));
  fetch(BASE + '/api/clear', { method: 'POST', headers: headers() });
};

// ---------- desk: drop & pick ----------
if (isDesk) {
  const ov = $('#drop-overlay'), drop = $('#drop');
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); if (depth++ === 0) { ov.classList.add('on'); drop.classList.add('over'); } });
  addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; ov.classList.remove('on'); drop.classList.remove('over'); } });
  addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; ov.classList.remove('on'); drop.classList.remove('over');
    sendFiles(e.dataTransfer.files, new DOMRect(e.clientX - 40, e.clientY - 40, 80, 80));
  });
  const pick = $('#desk-file-input');
  drop.onclick = () => pick.click();
  drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick.click(); } };
  pick.onchange = () => { sendFiles(pick.files, drop.querySelector('.drop-art').getBoundingClientRect()); pick.value = ''; };
  addEventListener('paste', (e) => { if (e.clipboardData?.files.length && !e.target.closest('textarea,input')) sendFiles(e.clipboardData.files); });

  const renderDest = (s) => { $('#dest-path').textContent = s.saveDir; };
  window.desk.getSettings().then(renderDest);
  window.desk.onSettings(renderDest);
  $('#dest').onclick = () => window.desk.pickFolder();
  $('#btn-pair').onclick = openPair;
  $('#presence').onclick = () => (presence.length ? null : paired.length
    ? toast('Your phone can send anytime from Share or Control Center. It shows as connected while One Device is open on it.')
    : openPair());
  const os = window.desk.platform;
  $('#hk').textContent = os === 'darwin' ? '⌃ ⌥ O' : 'Ctrl Alt Space';
  $('#kc').textContent = os === 'darwin' ? '⌘ C' : 'Ctrl C';
  const tip = $('#tip-os');
  if (os === 'darwin') tip.innerHTML = '<kbd>Dock</kbd><span>Drop files on the One Device icon to send them</span>';
  else if (os !== 'win32') tip.innerHTML = '<kbd>Tray</kbd><span>Send files to phone… from the One Device tray icon</span>';
}

// ---------- phone: composer ----------
if (!isDesk) {
  const dock = $('#dock'), ta = $('#compose'), fileIn = $('#file-input'), pasteBtn = $('#btn-paste');
  const autosize = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; ta.style.overflowY = ta.scrollHeight > 140 ? 'auto' : 'hidden'; dock.classList.toggle('has-text', !!ta.value.trim()); pasteBtn.hidden = !canReadClip || !!ta.value; };
  const canReadClip = !!(navigator.clipboard?.readText && isSecureContext);
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(hover: hover)').matches) { e.preventDefault(); dock.requestSubmit(); } });
  dock.onsubmit = async (e) => {
    e.preventDefault();
    const text = ta.value; if (!text.trim()) return;
    const from = $('.dock-field').getBoundingClientRect();
    ta.value = ''; autosize();
    try { await sendText(text); const li = nodes.get([...items.values()].find((i) => i.text === text)?.id); if (li) flyTo(from, li, null, text.slice(0, 40)); }
    catch { ta.value = text; autosize(); toast('Not sent. Is the laptop awake?'); }
  };
  pasteBtn.onclick = async () => { try { const t = await navigator.clipboard.readText(); if (t) { ta.value = t; autosize(); dock.requestSubmit(); } } catch {} };
  $('#btn-files').onclick = () => fileIn.click();
  fileIn.onchange = () => { sendFiles(fileIn.files, $('#btn-files').getBoundingClientRect()); fileIn.value = ''; };
  addEventListener('paste', (e) => { if (e.clipboardData?.files.length) { e.preventDefault(); sendFiles(e.clipboardData.files); } });
  autosize();
  $('#presence').onclick = () => toast(navigator.onLine ? 'Connected over your local network' : 'Working offline over your local network');
}

// ---------- sheets ----------
const sheet = $('#sheet'), scrim = $('#scrim');
function openSheet(kind, title, html) {
  sheet.dataset.kind = kind;
  $('#sheet-title').textContent = title;
  $('#sheet-body').innerHTML = html;
  sheet.hidden = false; scrim.classList.add('on');
  const from = isDesk ? [{ opacity: 0, transform: 'translate(-50%, -48%) scale(.94)' }, { opacity: 1, transform: 'translate(-50%, -50%) scale(1)' }]
    : [{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }];
  sheet.animate(from, { duration: 520, easing: spring.soft });
  sheet.tabIndex = -1; setTimeout(() => sheet.focus({ preventScroll: true }), 50);
}
async function closeSheet() {
  if (sheet.hidden) return;
  scrim.classList.remove('on'); delete sheet.dataset.kind;
  const to = isDesk ? [{ opacity: 1, transform: 'translate(-50%, -50%) scale(1)' }, { opacity: 0, transform: 'translate(-50%, -49%) scale(.96)' }]
    : [{ transform: 'translateY(0)' }, { transform: 'translateY(100%)' }];
  await sheet.animate(to, { duration: 240, easing: 'cubic-bezier(.4,0,1,1)' }).finished;
  sheet.hidden = true;
}
$('#sheet-close').onclick = closeSheet; scrim.onclick = closeSheet;
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

function segment(root, onPick) {
  const seg = root.querySelector('.seg'), thumb = seg.querySelector('.thumb');
  const pick = (b) => {
    seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-selected', x === b));
    thumb.style.left = b.offsetLeft + 'px'; thumb.style.width = b.offsetWidth + 'px';
    onPick(b.dataset.tab);
  };
  seg.querySelectorAll('button').forEach((b) => (b.onclick = () => pick(b)));
  requestAnimationFrame(() => pick(seg.querySelector('button')));
}
const copyLine = (v) => `<div class="copyline"><code>${esc(v)}</code><button class="act" data-copy="${esc(v)}" type="button">${ICON.copy}<span class="lbl">Copy</span></button></div>`;
sheet.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-copy]'); if (b) { await copyText(b.dataset.copy); flash(b); }
});

const RELAY_LABEL = { online: 'Works on any network', connecting: 'Connecting to relay…', offline: 'Relay unreachable · same Wi-Fi only', off: 'Same Wi-Fi only' };
async function openPair() {
  const info = await window.desk.pairInfo();
  const any = info.relayStatus === 'online';
  openSheet('pair', 'Connect your phone', `
    <div class="pair">
      <div class="qr" id="qr">${info.qr}</div>
      <div>
        <span class="badge ${any ? 'ok' : ''}"><i></i>${RELAY_LABEL[info.relayStatus] || ''}</span>
        <ol>
          <li>Open your phone's <b>camera</b> and scan the code. You pair once.</li>
          <li>Or type <b class="code-show">${info.code.slice(0, 3)} ${info.code.slice(3)}</b> in One Device on the phone.</li>
          <li>Tap <b>Share › Add to Home Screen</b> so One Device lives next to your apps.</li>
          <li>${any ? 'From then on it works on <b>any network</b>: Wi-Fi, mobile data, anywhere.' : 'Keep the phone on the <b>same Wi-Fi</b> as this laptop, or on its hotspot.'}</li>
        </ol>
        ${info.relay ? `<button class="btn ghost small" id="qr-lan" type="button">No internet? Use the offline code</button>` : ''}
      </div>
    </div>
    <div class="seg" role="tablist"><span class="thumb"></span><button type="button" data-tab="ios" role="tab">iPhone</button><button type="button" data-tab="android" role="tab">Android</button></div>
    <div id="tab-body"></div>`);
  $('#qr-lan')?.addEventListener('click', (e) => {
    const lan = e.currentTarget.dataset.lan === '1';
    $('#qr').innerHTML = lan ? info.qr : info.qrLan;
    e.currentTarget.dataset.lan = lan ? '0' : '1';
    e.currentTarget.textContent = lan ? 'No internet? Use the offline code' : 'Back to the anywhere code';
    $('#qr').animate([{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: spring.soft });
  });
  const body = $('#tab-body');
  segment($('#sheet-body'), (tab) => {
    body.innerHTML = tab === 'ios' ? `
      <ol class="steps">
        <li><div><b>Share › One Device</b>: from Photos, Files, Safari or any app, send photos, videos, links and text straight to this laptop at full quality.</div></li>
        <li><div><b>Control Center button / Action Button</b>: one press opens a menu: <i>Send clipboard · Send latest photo · Pick photos · Get laptop clipboard</i>.</div></li>
        <li><div>Both are set up <b>on the phone</b>: open One Device there, tap <b>Settings › Set up iPhone gestures</b>. It walks you through each step with copy buttons.</div></li>
      </ol>
      <div class="note">iPhone doesn't let any app respond to a shake in the background, so the Control Center button and the Action Button are the fastest reliable triggers.</div>`
    : `
      <ol class="steps">
        <li><div>Scan the code in <b>Chrome</b>, then tap <b>Install app</b>.</div></li>
        <li><div>One Device now appears in Android's <b>Share menu</b>: Gallery › Share › One Device sends the original file.</div></li>
        <li><div>Long-press the One Device icon for <b>Send clipboard</b> and <b>Pick files</b> shortcuts.</div></li>
      </ol>`;
    body.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: spring.soft });
  });
}

// Phone: build the iPhone shortcuts (Apple only lets a Mac signed in to iCloud make one-tap installs).
// A tiny helper shortcut picks the route: on the laptop's Wi-Fi it talks to the laptop directly
// (no internet, full Wi-Fi speed, no size limit); anywhere else it goes through the relay.
function openGestures() {
  const q = `/api/sc?k=${KEY}&d=${encodeURIComponent(DEVICE.id + '-sc')}&n=${encodeURIComponent(DEVICE.name)}`;
  const AWAY = VIA_RELAY ? `${location.origin}${BASE}${q}` : null;
  const L = lan || {};
  const HOME = L.host ? `http://${L.host}:${L.port}${q}` : (!VIA_RELAY ? `${location.origin}${q}` : null);
  const HOME_IP = L.ip ? `http://${L.ip}:${L.port}${q}` : null;
  const wifi = L.wifi;
  const both = AWAY && HOME && wifi;
  const helper = both ? `
    <ol class="steps">
      <li><div>In <b>Shortcuts</b>, tap <b>+</b>. Name it <b>One Device Link</b>.</div></li>
      <li><div>Add <b>Get Network Details</b>. It should read <i>Get Network Name of Wi-Fi</i>.</div></li>
      <li><div>Add <b>If</b>. Set it to <i>If Network Details <b>is</b></i> and type your Wi-Fi name exactly:${copyLine(wifi)}</div></li>
      <li><div>Add <b>Text</b> and drag it <b>between If and Otherwise</b>. Paste the Wi-Fi link:${copyLine(HOME)}</div></li>
      <li><div>Add another <b>Text</b> and drag it <b>between Otherwise and End If</b>. Paste the anywhere link:${copyLine(AWAY)}</div></li>
    </ol>
    <div class="note">That's the whole trick: at home the phone talks to the laptop over Wi-Fi with <b>no internet</b>, at full speed (a few seconds for a big video). Away, it uses the internet.</div>`
    : `<div class="note">${!wifi ? 'Open this on the phone while the laptop is <b>on Wi-Fi and running One Device</b>, and the guide will include the fast Wi-Fi route.' : 'Open One Device from the anywhere link (scan the code on the laptop) to also get the away-from-home route.'}</div>
    <ol class="steps">
      <li><div>In <b>Shortcuts</b>, tap <b>+</b>. Name it <b>One Device Link</b>.</div></li>
      <li><div>Add <b>Text</b> and paste:${copyLine(HOME || AWAY)}</div></li>
    </ol>`;

  openSheet('gestures', 'iPhone shortcuts', `
    <p class="lede">Three small shortcuts, made once in the <b>Shortcuts</b> app (about 3 minutes). Already have <i>Send to Laptop</i> and <i>Laptop Clipboard</i>? Make step 1, then change their first actions as shown.</p>

    <h3 class="sub">1 · One Device Link <small>picks Wi-Fi or internet by itself</small></h3>
    ${helper}

    <h3 class="sub">2 · Send to Laptop <small>photos, videos, files, links</small></h3>
    <ol class="steps">
      <li><div>Tap <b>+</b>. Name it <b>Send to Laptop</b>. Tap <b>ⓘ</b> and turn on <b>Show in Share Sheet</b>.</div></li>
      <li><div>Add <b>Run Shortcut</b> and choose <b>One Device Link</b>. Tap <b>›</b> on it and make sure there is no input.</div></li>
      <li><div>Add <b>Repeat with Each</b>, set to <i>each item in <b>Shortcut Input</b></i>.</div></li>
      <li><div>Inside the repeat, add <b>Get Contents of URL</b>. In the URL, insert the variable <b>Shortcut Result</b>, then type right after it:${copyLine('&do=send')}</div></li>
      <li><div>Tap <b>›</b>: <b>Method</b> POST, <b>Request Body</b> File, <b>File</b> = <b>Repeat Item</b>.</div></li>
    </ol>

    <h3 class="sub">3 · Laptop Clipboard <small>text, photos and videos, both ways</small></h3>
    <ol class="steps">
      <li><div>Tap <b>+</b>. Name it <b>Laptop Clipboard</b>.</div></li>
      <li><div>Add <b>Run Shortcut</b> › <b>One Device Link</b>, then <b>Get Clipboard</b>.</div></li>
      <li><div>Add <b>Get Contents of URL</b>. URL: the variable <b>Shortcut Result</b> followed by:${copyLine('&do=sync')}Tap <b>›</b>: <b>Method</b> POST, <b>Request Body</b> File, <b>File</b> = <b>Clipboard</b>.</div></li>
      <li><div>Add <b>If</b> <i>Contents of URL</i> <b>has any value</b>, then put <b>Copy to Clipboard</b> between If and Otherwise.</div></li>
    </ol>

    <h3 class="sub">4 · Make the clipboard sync by itself</h3>
    <ol class="steps">
      <li><div><b>Settings › Apps › Shortcuts › Paste from Other Apps</b>: <b>Allow</b>.</div></li>
      <li><div><b>Shortcuts › Automation › + › App</b>. Pick only the <b>5 to 8 apps</b> you really copy and paste in (say WhatsApp, Messages, Safari, Notes, Mail). Tick <b>Is Opened</b> and <b>Is Closed</b>.</div></li>
      <li><div><b>Run Immediately</b>, <b>Notify When Run</b> off, then pick <b>Laptop Clipboard</b>.</div></li>
    </ol>
    <div class="note">Keep the list short. Every app switch runs the sync; with many apps iPhone runs them back to back and starts refusing (<i>"Please wait before trying again"</i>).</div>

    <h3 class="sub">5 · Check the Wi-Fi route</h3>
    <ol class="steps">
      ${L.host ? `<li><div>On this phone, on ${wifi ? `<b>${esc(wifi)}</b>` : 'the same Wi-Fi'}, open in Safari:${copyLine(`http://${L.host}:${L.port}/direct`)}It should say <b>Direct connection works</b>. If iPhone asks to find devices on your <b>local network</b>, tap <b>Allow</b>.</div></li>` : ''}
      ${HOME_IP ? `<li><div>Doesn't open? Try <code>http://${esc(L.ip)}:${L.port}/direct</code>. If only that works, use this Wi-Fi link in step 1 instead (it may need updating if the router gives the laptop a new address):${copyLine(HOME_IP)}</div></li>` : ''}
      <li><div>Neither opens? This Wi-Fi blocks devices from seeing each other (common in offices and hotels). Everything still works, through the internet.</div></li>
      <li><div><b>Photos</b> › Share › <b>Send to Laptop</b>; add a <b>Control Center</b> button for <i>Laptop Clipboard</i> if you like. First run: tap <b>Always Allow</b>.</div></li>
    </ol>
    <div class="note">These links are your key: keep them private. Lost your phone? <b>Reset pairing</b> on the laptop.</div>`);
}

async function openSettings() {
  if (!isDesk) {
    const ios = /iPhone|iPad/.test(navigator.userAgent);
    openSheet('settings', 'This phone', `
      ${ios ? `<div class="setting"><div><b>iPhone shortcuts</b><small>Send from Share, Control Center and the Action Button</small></div><button class="btn accent small" id="gest" type="button">Set up</button></div>` : ''}
      <div class="setting"><div><b>Device name</b><small>How this phone appears on the laptop</small></div><button class="btn soft small" id="rename" type="button">${esc(DEVICE.name)}</button></div>
      <div class="setting"><div><b>Connection</b><small>${VIA_RELAY ? 'Any network, through your private relay' : 'Same Wi-Fi, direct'}</small></div></div>
      <div class="setting"><div><b>Disconnect</b><small>Forget this laptop on this phone</small></div><button class="btn ghost small" id="forget" type="button">Forget</button></div>`);
    $('#gest')?.addEventListener('click', () => closeSheet().then(openGestures));
    $('#rename').onclick = () => { const n = prompt('Name this phone', DEVICE.name); if (n?.trim()) { localStorage.setItem('od.name', n.trim()); location.reload(); } };
    $('#forget').onclick = unpair;
    return;
  }
  const s = await window.desk.getSettings();
  const relayStatus = await window.desk.relayStatus();
  const row = (key, title, sub) => `<div class="setting"><div><b>${title}</b><small>${sub}</small></div><button class="switch" role="switch" aria-checked="${!!s[key]}" data-key="${key}" type="button" aria-label="${title}"></button></div>`;
  openSheet('settings', 'Settings', `
    <div class="setting"><div><b>Received files go to</b><small id="set-dir">${esc(s.saveDir)}</small></div><button class="btn soft small" id="set-pick" type="button">Change</button></div>
    ${row('syncClipboard', 'Sync clipboard automatically', 'Text you copy on this laptop appears on your phone')}
    ${row('syncImages', 'Include copied images', 'Screenshots and copied pictures sync too')}
    ${row('copyIncomingImages', 'Phone files on the clipboard', 'Photos, videos and files from your phone are ready to paste (Ctrl+V)')}
    ${row('syncFiles', 'Copied files go to your phone', 'Ctrl+C on files in File Explorer sends them to the phone')}
    ${row('openAtLogin', 'Start with this computer', 'Runs quietly in the tray')}
    <div class="setting"><div><b>Any-network relay</b><small><span class="badge inline ${relayStatus === 'online' ? 'ok' : ''}"><i></i>${RELAY_LABEL[relayStatus]}</span></small><input class="field" id="set-relay" placeholder="https://one-device.you.workers.dev" value="${esc(s.relayUrl || '')}" spellcheck="false"></div></div>
    <div class="setting"><div><b>Reset pairing</b><small>Disconnects every phone. You'll scan the code again.</small></div><button class="btn ghost small" id="set-reset" type="button">Reset</button></div>`);
  sheet.querySelectorAll('.switch').forEach((sw) => (sw.onclick = async () => {
    const v = sw.getAttribute('aria-checked') !== 'true';
    sw.setAttribute('aria-checked', v);
    await window.desk.setSettings({ [sw.dataset.key]: v });
  }));
  $('#set-relay').onchange = (e) => window.desk.setSettings({ relayUrl: e.target.value.trim().replace(/\/$/, '') });
  $('#set-pick').onclick = async () => { const n = await window.desk.pickFolder(); $('#set-dir').textContent = n.saveDir; };
  $('#set-reset').onclick = async () => { await window.desk.resetPairing(); location.reload(); };
}
$('#btn-settings').onclick = openSettings;

// ---------- toast ----------
const toastEl = $('#toast');
function toast(msg) {
  toastEl.textContent = msg; toastEl.classList.add('on');
  clearTimeout(toastEl._t); toastEl._t = setTimeout(() => toastEl.classList.remove('on'), 2200);
}

// ---------- installable app + Android Share menu ----------
async function takeShared() {
  if (!('caches' in self)) return;
  const cache = await caches.open('od-share');
  const keys = await cache.keys();
  if (!keys.length) return;
  const files = [];
  for (const k of keys) {
    const r = await cache.match(k);
    if (r.headers.get('x-text')) await sendText(await r.text()).catch(() => toast('Not sent. Is the laptop on?'));
    else files.push(new File([await r.blob()], decodeURIComponent(r.headers.get('x-name') || 'file'), { type: r.headers.get('content-type') }));
    await cache.delete(k);
  }
  if (files.length) sendFiles(files);
}
function handleLaunch() {
  const q = new URLSearchParams(location.search);
  if (q.has('share')) takeShared();
  if (q.get('action') === 'files') toast('Tap + to pick photos and files');
  if (q.get('action') === 'paste') $('#btn-paste')?.hidden === false ? $('#btn-paste').click() : $('#compose').focus();
  if ([...q.keys()].some((k) => k !== 'p')) history.replaceState(null, '', pairedHome());
}
if (!isDesk && isSecureContext && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Pair by typing the laptop's 6-character code: works in any browser or home-screen app, no camera needed.
$('#code-in').addEventListener('input', (e) => {
  const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  e.target.value = v.length > 3 ? v.slice(0, 3) + ' ' + v.slice(3) : v;
});
$('#code-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = $('#code-in'), btn = e.target.querySelector('button');
  const code = inp.value.replace(/\s/g, '');
  if (code.length !== 6) { inp.focus(); return; }
  btn.disabled = true; btn.textContent = 'Connecting…';
  try {
    const r = await fetch('/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    if (!r.ok) throw new Error('wrong');
    const { key, room } = await r.json();
    localStorage.setItem('od.key', key);
    if (room) localStorage.setItem('od.room', room);
    location.replace(location.protocol === 'https:' && room ? `/?p=${room}.${key}` : '/');
  } catch {
    btn.disabled = false; btn.textContent = 'Connect';
    inp.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-8px)' }, { transform: 'translateX(7px)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(0)' }], { duration: 380, easing: 'ease-out' });
    toast(navigator.onLine ? "That code didn't work. Check the code on your laptop." : 'No connection. Join the same Wi-Fi as your laptop.');
  }
});

// ---------- boot ----------
if (!KEY && !isDesk && !/iPhone|iPad|Android/.test(navigator.userAgent) && location.protocol === 'https:') location.replace('/download.html'); // a computer opened the site: show downloads
if (!KEY) { $('#unpaired').hidden = false; }
else {
  fetch(BASE + '/api/ping', { headers: headers() }).then((r) => {
    if (r.status === 503) { hubOnline = false; connect(); return; }
    if (!isDesk) setTimeout(handleLaunch, 300);
    if (r.status === 401) { localStorage.removeItem('od.key'); $('#unpaired').hidden = false; $('#unpaired p').textContent = 'This code has expired. Scan the new QR code on your laptop.'; return; }
    connect();
  }).catch(() => setTimeout(() => location.reload(), 3000));
}
