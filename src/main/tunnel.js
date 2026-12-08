// Keeps one WebSocket open from this laptop to its private relay Room, so phones can reach it from any network.
// Each phone request arriving through the relay is replayed against the local hub server (same handlers, same auth).
const http = require('http');
const { EventEmitter } = require('events');
const WebSocket = require('ws');

const FRAME = 256 * 1024, WINDOW = 16;
const T_REQ_BODY = 1, T_RES_BODY = 2;
const frame = (type, id, payload) => { const b = Buffer.allocUnsafe(5 + payload.length); b[0] = type; b.writeUInt32BE(id, 1); payload.copy(b, 5); return b; };

/** Looks like a `ws` socket to the hub, but lives on the far side of the relay. */
class VirtualSocket extends EventEmitter {
  constructor(tunnel, sid) { super(); this.tunnel = tunnel; this.sid = sid; this.readyState = 1; }
  send(data) { if (this.readyState === 1) this.tunnel.send({ t: 'event', sid: this.sid, data }); }
  ping() { this.emit('pong'); }
  close(code) { if (this.readyState !== 1) return; this.tunnel.send({ t: 'ws-reject', sid: this.sid, code }); this._gone(); }
  terminate() { this.close(4002); }
  _gone() { if (this.readyState === 3) return; this.readyState = 3; this.emit('close'); }
}

class Tunnel extends EventEmitter {
  constructor({ relayUrl, room, token, port, hub }) {
    super();
    Object.assign(this, { relayUrl, room, token, port, hub });
    this.streams = new Map();
    this.virtual = new Map();
    this.retry = 0;
    this.status = 'offline';
  }
  start() { this.stopped = false; this._connect(); return this; }
  stop() { this.stopped = true; clearTimeout(this._t); clearInterval(this._ping); this.ws?.terminate(); this._setStatus('offline'); }

  _setStatus(s) { if (this.status !== s) { this.status = s; this.emit('status', s); } }
  send(obj) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(obj)); }

  _connect() {
    const u = `${this.relayUrl.replace(/^http/, 'ws').replace(/\/$/, '')}/r/${this.room}/hub?token=${encodeURIComponent(this.token)}`;
    this._setStatus('connecting');
    const ws = (this.ws = new WebSocket(u, { perMessageDeflate: false, handshakeTimeout: 15000 }));
    ws.on('open', () => {
      this.retry = 0; this._setStatus('online');
      clearInterval(this._ping);
      this._ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), 25000);
    });
    ws.on('message', (data, isBinary) => (isBinary ? this._binary(data) : this._text(data.toString())));
    ws.on('close', () => this._down());
    ws.on('error', (e) => { this.lastError = e.message; });
    ws.on('unexpected-response', (_req, res) => { this.lastError = `relay said ${res.statusCode}`; if (res.statusCode === 403) this.emit('forbidden'); });
  }
  _down() {
    clearInterval(this._ping);
    for (const s of this.streams.values()) s.req?.destroy();
    this.streams.clear();
    for (const v of this.virtual.values()) v._gone();
    this.virtual.clear();
    this._setStatus('offline');
    if (!this.stopped) this._t = setTimeout(() => this._connect(), Math.min(30000, 1000 * 2 ** this.retry++));
  }

  _text(s) {
    if (s === 'pong') return;
    const m = JSON.parse(s);
    if (m.t === 'req') return this._request(m);
    const st = this.streams.get(m.id);
    if (m.t === 'req-end') st?.req.end();
    else if (m.t === 'abort') { st?.req.destroy(); this.streams.delete(m.id); }
    else if (m.t === 'rcredit' && st) { st.inflight -= m.n; if (st.inflight < WINDOW) st.res?.resume(); }
    else if (m.t === 'ws-open') this._phoneOpen(m);
    else if (m.t === 'ws-close') { this.virtual.get(m.sid)?._gone(); this.virtual.delete(m.sid); }
  }
  _binary(buf) {
    const id = buf.readUInt32BE(1);
    const st = this.streams.get(id);
    if (!st || buf[0] !== T_REQ_BODY) return;
    st.req.write(buf.subarray(5), () => this.send({ t: 'credit', id, n: 1 }));
  }

  _request(m) {
    const headers = { ...m.headers, 'x-od-via': 'tunnel' }; // marks the request as remote: never laptop-privileged
    delete headers['x-from'];
    const st = { inflight: 0 };
    this.streams.set(m.id, st);
    st.req = http.request({ host: '127.0.0.1', port: this.port, method: m.method, path: m.path, headers }, (res) => {
      st.res = res;
      const h = {};
      for (const [k, v] of Object.entries(res.headers)) if (!/^(connection|transfer-encoding|keep-alive)$/.test(k)) h[k] = Array.isArray(v) ? v.join(', ') : v;
      this.send({ t: 'res', id: m.id, status: res.statusCode, headers: h });
      res.on('data', (chunk) => {
        for (let o = 0; o < chunk.length; o += FRAME) { this.ws.send(frame(T_RES_BODY, m.id, chunk.subarray(o, o + FRAME))); st.inflight++; }
        if (st.inflight >= WINDOW) res.pause();
      });
      res.on('end', () => { this.send({ t: 'res-end', id: m.id }); this.streams.delete(m.id); });
      res.on('error', () => { this.send({ t: 'abort', id: m.id }); this.streams.delete(m.id); });
    });
    st.req.on('error', () => {
      if (!st.res) { this.send({ t: 'res', id: m.id, status: 502, headers: { 'content-type': 'text/plain' } }); this.send({ t: 'res-end', id: m.id }); }
      this.streams.delete(m.id);
    });
  }

  _phoneOpen({ sid, query }) {
    if (!this.hub.checkKey(query.k)) return this.send({ t: 'ws-reject', sid, code: 4001 });
    const v = new VirtualSocket(this, sid);
    this.virtual.set(sid, v);
    this.send({ t: 'ws-accept', sid });
    const url = new URL('http://relay/ws'); for (const [k, val] of Object.entries(query)) url.searchParams.set(k, val);
    this.hub.attachSocket(v, url);
  }
}

module.exports = { Tunnel };
