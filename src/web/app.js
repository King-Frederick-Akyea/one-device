// One Device UI, shared by the laptop dashboard (Electron, ?desk=1) and the phone browser.
import { spring, flipCapture, flipPlay, enter, leave, flyTo, reduced } from './motion.js';

const $ = (s, r = document) => r.querySelector(s);
const isDesk = new URLSearchParams(location.search).has('desk') && !!window.desk;
document.body.classList.add(isDesk ? 'desk' : 'phone');
if (isDesk && window.desk.platform === 'darwin') document.body.classList.add('mac');

// ---------- identity & key ----------
const hashKey = new URLSearchParams(location.hash.slice(1)).get('k');
if (hashKey) { localStorage.setItem('od.key', hashKey); history.replaceState(null, '', location.pathname + location.search); }
const KEY = localStorage.getItem('od.key');
const DEVICE = (() => {
  if (isDesk) return { id: 'laptop', name: 'This laptop', type: 'laptop' };
  let id = localStorage.getItem('od.id');
  if (!id) { id = crypto.randomUUID?.() || String(Math.random()).slice(2); localStorage.setItem('od.id', id); }
  const ua = navigator.userAgent;
  const name = localStorage.getItem('od.name') || (/iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : 'Phone');
  return { id, name, type: 'phone' };
})();
const headers = (extra = {}) => ({ 'x-key': KEY, 'x-device-id': encodeURIComponent(DEVICE.id), 'x-device-name': encodeURIComponent(DEVICE.name), ...extra });
const itemUrl = (id, dl) => `/api/item/${id}?k=${encodeURIComponent(KEY)}${dl ? '&dl=1' : ''}`;

// ---------- state ----------
const feed = $('#feed');
const items = new Map();   // id -> item
const nodes = new Map();   // id -> <li>
const pending = new Map(); // id -> {name,total,received,...}
let presence = [];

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
let ws, retry = 0;
function connect() {
  const u = new URL('/ws', location.href);
  u.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  u.search = new URLSearchParams({ k: KEY, d: DEVICE.id, n: DEVICE.name, t: DEVICE.type });
  ws = new WebSocket(u);
  ws.onopen = () => { retry = 0; };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'hello') { renderAll(m.history); setPresence(m.presence, true); }
    else if (m.type === 'presence') setPresence(m.presence, true);
    else if (m.type === 'item') addItem(m.item);
    else if (m.type === 'remove') removeNode(m.id);
    else if (m.type === 'clear') [...nodes.keys()].forEach(removeNode);
    else if (m.type === 'progress') showPending(m.id, m);
    else if (m.type === 'progress-failed') removeNode(m.id);
  };
  ws.onclose = (e) => {
    setPresence([], false);
    if (e.code === 4001) { localStorage.removeItem('od.key'); location.reload(); return; }
    setTimeout(connect, Math.min(8000, 400 * 2 ** retry++));
  };
}
function setPresence(list, online) {
  const el = $('#presence'), label = el.querySelector('.presence-label');
  const prevCount = presence.length;
  presence = list;
  el.classList.toggle('on', online && (isDesk ? list.length > 0 : true));
  el.classList.toggle('off', !online);
  let text;
  if (!online) text = isDesk ? 'Starting…' : 'Reconnecting…';
  else if (isDesk) text = list.length ? `${[...new Set(list.map((d) => d.name))].join(', ')} connected` : 'No phone connected';
  else text = 'Laptop connected';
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
  const r = await fetch('/api/text', { method: 'POST', headers: headers({ 'content-type': 'text/plain;charset=utf-8' }), body: text });
  if (!r.ok) throw new Error('send failed');
  haptic();
}
function uploadFile(file, fromRect) {
  const id = uid();
  const localUrl = /^image\//.test(file.type) ? URL.createObjectURL(file) : null;
  const p = { name: file.name, total: file.size, received: 0, mime: file.type, fromType: isDesk ? 'laptop' : 'phone', deviceId: DEVICE.id, from: DEVICE.name, mineUpload: true, localUrl };
  const li = showPending(id, p);
  if (fromRect) flyTo(fromRect, li, localUrl, file.name);
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/file');
    for (const [k, v] of Object.entries(headers({ 'x-filename': encodeURIComponent(file.name), 'x-item-id': id }))) xhr.setRequestHeader(k, v);
    if (isDesk) xhr.setRequestHeader('x-from', 'laptop');
    xhr.upload.onprogress = (e) => showPending(id, { received: e.loaded, total: e.total || file.size });
    xhr.onload = () => { if (xhr.status >= 300) { toast('Upload failed'); removeNode(id); } else haptic(); resolve(); };
    xhr.onerror = () => { toast('Lost connection. Try again'); removeNode(id); resolve(); };
    xhr.send(file);
  });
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
  else if (act === 'delete') fetch(`/api/item/${it.id}`, { method: 'DELETE', headers: headers() });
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
  fetch('/api/clear', { method: 'POST', headers: headers() });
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
  $('#presence').onclick = () => (presence.length ? null : openPair());
  $('#hk').textContent = window.desk.platform === 'darwin' ? '⌘ ⌥ Space' : 'Ctrl Alt Space';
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
  setTimeout(() => sheet.querySelector('button, [tabindex]')?.focus({ preventScroll: true }), 50);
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

