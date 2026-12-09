// One Device hub: LAN HTTP + WebSocket server shared by the laptop dashboard and phones.
// No internet needed: phone and laptop only have to share a network (Wi-Fi or hotspot).
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const WEB_DIR = path.join(__dirname, '..', 'web');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/x-m4v', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json', '.zip': 'application/zip', '.webmanifest': 'application/manifest+json',
};
const EXT_OF = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/heic': '.heic', 'image/heif': '.heif', 'image/gif': '.gif', 'image/webp': '.webp', 'video/quicktime': '.mov', 'video/mp4': '.mp4', 'application/pdf': '.pdf', 'audio/x-m4a': '.m4a', 'audio/mpeg': '.mp3' };
const mimeOf = (name) => MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';
const HISTORY_MAX = 400;

class Hub {
  /**
   * @param {object} o
   * @param {string} o.dataDir  where config/history/outbox live
   * @param {() => string} o.getSaveDir  folder for files arriving from phones
   * @param {(item: object) => void} o.onIncoming  called when a phone sends something
   */
  constructor({ dataDir, getSaveDir, onIncoming, port = 47100 }) {
    this.dataDir = dataDir;
    this.getSaveDir = getSaveDir;
    this.onIncoming = onIncoming || (() => {});
    this.port = port;
    this.storeFile = path.join(dataDir, 'hub.json');
    this.outbox = path.join(dataDir, 'outbox');
    fs.mkdirSync(this.outbox, { recursive: true });
    this.state = this._load();
    fs.writeFileSync(this.storeFile, JSON.stringify(this.state)); // persist new keys at once, so pairing survives the first restart
    this.lastSeen = {}; // deviceId -> last clipboard text that device is known to hold (for the one-gesture /api/tap)
    this.sockets = new Set();
  }

