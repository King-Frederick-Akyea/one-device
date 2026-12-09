// One Device relay: a private tunnel from your phone (anywhere) to your laptop (anywhere).
// The laptop keeps one WebSocket open to its Room. Phone HTTP requests and live-feed sockets are passed through it.
// Nothing is stored here except a hash of the laptop's room token.
import { DurableObject } from 'cloudflare:workers';

const ROOM_RE = /^\/r\/([A-Za-z0-9_-]{16,64})(\/.*)?$/;
const FRAME = 256 * 1024;   // max payload per binary frame
const WINDOW = 48;          // upload frames in flight per stream (12 MB): keeps the pipe full on slow-RTT links
const T_REQ_BODY = 1, T_RES_BODY = 2;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/app.webmanifest') return appManifest(request, env);
    if (url.pathname === '/pair') return pairByCode(request, env);
    const m = url.pathname.match(ROOM_RE);
    if (!m) return env.ASSETS.fetch(request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
    const stub = env.ROOM.get(env.ROOM.idFromName(m[1]));
    return stub.fetch(request);
  },
};

// Install manifest whose start address carries the pairing, so the iPhone home-screen app opens paired.
async function appManifest(request, env) {
  const m = await (await env.ASSETS.fetch(new URL('/manifest.webmanifest', request.url))).json();
  const p = new URL(request.url).searchParams.get('p') || '';
  if (/^[\w-]*\.[\w-]+$/.test(p)) m.start_url = '/?p=' + p;
  return new Response(JSON.stringify(m), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-store' } });
}
// Phone typed the laptop's short code: look it up (each code is its own tiny Durable Object, gone after 15 min).
const CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/;
async function pairByCode(request, env) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });
  if (request.method !== 'POST') return new Response('', { status: 405 });
  let code = '';
  try { code = String((await request.json()).code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); } catch {}
  if (!CODE_RE.test(code)) return Response.json({ error: 'wrong code' }, { status: 404, headers: cors() });
  return env.ROOM.get(env.ROOM.idFromName('code:' + code)).fetch('https://code/__code/get');
}
const cors = () => ({ 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS' });
const frame = (type, id, payload) => {
  const b = new Uint8Array(5 + payload.byteLength);
  b[0] = type; new DataView(b.buffer).setUint32(1, id); b.set(payload, 5);
  return b;
};
async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const HOP = new Set(['connection', 'upgrade', 'keep-alive', 'transfer-encoding', 'te', 'trailer', 'proxy-authorization', 'host', 'cf-connecting-ip', 'cf-ray', 'cf-visitor', 'cf-ipcountry', 'x-forwarded-for', 'x-real-ip', 'x-od-via', 'x-from']);

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.streams = new Map(); // id -> { head, writer, credit, wake, sentFrames }
    this.seq = 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  hub() { return this.ctx.getWebSockets('hub')[0]; }
  phones() { return this.ctx.getWebSockets('phone'); }
  send(ws, obj) { try { ws.send(JSON.stringify(obj)); } catch {} }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/__code/')) return this.codeStore(url.pathname, request);
    const rest = url.pathname.match(ROOM_RE)[2] || '/';
    const upgrade = request.headers.get('upgrade') === 'websocket';

    if (rest === '/hub' && upgrade) return this.acceptHub(url);
    if (rest === '/ws' && upgrade) return this.acceptPhone(url);
    if (rest === '/status') return Response.json({ online: !!this.hub() }, { headers: cors() });

    const hub = this.hub();
    if (!hub) return Response.json({ error: 'laptop offline', offline: true }, { status: 503, headers: cors() });
    return this.tunnel(hub, request, rest + url.search);
  }

  // ---------- laptop side ----------
  async acceptHub(url) {
    const token = url.searchParams.get('token') || '';
    if (token.length < 24) return new Response('bad token', { status: 403 });
    const h = await sha256hex(token);
    const stored = await this.ctx.storage.get('tokenHash');
    if (!stored) await this.ctx.storage.put('tokenHash', h); // first laptop to claim the room owns it
    else if (stored !== h) return new Response('forbidden', { status: 403 });

    for (const old of this.ctx.getWebSockets('hub')) old.close(4000, 'replaced');
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, ['hub']);
    server.serializeAttachment({ role: 'hub' });
    // Let the laptop (re)validate every phone already waiting.
    for (const p of this.phones()) {
      const a = p.deserializeAttachment();
      this.send(server, { t: 'ws-open', sid: a.sid, query: a.query });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- phone live feed ----------
  acceptPhone(url) {
    const [client, server] = Object.values(new WebSocketPair());
    const sid = crypto.randomUUID();
    const query = Object.fromEntries(url.searchParams);
    this.ctx.acceptWebSocket(server, ['phone', 'sid:' + sid]);
    server.serializeAttachment({ role: 'phone', sid, query, accepted: false });
    const hub = this.hub();
    if (hub) this.send(hub, { t: 'ws-open', sid, query });
    else this.send(server, { type: 'hub', online: false });
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------- HTTP through the tunnel ----------
  async tunnel(hub, request, path) {
    const id = ++this.seq;
    const headers = {};
    for (const [k, v] of request.headers) if (!HOP.has(k)) headers[k] = v;
    const { readable, writable } = new TransformStream();
    const s = { writer: writable.getWriter(), readable, credit: WINDOW, wake: null, got: 0, seen: Date.now() };
    const head = new Promise((resolve) => { s.head = resolve; });
    this.streams.set(id, s);
    this.send(hub, { t: 'req', id, method: request.method, path, headers });

    // Upload body, respecting the laptop's credit so memory stays flat for big videos.
    (async () => {
      try {
        if (request.body) {
          const reader = request.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            for (let o = 0; o < value.byteLength; o += FRAME) {
              while (s.credit <= 0) await new Promise((r) => (s.wake = r));
              if (!this.streams.has(id)) return;
              s.credit--; s.seen = Date.now();
              hub.send(frame(T_REQ_BODY, id, value.subarray(o, o + FRAME)));
            }
          }
        }
        this.send(hub, { t: 'req-end', id });
      } catch { this.send(hub, { t: 'abort', id }); }
    })();

    // Give up only when nothing has moved for 30 s: a slow network uploading a big video keeps going.
    const timer = setInterval(() => {
      if (Date.now() - s.seen < 30000) return;
      s.head?.(Response.json({ error: 'laptop did not answer' }, { status: 504, headers: cors() }));
      s.head = null; this.streams.delete(id);
    }, 5000);
    const res = await head;
    clearInterval(timer);
    return res;
  }

  async codeStore(path, request) {
    if (path === '/__code/set') {
      const v = await request.json();
      await this.ctx.storage.put('v', v);
      await this.ctx.storage.setAlarm(v.exp);
      return new Response('ok');
    }
    const v = await this.ctx.storage.get('v');
    if (!v || v.exp < Date.now()) return Response.json({ error: 'wrong code' }, { status: 404, headers: cors() });
    return Response.json({ room: v.room, key: v.key }, { headers: { ...cors(), 'cache-control': 'no-store' } });
  }
  async alarm() { await this.ctx.storage.deleteAll(); }

  async webSocketMessage(ws, msg) {
    const a = ws.deserializeAttachment() || {};
    if (a.role !== 'hub') return; // phones only listen

    if (typeof msg !== 'string') { // response body frame
      const b = new Uint8Array(msg);
      const id = new DataView(b.buffer, b.byteOffset).getUint32(1);
      const s = this.streams.get(id);
      if (!s || b[0] !== T_RES_BODY) return;
      await s.writer.write(b.subarray(5));
      if (++s.got % 4 === 0) this.send(ws, { t: 'rcredit', id, n: 4 });
      return;
    }
    const m = JSON.parse(msg);
    const s = m.id != null ? this.streams.get(m.id) : null;
    switch (m.t) {
      case 'res':
        s?.head(new Response(m.status === 204 || m.status === 304 ? null : s.readable, { status: m.status, headers: { ...m.headers, ...cors() } }));
        s && (s.head = null);
        break;
      case 'res-end': if (s) { s.writer.close().catch(() => {}); this.streams.delete(m.id); } break;
      case 'abort': if (s) { s.head?.(new Response('aborted', { status: 502 })); s.writer.abort().catch(() => {}); this.streams.delete(m.id); } break;
      case 'credit': if (s) { s.credit += m.n; s.seen = Date.now(); s.wake?.(); s.wake = null; } break;
      case 'event': {
        const targets = m.sid ? this.ctx.getWebSockets('sid:' + m.sid) : this.phones();
        for (const p of targets) if (p.deserializeAttachment()?.accepted) { try { p.send(m.data); } catch {} }
        break;
      }
      case 'ws-accept': for (const p of this.ctx.getWebSockets('sid:' + m.sid)) {
        p.serializeAttachment({ ...p.deserializeAttachment(), accepted: true });
        try { p.send(JSON.stringify({ type: 'hub', online: true })); } catch {}
      } break;
      case 'pair-code': {
        if (!CODE_RE.test(m.code || '') || !m.key || !m.room) break;
        const exp = Math.min(Number(m.exp) || 0, Date.now() + 15 * 60000);
        await this.env.ROOM.get(this.env.ROOM.idFromName('code:' + m.code)).fetch('https://code/__code/set', { method: 'POST', body: JSON.stringify({ room: m.room, key: m.key, exp }) });
        break;
      }
      case 'ws-reject': for (const p of this.ctx.getWebSockets('sid:' + m.sid)) p.close(m.code || 4001, 'rejected'); break;
    }
  }
  async webSocketClose(ws, code) {
    const a = ws.deserializeAttachment() || {};
    if (a.role === 'phone') { const hub = this.hub(); if (hub) this.send(hub, { t: 'ws-close', sid: a.sid }); }
    if (a.role === 'hub' && code !== 4000) {
      for (const p of this.phones()) { try { p.send(JSON.stringify({ type: 'hub', online: false })); } catch {} }
      for (const [id, s] of this.streams) { s.head?.(Response.json({ error: 'laptop went offline' }, { status: 503, headers: cors() })); s.writer.abort().catch(() => {}); this.streams.delete(id); }
    }
  }
  webSocketError(ws) { return this.webSocketClose(ws, 1011); }
}