async function openPair() {
  const info = await window.desk.pairInfo();
  const base = `http://${info.host}.local:${info.port}`;
  const ipBase = `http://${info.addresses[0] || '127.0.0.1'}:${info.port}`;
  openSheet('pair', 'Connect your phone', `
    <div class="pair">
      <div class="qr">${info.qr}</div>
      <ol>
        <li>Put your phone on the <b>same Wi-Fi</b>, or connect this laptop to your <b>phone's hotspot</b>. No internet needed.</li>
        <li>Open your camera and <b>scan the code</b>.</li>
        <li>In the browser, choose <b>Add to Home Screen</b> so One Device is one tap away.</li>
      </ol>
    </div>
    <div class="seg" role="tablist"><span class="thumb"></span><button type="button" data-tab="ios" role="tab">iPhone gestures</button><button type="button" data-tab="android" role="tab">Android</button></div>
    <div id="tab-body"></div>`);
  const body = $('#tab-body');
  segment($('#sheet-body'), (tab) => {
    body.innerHTML = tab === 'ios' ? `
      <ol class="steps">
        <li><div>In the <b>Shortcuts</b> app, make a shortcut named <b>Sync Clipboard</b>: <b>Get Clipboard</b> → <b>Get Contents of URL</b> (Method <b>POST</b>, Request Body <b>File</b> = Clipboard), using this URL:${copyLine(base + '/api/tap')}</div></li>
        <li><div>Add these headers. <b>X-Key</b>:${copyLine(info.key)}and <b>X-Device-Name</b> = <b>iPhone</b>.</div></li>
        <li><div>Then <b>Get Dictionary Value</b> <i>action</i>. <b>If</b> it is <i>received</i>, <b>Get Dictionary Value</b> <i>text</i> → <b>Copy to Clipboard</b>. End with <b>Show Notification</b> using <i>message</i>.</div></li>
        <li><div><b>Settings › Accessibility › Touch › Back Tap › Double Tap</b> → Sync Clipboard. Now double-tap the back of your phone: new copies go to the laptop, otherwise the laptop's latest copy comes to you.</div></li>
        <li><div>For photos and files: make a <b>Send to Laptop</b> shortcut with <b>Show in Share Sheet</b> on. <b>Repeat with Each</b> input → <b>Get Contents of URL</b> <code>${esc(base)}/api/file</code>, POST, Body <b>File</b> = Repeat Item, headers <b>X-Key</b> and <b>X-Filename</b> = <i>Name</i>. Put <b>Get Latest Photos</b> in front of it on <b>Triple Tap</b> to send your newest photo or screenshot in one move.</div></li>
      </ol>
      <div class="note">If <code>${esc(info.host)}.local</code> doesn't resolve, use the IP instead: <b>${esc(ipBase)}</b>. Allow One Device through the firewall on private networks.</div>`
    : `
      <ol class="steps">
        <li><div>Scan the code in Chrome, then <b>⋮ › Add to Home screen</b>.</div></li>
        <li><div>Tap the <b>+</b> button to send photos and videos at full quality, or paste text into the bar.</div></li>
        <li><div>Whatever you copy on this laptop appears on the phone instantly while One Device is open there.</div></li>
      </ol>
      <div class="note">Android also gets a <b>shake-to-send</b> companion with a share-menu entry and a quick-settings tile, so you won't need to open anything. Address: <b>${esc(ipBase)}</b></div>`;
    body.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: spring.soft });
  });
}

async function openSettings() {
  if (!isDesk) {
    openSheet('settings', 'This phone', `
      <div class="setting"><div><b>Device name</b><small>How this phone appears on the laptop</small></div><button class="btn soft small" id="rename" type="button">${esc(DEVICE.name)}</button></div>
      <div class="setting"><div><b>Disconnect</b><small>Forget this laptop on this phone</small></div><button class="btn ghost small" id="forget" type="button">Forget</button></div>`);
    $('#rename').onclick = () => { const n = prompt('Name this phone', DEVICE.name); if (n?.trim()) { localStorage.setItem('od.name', n.trim()); location.reload(); } };
    $('#forget').onclick = () => { localStorage.removeItem('od.key'); location.reload(); };
    return;
  }
  const s = await window.desk.getSettings();
  const row = (key, title, sub) => `<div class="setting"><div><b>${title}</b><small>${sub}</small></div><button class="switch" role="switch" aria-checked="${!!s[key]}" data-key="${key}" type="button" aria-label="${title}"></button></div>`;
  openSheet('settings', 'Settings', `
    <div class="setting"><div><b>Received files go to</b><small id="set-dir">${esc(s.saveDir)}</small></div><button class="btn soft small" id="set-pick" type="button">Change</button></div>
    ${row('syncClipboard', 'Sync clipboard automatically', 'Text you copy on this laptop appears on your phone')}
    ${row('syncImages', 'Include copied images', 'Screenshots and copied pictures sync too')}
    ${row('copyIncomingImages', 'Paste-ready photos', 'Photos from your phone also land on the clipboard')}
    ${row('openAtLogin', 'Start with this computer', 'Runs quietly in the tray')}
    <div class="setting"><div><b>Reset pairing</b><small>Disconnects every phone. You'll scan the code again.</small></div><button class="btn ghost small" id="set-reset" type="button">Reset</button></div>`);
  sheet.querySelectorAll('.switch').forEach((sw) => (sw.onclick = async () => {
    const v = sw.getAttribute('aria-checked') !== 'true';
    sw.setAttribute('aria-checked', v);
    await window.desk.setSettings({ [sw.dataset.key]: v });
  }));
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

// ---------- boot ----------
if (!KEY) { $('#unpaired').hidden = false; }
else {
  fetch('/api/ping', { headers: headers() }).then((r) => {
    if (r.status === 401) { localStorage.removeItem('od.key'); $('#unpaired').hidden = false; $('#unpaired p').textContent = 'This code has expired. Scan the new QR code on your laptop.'; return; }
    connect();
  }).catch(() => setTimeout(() => location.reload(), 3000));
}