  _load() {
    let s = {};
    try { s = JSON.parse(fs.readFileSync(this.storeFile, 'utf8')); } catch {}
    s.key ||= crypto.randomBytes(18).toString('base64url');
    s.history ||= [];
    s.devices ||= {};
    s.room ||= crypto.randomBytes(16).toString('base64url');
    s.roomToken ||= crypto.randomBytes(32).toString('base64url');
    this.clock = 0; // monotonic order of events, for "who changed last" decisions
    for (const it of [...s.history].reverse()) it.seq = ++this.clock;
    return s;
  }
  _saveSoon() {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => fs.writeFile(this.storeFile, JSON.stringify(this.state), () => {}), 250);
  }

  get key() { return this.state.key; }
  checkKey(k) { return typeof k === 'string' && k.length === this.key.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(this.key)); }
  attachSocket(ws, url) { this._onSocket(ws, url); }
  /** Private relay room: id is shared with phones (in the pairing link); the token proves this laptop owns it. */
  get room() { return { id: this.state.room, token: this.state.roomToken }; }
  // Short code typed on the phone instead of scanning (6 characters, no look-alikes, 15 minutes).
  pairCode() {
    if (this._code && this._code.exp > Date.now() + 60000) return this._code;
    const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const code = Array.from(crypto.randomBytes(6), (b) => A[b % A.length]).join('');
    this._code = { code, exp: Date.now() + 15 * 60000, misses: 0 };
    this.emit?.('paircode', this._code);
    this.onPairCode?.(this._code);
    return this._code;
  }
  resetKey() {
    this._code = null;
    this.state.key = crypto.randomBytes(18).toString('base64url');
    this.state.devices = {};
    this._saveSoon();
    for (const ws of this.sockets) ws.close(4001, 'key reset');
  }

  /** LAN addresses worth putting in a QR code, best first (Wi-Fi/hotspot style private ranges). */
  addresses() {
    const out = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family !== 'IPv4' || a.internal) continue;
        if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|docker|utun|tailscale|zerotier/i.test(name)) continue;
        const score = a.address.startsWith('192.168.') ? 0 : a.address.startsWith('10.') ? 1 : a.address.startsWith('172.') ? 2 : 3;
        out.push({ address: a.address, iface: name, score });
      }
    }
    return out.sort((a, b) => a.score - b.score);
  }
  hostname() { return os.hostname(); }
  lanUrl(addr = this.addresses()[0]?.address || '127.0.0.1') { return `http://${addr}:${this.port}/#k=${this.key}`; }
  /** Pairing link: through the relay when one is configured (works from any network), else the LAN address. */
  pairUrl(relayUrl) { return relayUrl ? `${relayUrl.replace(/\/$/, '')}/#r=${this.state.room}&k=${this.key}` : this.lanUrl(); }

  // ---------- history ----------
  publicItem(it) { const { path: _p, ...rest } = it; return rest; }
  addItem(item) {
    item.id ||= crypto.randomUUID();
    item.ts ||= Date.now();
    item.seq = ++this.clock;
    this.state.history.unshift(item);
    const dropped = this.state.history.splice(HISTORY_MAX);
    for (const d of dropped) this._maybeDeleteOutbox(d);
    this._saveSoon();
    this.broadcast({ type: 'item', item: this.publicItem(item) });
    return item;
  }
  getItem(id) { return this.state.history.find((i) => i.id === id); }
  removeItem(id) {
    const i = this.state.history.findIndex((x) => x.id === id);
    if (i < 0) return false;
    const [it] = this.state.history.splice(i, 1);
    this._maybeDeleteOutbox(it);
    this._saveSoon();
    this.broadcast({ type: 'remove', id });
    return true;
  }
  clearHistory() {
    for (const it of this.state.history) this._maybeDeleteOutbox(it);
    this.state.history = [];
    this._saveSoon();
    this.broadcast({ type: 'clear' });
  }
  _maybeDeleteOutbox(it) {
    // Only files we own (laptop clipboard images) are deleted; received files and shared originals are the user's.
    if (it.path && it.path.startsWith(this.outbox)) fs.unlink(it.path, () => {});
  }
  latestLaptopText() { return this.state.history.find((i) => i.kind === 'text' && i.fromType === 'laptop'); }

  /** Laptop shares files by path (drag-drop, Send To, tray). No copy is made, so big videos are instant. */
  shareLaptopPaths(paths) {
    const items = [];
    for (const p of paths) {
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (!st.isFile()) continue;
      items.push(this.addItem({ kind: 'file', fromType: 'laptop', from: 'This laptop', name: path.basename(p), size: st.size, mime: mimeOf(p), path: p }));
    }
    return items;
  }

  // ---------- server ----------
  start() {
    this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('error');
    }));
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, sock, head) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname !== '/ws' || url.searchParams.get('k') !== this.key) return sock.destroy();
      this.wss.handleUpgrade(req, sock, head, (ws) => this._onSocket(ws, url));
    });
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, '0.0.0.0', () => resolve(this.port));
    });
  }
  stop() { this.server?.close(); for (const ws of this.sockets) ws.terminate(); }

  _onSocket(ws, url) {
    ws.device = { id: url.searchParams.get('d') || 'unknown', name: url.searchParams.get('n') || 'Device', type: url.searchParams.get('t') || 'phone' };
    this.sockets.add(ws);
    if (ws.device.type !== 'laptop') {
      this.state.devices[ws.device.id] = { name: ws.device.name, seen: Date.now() };
      this._saveSoon();
    }
    ws.send(JSON.stringify({ type: 'hello', history: this.state.history.slice(0, 120).map((i) => this.publicItem(i)), presence: this.presence(), paired: this.paired() }));
    this.broadcast({ type: 'presence', presence: this.presence(), paired: this.paired() });
    ws.on('close', () => { this.sockets.delete(ws); this.broadcast({ type: 'presence', presence: this.presence(), paired: this.paired() }); });
    ws.on('message', (d) => { if (String(d) === 'ping') { try { ws.send('pong'); } catch {} } });
    ws.on('error', () => {});
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    this._pinger ||= setInterval(() => {
      for (const s of this.sockets) { if (!s.isAlive) { s.terminate(); continue; } s.isAlive = false; s.ping(); }
    }, 15000);
  }
  paired() { return [...new Set(Object.values(this.state.devices).map((d) => d.name))]; }
  presence() {
    const seen = new Map();
    for (const ws of this.sockets) if (ws.device.type !== 'laptop') seen.set(ws.device.id, ws.device);
    return [...seen.values()];
  }
  broadcast(msg) {
    const data = JSON.stringify(msg);
    for (const ws of this.sockets) if (ws.readyState === 1) ws.send(data);
  }

  _authed(req, url) { return this.checkKey(req.headers['x-key'] || url.searchParams.get('k')); }
  _device(req) {
    const h = (n) => { try { return decodeURIComponent(req.headers[n] || ''); } catch { return ''; } };
    const name = h('x-device-name') || (/iPhone|iPad/.test(req.headers['user-agent'] || '') ? 'iPhone' : 'Phone');
    return { id: h('x-device-id') || name, name };
  }

  async _handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    res.setHeader('cache-control', 'no-store');

    // Install manifest that opens the home-screen app already paired (see app.js).
    if (p === '/app.webmanifest') {
      const m = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'manifest.webmanifest'), 'utf8'));
      const pq = url.searchParams.get('p') || '';
      if (/^[\w-]*\.[\w-]+$/.test(pq)) m.start_url = '/?p=' + pq;
      res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(m));
    }
    // POST /pair {code}: the phone typed the laptop's short code (direct connection, no internet).
    if (p === '/pair' && req.method === 'POST') {
      let code = '';
      try { code = String(JSON.parse((await readBody(req, 1024)).toString()).code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); } catch {}
      const c = this._code;
      if (c && c.exp > Date.now() && code === c.code) return json(res, { key: this.key, room: this.state.room });
      if (c && ++c.misses >= 8) this._code = null; // too many wrong guesses: the laptop shows a fresh code
      return json(res, { error: 'wrong code' }, 404);
    }
    if (req.method === 'GET' && !p.startsWith('/api/')) return this._static(p, res);
    if (!this._authed(req, url)) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"not paired"}'); }

    // GET /api/ping: lets a phone check that the key works
    if (p === '/api/ping') return json(res, { ok: true, hub: os.hostname() });

    // POST /api/text: a phone sends text. It lands on the laptop clipboard.
    if (p === '/api/text' && req.method === 'POST') {
      const text = (await readBody(req, 8 * 1024 * 1024)).toString('utf8');
      if (!text.trim()) return json(res, { ok: false, error: 'empty' }, 400);
      const dev = this._device(req);
      const item = this.addItem({ kind: 'text', fromType: 'phone', from: dev.name, deviceId: dev.id, text, id: req.headers['x-item-id'] });
      this.lastSeen[dev.id] = { text, seq: this.clock };
      Promise.resolve().then(() => this.onIncoming(item)).catch(() => {});
      return json(res, { ok: true, id: item.id });
    }

    // POST /api/tap: the one-gesture endpoint (iOS Back Tap, Android shake/tile).
    // Body = the phone's current clipboard. Whichever side changed most recently wins:
    // a new phone copy goes to the laptop; otherwise a newer laptop copy comes back.
    if (p === '/api/tap' && req.method === 'POST') {
      const text = (await readBody(req, 8 * 1024 * 1024)).toString('utf8');
      const dev = this._device(req);
      const latest = this.latestLaptopText();
      const seen = this.lastSeen[dev.id] || { text: null, seq: 0 };
      const mark = (t) => { this.lastSeen[dev.id] = { text: t, seq: this.clock }; };
      if (text.trim() && text !== seen.text && text !== latest?.text) {
        mark(text);
        const item = this.addItem({ kind: 'text', fromType: 'phone', from: dev.name, deviceId: dev.id, text });
        Promise.resolve().then(() => this.onIncoming(item)).catch(() => {});
        return json(res, { action: 'sent', text, message: 'Sent to laptop' });
      }
      if (latest && latest.text !== text && latest.seq > seen.seq) {
        mark(latest.text);
        return json(res, { action: 'received', text: latest.text, message: 'Copied from laptop' });
      }
      mark(text);
      return json(res, { action: 'none', text: '', message: 'Already in sync' });
    }

    // POST /api/send: one URL for iPhone Shortcuts. Text and links land on the clipboard; anything else is saved as a file.
    if (p === '/api/send' && req.method === 'POST') {
      const ct = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      const named = req.headers['x-filename'] || url.searchParams.get('name');
      const isText = !named && (!ct || ct.startsWith('text/') || ct === 'application/x-www-form-urlencoded' || ct === 'public.url' || ct === 'application/json');
      if (isText) {
        const text = (await readBody(req, 8 * 1024 * 1024)).toString('utf8');
        if (!text.trim()) return json(res, { ok: false, message: 'Clipboard is empty' }, 400);
        const dev = this._device(req);
        const item = this.addItem({ kind: 'text', fromType: 'phone', from: dev.name, deviceId: dev.id, text });
        this.lastSeen[dev.id] = { text, seq: this.clock };
        Promise.resolve().then(() => this.onIncoming(item)).catch(() => {});
        return json(res, { ok: true, message: 'Sent to laptop' });
      }
      if (!named) {
        const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '.');
        const kind = ct.startsWith('image/') ? 'Photo' : ct.startsWith('video/') ? 'Video' : 'File';
        url.searchParams.set('name', `${kind} ${stamp}${EXT_OF[ct] || ''}`);
      }
      return this._receiveFile(req, res, url);
    }

    // POST /api/file: raw streamed upload, so the original bytes arrive untouched (no recompression).
    if (p === '/api/file' && req.method === 'POST') return this._receiveFile(req, res, url);

    // GET /api/latest: the laptop's latest clipboard text, as plain text (handy for Shortcuts)
    if (p === '/api/latest') { const t = this.latestLaptopText(); res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(t?.text || ''); }

    // GET /api/item/:id: file bytes (Range supported, so videos stream and seek)
    let m = p.match(/^\/api\/item\/([\w-]+)$/);
    if (m && req.method === 'GET') return this._sendFile(this.getItem(m[1]), req, res, url.searchParams.has('dl'));
    if (m && req.method === 'DELETE') return json(res, { ok: this.removeItem(m[1]) });

    if (p === '/api/clear' && req.method === 'POST') { this.clearHistory(); return json(res, { ok: true }); }

    // POST /api/share-paths: laptop only (loopback): share local files by path
    if (p === '/api/share-paths' && req.method === 'POST') {
      if (!isLoopback(req)) return json(res, { error: 'laptop only' }, 403);
      const { paths } = JSON.parse((await readBody(req, 1 << 20)).toString('utf8'));
      return json(res, { ok: true, items: this.shareLaptopPaths(paths || []).map((i) => this.publicItem(i)) });
    }

    res.writeHead(404); res.end();
  }

  /**
   * File upload. Either one request with the whole body, or resumable parts:
   * headers x-upload-id, x-offset, x-total, x-final=1 on the last part (needed through the relay, which caps a request at 100 MB).
   * A part whose offset doesn't match what's on disk gets 409 + the expected offset, so the client can resume.
   */
  async _receiveFile(req, res, url) {
    const dev = this._device(req);
    const laptop = isLoopback(req) && req.headers['x-from'] === 'laptop';
    const from = laptop ? 'This laptop' : dev.name;
    const fromType = laptop ? 'laptop' : 'phone';
    const offset = Number(req.headers['x-offset'] || 0);
    const parted = req.headers['x-offset'] != null;
    const final = !parted || req.headers['x-final'] === '1';
    const idHdr = req.headers['x-upload-id'] || req.headers['x-item-id'] || '';
    const id = /^[\w-]{8,64}$/.test(idHdr) ? idHdr : crypto.randomUUID();
    this.uploads ||= new Map();

    let up = this.uploads.get(id);
    if (!up) {
      if (offset !== 0) return json(res, { error: 'unknown upload', expected: 0 }, 409);
      const rawName = req.headers['x-filename'] || url.searchParams.get('name') || '';
      const name0 = safeName(decodeURIComponentSafe(rawName) || `file-${Date.now()}`);
      const dir = laptop ? this.outbox : this.getSaveDir();
      fs.mkdirSync(dir, { recursive: true });
      const finalPath = uniquePath(dir, name0);
      up = { finalPath, name: path.basename(finalPath), tmp: finalPath + '.part', received: 0, total: Number(req.headers['x-total'] || req.headers['content-length'] || 0) };
      fs.writeFileSync(up.tmp, '');
      this.uploads.set(id, up);
      this.broadcast({ type: 'progress', id, name: up.name, from, fromType, deviceId: dev.id, received: 0, total: up.total, mime: mimeOf(up.name) });
    }
    if (offset !== up.received) { req.resume(); return json(res, { error: 'offset mismatch', expected: up.received }, 409); }

    let lastSent = 0, trail;
    const tick = () => { lastSent = Date.now(); this.broadcast({ type: 'progress', id, name: up.name, from, received: up.received, total: up.total }); };
    const out = fs.createWriteStream(up.tmp, { flags: 'a' });
    const start = up.received;
    try {
      await new Promise((resolve, reject) => {
        req.on('data', (chunk) => {
          up.received += chunk.length;
          clearTimeout(trail);
          if (Date.now() - lastSent > 120) tick(); else trail = setTimeout(tick, 130); // trailing update so the bar never stalls
        });
        req.on('aborted', () => reject(new Error('aborted')));
        req.pipe(out);
        out.on('finish', resolve);
        out.on('error', reject);
      });
    } catch (e) {
      clearTimeout(trail); out.destroy();
      if (!parted) { fs.unlink(up.tmp, () => {}); this.uploads.delete(id); this.broadcast({ type: 'progress-failed', id }); }
      else { up.received = start; fs.truncate(up.tmp, start, () => {}); } // client resumes this part
      throw e;
    }
    clearTimeout(trail);
    if (!final) { tick(); return json(res, { ok: true, received: up.received }); }

    this.uploads.delete(id);
    fs.renameSync(up.tmp, up.finalPath);
    const item = this.addItem({ id, kind: 'file', fromType, from, deviceId: dev.id, name: up.name, size: up.received, mime: mimeOf(up.name), path: up.finalPath });
    if (!laptop) Promise.resolve().then(() => this.onIncoming(item)).catch(() => {});
    return json(res, { ok: true, id: item.id, name: up.name, message: `${up.name} sent to laptop` });
  }

  _sendFile(item, req, res, download) {
    if (!item || !item.path || !fs.existsSync(item.path)) { res.writeHead(404); return res.end(); }
    const size = fs.statSync(item.path).size;
    const headers = {
      'content-type': item.mime || 'application/octet-stream',
      'accept-ranges': 'bytes',
      'content-disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(item.name)}`,
    };
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = range[1] ? +range[1] : size - +range[2];
      const end = range[1] && range[2] ? Math.min(+range[2], size - 1) : size - 1;
      if (start > end || start < 0) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
      return fs.createReadStream(item.path, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'content-length': size });
    fs.createReadStream(item.path).pipe(res);
  }

  _static(p, res) {
    if (p === '/') p = '/index.html';
    const file = path.normalize(path.join(WEB_DIR, p));
    if (!file.startsWith(WEB_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': mimeOf(file) });
    fs.createReadStream(file).pipe(res);
  }
}

function json(res, obj, status = 200) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); }
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function isLoopback(req) {
  if (req.headers['x-od-via'] === 'tunnel') return false; // arrived from a phone through the relay
  const a = req.socket.remoteAddress || ''; return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'; }
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }
function safeName(n) { return n.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').slice(0, 180) || 'file'; }
function uniquePath(dir, name) {
  const ext = path.extname(name); const base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name), i = 1;
  while (fs.existsSync(p) || fs.existsSync(p + '.part')) p = path.join(dir, `${base} (${i++})${ext}`);
  return p;
}

module.exports = { Hub, mimeOf };
