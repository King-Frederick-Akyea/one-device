// End-to-end test through the relay only (OD_SHOT=<dir> OD_RELAY=<relay url> npx electron .).
// Phone traffic never touches the LAN server directly: everything goes phone -> relay -> laptop tunnel -> hub.
const { BrowserWindow, app } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);

module.exports = async function relayTest({ hub, win, outDir, relay, tunnelStatus, startWatcher, C }) {
  fs.mkdirSync(outDir, { recursive: true });
  const log = [];
  const ok = (name, pass, extra = '') => { const l = `${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`; log.push(l); console.log('[test]', l); };
  process.on('unhandledRejection', (e) => console.log('[test] ERROR', e && (e.cause?.message || e.message), String(e?.stack).split(String.fromCharCode(10))[1]));
  const R = `${relay}/r/${hub.room.id}`;
  for (let i = 0; i < 40 && tunnelStatus() !== 'online'; i++) await wait(250);
  ok('laptop tunnel online', tunnelStatus() === 'online', tunnelStatus());

  // OD_TEST=sync: the automatic clipboard (Laptop Clipboard shortcut run by an iPhone Automation), both ways,
  // with the real laptop clipboard and watcher. Uses the system clipboard: close the installed app first.
  if (process.env.OD_TEST === 'sync') {
    await startWatcher();
    const SYNC = `${R}/api/sc?k=${hub.key}&d=phone-sync&n=iPhone&do=sync`;
    const sync = async (body) => {
      const r = await fetch(SYNC, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } });
      return { status: r.status, type: r.headers.get('content-type') || '', buf: Buffer.from(await r.arrayBuffer()) };
    };
    const phoneItems = () => hub.state.history.filter((i) => i.fromType === 'phone').length;
    const laptopItems = () => hub.state.history.filter((i) => i.fromType === 'laptop').length;
    const ftyp = (brand, size) => { const b = crypto.randomBytes(size); b.writeUInt32BE(24, 0); b.write('ftyp' + brand, 4, 'latin1'); return b; };
    const pngA = require('../src/main/icon').mark(96), pngB = require('../src/main/icon').mark(128, { mono: true });
    const dir = path.join(outDir, 'laptop-files'); fs.mkdirSync(dir, { recursive: true });

    let r = await sync('whatever was on the phone');
    ok('first sync only takes note', r.status === 200 && r.buf.length === 0 && phoneItems() === 0);
    r = await sync('phone copy A');
    await wait(1500);
    ok('phone text goes to the laptop, reply empty', r.buf.length === 0 && phoneItems() === 1 && (await C.readText()) === 'phone copy A');
    ok('…and is a silent clipboard item', hub.state.history[0].clip === true);
    r = await sync('phone copy A');
    ok('same text again: nothing new', r.buf.length === 0 && phoneItems() === 1);
    await wait(1200);
    ok('laptop watcher does not echo the phone text back', laptopItems() === 0, String(laptopItems()));

    await C.writeText('laptop copy B'); await wait(1500);
    ok('laptop copy is picked up by the watcher', hub.state.history[0]?.text === 'laptop copy B');
    r = await sync('phone copy A');
    ok('phone gets the newer laptop text', r.buf.toString() === 'laptop copy B', r.buf.toString());
    r = await sync('laptop copy B');
    ok('after copying it, nothing more to do', r.buf.length === 0);

    // Laptop sends a photo (right-click, drag, Ctrl+C): it comes to the phone's clipboard.
    const photo = path.join(dir, 'Holiday.png'); fs.writeFileSync(photo, pngA);
    hub.shareLaptopPaths([photo]);
    r = await sync('laptop copy B');
    ok('phone gets the laptop photo, as an image', r.buf.equals(pngA) && /image\/png/.test(r.type), r.type);
    r = await sync(Buffer.concat([pngA.subarray(0, 64), crypto.randomBytes(500)])); // iPhone may re-encode it
    ok('the photo coming back from the phone is not taken as new', r.buf.length === 0 && phoneItems() === 1);

    // Phone copies a new photo: lands on the laptop clipboard as a file and a picture, silently.
    const before = phoneItems();
    r = await sync(pngB);
    await wait(2500);
    const got = hub.state.history[0];
    ok('phone photo goes to the laptop', r.buf.length === 0 && phoneItems() === before + 1 && /^Clipboard photo .*\.png$/.test(got.name) && got.clip, got.name);
    const files = C.pathsOf(await C.readFileList());
    ok('…on the laptop clipboard as a file (paste into a folder or chat)', files.length === 1 && files[0] === got.path, files.join(','));
    ok('…and as a picture (paste into a document)', await C.hasImage());
    await wait(1500);
    ok('laptop watcher does not echo the phone photo back', laptopItems() === 2, String(laptopItems()));
    r = await sync(pngB);
    ok('same photo again: not sent twice', r.buf.length === 0 && phoneItems() === before + 1);

    // Phone copies a video.
    r = await sync(ftyp('qt  ', 300000));
    await wait(2500);
    ok('phone video goes to the laptop clipboard as a file', /^Clipboard video .*\.mov$/.test(hub.state.history[0].name) && C.pathsOf(await C.readFileList())[0] === hub.state.history[0].path, hub.state.history[0].name);

    // Ctrl+C on files in File Explorer: they go to the phone; the newest comes to the phone's clipboard.
    const v1 = path.join(dir, 'Clip one.mov'), v2 = path.join(dir, 'Clip two.mov');
    fs.writeFileSync(v1, ftyp('qt  ', 4000)); fs.writeFileSync(v2, ftyp('qt  ', 5000));
    await C.writeFiles([v1, v2]); await wait(2000);
    const shared = hub.state.history.slice(0, 2).map((i) => i.name).sort().join(', ');
    ok('Ctrl+C on files shares them with the phone', shared === 'Clip one.mov, Clip two.mov', shared);
    r = await sync('laptop copy B');
    ok('phone gets the newest copied file on its clipboard', r.buf.length === 5000, String(r.buf.length));
    await wait(1500);
    ok('copying the same files is not shared twice', hub.state.history.filter((i) => /^Clip (one|two)/.test(i.name)).length === 2);
    await C.writeText('');
    return app.exit(0);
  }

  // OD_TEST=shortcut: exactly what the iPhone shortcuts send (no useful content type, name in x-name-hint).
  if (process.env.OD_TEST === 'shortcut') {
    const LINK = `${R}/api/sc?k=${hub.key}&d=phone-1-sc&n=iPhone`;
    const post = async (doWhat, body, hint) => {
      const r = await fetch(`${LINK}&do=${doWhat}`, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream', ...(hint ? { 'x-name-hint': hint } : {}) } });
      return { status: r.status, ...(await r.json().catch(() => ({}))) };
    };
    const saved = (n) => fs.existsSync(path.join(hub.getSaveDir(), n));
    const ftyp = (brand, size) => { const b = Buffer.alloc(size); b.writeUInt32BE(24, 0); b.write('ftyp' + brand, 4, 'latin1'); return b; };
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(5000)]);
    const png = require('../src/main/icon').mark(64);

    let r = await post('send', 'https://example.com/a link from Safari');
    ok('shared text becomes text', r.status === 200 && hub.state.history[0].kind === 'text' && hub.state.history[0].from === 'iPhone', JSON.stringify(r));
    r = await post('send', ftyp('heic', 30000), 'IMG_1234.HEIC');
    ok('HEIC photo keeps its iPhone name', r.status === 200 && saved('IMG_1234.HEIC'), r.name);
    r = await post('send', jpeg, 'IMG_2000.HEIC');
    ok('photo converted to JPEG gets .jpg', r.status === 200 && saved('IMG_2000.jpg'), r.name);
    r = await post('send', ftyp('qt  ', 200000), '.');
    ok('video with no name gets a dated .mov name', r.status === 200 && /^Video .*\.mov$/.test(r.name || '') && saved(r.name), r.name);
    r = await post('send', Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), crypto.randomBytes(3000)]), 'Budget.xlsx');
    ok('a document keeps its own extension', r.status === 200 && saved('Budget.xlsx'), r.name);
    r = await post('send', crypto.randomBytes(1 << 20), 'Archive.bin');
    ok('unknown binary file is saved, not treated as text', r.status === 200 && saved('Archive.bin'), r.name);

    r = await post('clip', 'copied on the phone');
    ok('clipboard: new phone copy goes to the laptop', r.action === 'sent' && /sent/i.test(r.message), r.message);
    r = await post('clip', 'copied on the phone');
    ok('clipboard: pressing again does nothing', r.action === 'none', r.message);
    hub.addItem({ kind: 'text', fromType: 'laptop', from: 'This laptop', text: 'copied on the laptop' });
    r = await post('clip', 'copied on the phone');
    ok('clipboard: newer laptop copy comes back', r.action === 'received' && r.text === 'copied on the laptop', r.message);
    r = await post('clip', png);
    ok('clipboard: a copied image is sent as a photo', r.action === 'sent' && /^Clipboard photo .*\.png$/.test(r.name || '') && saved(r.name), r.name);
    r = await post('clip', '');
    ok('clipboard: empty clipboard is handled', r.status === 200 && r.action, JSON.stringify(r));
    // The hand-built Laptop Clipboard shortcut: Get Clipboard › Get Contents of URL (plain=1) › Copy to Clipboard.
    const plain = async (body) => { const x = await fetch(`${LINK}&do=clip&plain=1`, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } }); return { status: x.status, type: x.headers.get('content-type'), buf: Buffer.from(await x.arrayBuffer()) }; };
    let p = await plain('phone copy 2');
    ok('plain clipboard: new phone copy is sent, phone keeps it', p.buf.toString() === 'phone copy 2' && hub.state.history.some((i) => i.text === 'phone copy 2'));
    hub.addItem({ kind: 'text', fromType: 'laptop', from: 'This laptop', text: 'laptop copy 2' });
    p = await plain('phone copy 2');
    ok('plain clipboard: newer laptop copy is returned to copy', p.buf.toString() === 'laptop copy 2', p.buf.toString());
    p = await plain('laptop copy 2');
    ok('plain clipboard: in sync returns the same text', p.buf.toString() === 'laptop copy 2');
    p = await plain(png);
    ok('plain clipboard: copied image is sent and handed back intact', p.buf.equals(png) && /image\/png/.test(p.type || ''), p.type);
    p = await plain('');
    ok('plain clipboard: empty clipboard stays empty', p.status === 200 && p.buf.length === 0);
    r = await fetch(`${R}/api/sc?k=wrong&do=send`, { method: 'POST', body: 'x' });
    ok('wrong key refused', r.status === 401, String(r.status));

    // The setup screen on the phone (served by this laptop, so it shows the current code).
    const phone = new BrowserWindow({ width: 390, height: 844, show: true, webPreferences: { partition: 'sc-phone' } });
    phone.webContents.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
    await phone.loadURL(`http://127.0.0.1:${hub.port}/#k=${hub.key}`); await wait(1500);
    await phone.webContents.executeJavaScript(`document.getElementById('btn-settings').click()`); await wait(700);
    await phone.webContents.executeJavaScript(`document.getElementById('gest').click()`); await wait(1200);
    await phone.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'phone-shortcuts.png'), i.toPNG()));
    const errs = await phone.webContents.executeJavaScript('window.__errs || []');
    ok('no page errors', errs.length === 0, errs.join(' | '));
    return app.exit(0);
  }

  // OD_TEST=code: a fresh phone (no storage, opened at the plain address) pairs by typing the laptop's code,
  // through the internet relay and directly over the local network.
  if (process.env.OD_TEST === 'code') {
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    const js = (w, code) => w.webContents.executeJavaScript(code);
    await js(win, `document.getElementById('btn-pair').click()`);
    await wait(2500);
    const shown = await js(win, `document.querySelector('.code-show')?.textContent || ''`);
    ok('laptop shows a pairing code', /^[A-Z2-9]{3} [A-Z2-9]{3}$/.test(shown), shown);
    await win.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'desk-pair.png'), i.toPNG()));
    for (const [label, start] of [['internet relay', relay + '/'], ['direct Wi-Fi', `http://127.0.0.1:${hub.port}/`]]) {
      const w = new BrowserWindow({ width: 390, height: 844, show: true, webPreferences: { partition: 'code-' + label } });
      w.webContents.setUserAgent(ua); await w.loadURL(start); await wait(1500);
      ok(`[${label}] fresh app asks to pair`, await js(w, `!document.getElementById('unpaired').hidden`));
      await js(w, `(() => { const i = document.getElementById('code-in'); i.value = 'ZZZ999'; i.dispatchEvent(new Event('input')); document.getElementById('code-form').requestSubmit(); })()`);
      await wait(2500);
      ok(`[${label}] wrong code refused`, await js(w, `!document.getElementById('unpaired').hidden`));
      if (label === 'internet relay') await w.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'phone-code.png'), i.toPNG()));
      await js(w, `(() => { const i = document.getElementById('code-in'); i.value = ${JSON.stringify(shown.toLowerCase())}; i.dispatchEvent(new Event('input')); document.getElementById('code-form').requestSubmit(); })()`);
      await wait(4000);
      const label2 = await js(w, `document.querySelector('.presence-label').textContent`);
      ok(`[${label}] right code pairs and connects`, /connected/.test(label2) && await js(w, `document.getElementById('unpaired').hidden`), label2);
      if (label === 'internet relay') await w.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'phone-paired.png'), i.toPNG()));
      w.destroy();
    }
    const errs = await win.webContents.executeJavaScript('window.__errs || []');
    ok('no page errors', errs.length === 0, errs.join(' | '));
    return app.exit(0);
  }

  // OD_TEST=homescreen: the iPhone case. Pair by scanning (browser), then open the home-screen app,
  // which has its own empty storage and starts at the manifest's start_url.
  if (process.env.OD_TEST === 'homescreen') {
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    const open = async (partition, url) => {
      const w = new BrowserWindow({ width: 390, height: 844, show: true, webPreferences: { partition } });
      w.webContents.setUserAgent(ua); await w.loadURL(url); await wait(2500); return w;
    };
    const js = (w, code) => w.webContents.executeJavaScript(code);
    const browser = await open('safari', `${relay}/#r=${hub.room.id}&k=${hub.key}`);
    const addr = await js(browser, 'location.href');
    ok('after scanning, the address keeps the pairing', addr.includes(`?p=${hub.room.id}.${hub.key}`), addr.replace(hub.key, 'KEY'));
    const mhref = await js(browser, `document.querySelector('link[rel=manifest]').href`);
    const man = await (await fetch(mhref)).json();
    ok('install manifest opens the app paired', man.start_url === `/?p=${hub.room.id}.${hub.key}`, man.start_url.replace(hub.key, 'KEY'));
    ok('browser shows connected', /connected/.test(await js(browser, `document.querySelector('.presence-label').textContent`)));
    browser.destroy();
    await wait(2500);
    const deskLabel = await win.webContents.executeJavaScript(`document.querySelector('.presence-label').textContent`);
    ok('laptop shows the phone as ready after it leaves', /ready/.test(deskLabel), deskLabel);
    // Home-screen app: brand-new storage (separate partition), opened at start_url, exactly like iOS does.
    const home = await open('homescreen', new URL(man.start_url, relay).href);
    const homeLabel = await js(home, `document.querySelector('.presence-label').textContent`);
    const unpairedShown = await js(home, `!document.getElementById('unpaired').hidden`);
    ok('home-screen app opens paired and connected', /connected/.test(homeLabel) && !unpairedShown, homeLabel);
    // Coming back from the background with a dead connection: reconnects on its own.
    await js(home, `(() => { const R = WebSocket.prototype.send; window.__sent = 0; WebSocket.prototype.send = function (d) { window.__sent++; return R.call(this, d); }; })()`);
    await js(home, `Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange'))`);
    await wait(3000);
    ok('returning to the app checks the connection', (await js(home, 'window.__sent')) >= 1 && /connected/.test(await js(home, `document.querySelector('.presence-label').textContent`)));
    // Send from the home-screen app, arrives on the laptop.
    await js(home, `document.getElementById('compose').value = 'from the home screen app'; document.getElementById('compose').dispatchEvent(new Event('input')); document.getElementById('btn-send').click()`);
    await wait(3000);
    ok('home-screen app can send to the laptop', hub.state.history.some((i) => i.text === 'from the home screen app'));
    await home.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'home-app.png'), i.toPNG()));
    await win.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'desk.png'), i.toPNG()));
    const errs = [...await win.webContents.executeJavaScript('window.__errs || []'), ...await js(home, 'window.__errs || []')];
    ok('no page errors', errs.length === 0, errs.join(' | '));
    return app.exit(0);
  }

  // OD_TEST=download: only measure laptop -> phone through the relay (file put on the laptop over loopback).
  if (process.env.OD_TEST === 'download') {
    const mb = Number(process.env.OD_MB || 40), data = crypto.randomBytes(mb * 1024 * 1024);
    const up = await (await fetch(`http://127.0.0.1:${hub.port}/api/file?k=${hub.key}&name=dl.bin`, { method: 'POST', body: data, duplex: 'half' })).json();
    const t0 = Date.now(); let got = 0, last = t0;
    try {
      const res = await fetch(`${R}/api/item/${up.id}?k=${hub.key}`);
      console.log('[test] status', res.status, res.headers.get('content-length'));
      const parts = [];
      for await (const c of res.body) { parts.push(c); got += c.length; if (Date.now() - last > 5000) { last = Date.now(); console.log('[test] got', (got / 1048576).toFixed(1), 'MB at', ((Date.now() - t0) / 1000).toFixed(0), 's'); } }
      ok(`${mb} MB download via relay`, sha(Buffer.concat(parts)) === sha(data), `${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (e) { ok(`${mb} MB download via relay`, false, `${e.cause?.message || e.message} after ${(got / 1048576).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)}s`); }
    return app.exit(0);
  }

  // Shortcut-style calls: key in the URL, no custom headers.
  let r = await fetch(`${R}/api/send?k=${hub.key}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello from mobile data' });
  ok('shortcut text via relay', r.status === 200, JSON.stringify(await r.json()));
  const photo = require('../src/main/icon').mark(900, { full: true });
  r = await fetch(`${R}/api/send?k=${hub.key}`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: photo });
  const pj = await r.json();
  ok('shortcut photo via relay (auto-named)', r.status === 200 && /^Photo .*\.png$/.test(pj.name), pj.name);
  r = await fetch(`${R}/api/latest?k=${hub.key}`);
  ok('get laptop clipboard via relay', r.status === 200);
  r = await fetch(`${R}/api/send?k=wrong`, { method: 'POST', body: 'x' });
  ok('wrong key rejected', r.status === 401, String(r.status));

  // 40 MB single streamed upload (flow control) then download it back and compare bytes.
  const big = crypto.randomBytes(40 * 1024 * 1024);
  let t = Date.now();
  r = await fetch(`${R}/api/file?k=${hub.key}&name=clip.mov`, { method: 'POST', body: big, duplex: 'half' });
  const bj = await r.json();
  ok('40 MB upload via relay', r.status === 200, `${((Date.now() - t) / 1000).toFixed(1)}s`);
  t = Date.now();
  const back = Buffer.from(await (await fetch(`${R}/api/item/${bj.id}?k=${hub.key}`)).arrayBuffer());
  ok('40 MB download via relay is byte-identical', sha(back) === sha(big), `${((Date.now() - t) / 1000).toFixed(1)}s`);
  const ranged = await fetch(`${R}/api/item/${bj.id}?k=${hub.key}`, { headers: { range: 'bytes=100-199' } });
  const rb = Buffer.from(await ranged.arrayBuffer());
  ok('video seeking (Range) via relay', ranged.status === 206 && rb.equals(big.subarray(100, 200)));

  // Someone who knows the room id but not the laptop's token cannot impersonate the laptop.
  const WebSocket = require('ws');
  const evil = await new Promise((res) => { const w = new WebSocket(`${relay.replace(/^http/, 'ws')}/r/${hub.room.id}/hub?token=${'x'.repeat(40)}`); w.on('open', () => res('opened')); w.on('unexpected-response', (_q, s) => res(s.statusCode)); w.on('error', () => res('error')); });
  ok('impostor laptop refused', evil === 403, String(evil));

  // The phone web app, opened from the relay, uploads a 70 MB video in resumable parts.
  const phone = new BrowserWindow({ width: 390, height: 844, show: true, webPreferences: { partition: 'relay-phone' } });
  phone.webContents.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
  await phone.loadURL(`${relay}/#r=${hub.room.id}&k=${hub.key}`);
  await wait(1500);
  const presence = await phone.webContents.executeJavaScript(`document.querySelector('.presence-label').textContent`);
  ok('phone app connected through relay', /anywhere/.test(presence), presence);
  await phone.webContents.executeJavaScript(`(() => {
    const dt = new DataTransfer();
    const buf = new Uint8Array(70 * 1024 * 1024); for (let i = 0; i < buf.length; i += 4096) buf[i] = i % 251;
    dt.items.add(new File([buf], 'Trip.mov', { type: 'video/quicktime' }));
    const inp = document.getElementById('file-input'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
  })()`);
  await wait(1200);
  await phone.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'relay-phone-uploading.png'), i.toPNG()));
  for (let i = 0; i < 900; i++) { if (fs.existsSync(path.join(hub.getSaveDir(), "Trip.mov"))) break; await wait(500); }
  const trip = path.join(hub.getSaveDir(), 'Trip.mov');
  ok('70 MB phone upload in parts arrived intact', fs.existsSync(trip) && fs.statSync(trip).size === 70 * 1024 * 1024);
  await wait(800);
  await phone.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'relay-phone-done.png'), i.toPNG()));
  await win.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'relay-desk.png'), i.toPNG()));

  // Gestures guide renders on the phone
  await phone.webContents.executeJavaScript(`document.getElementById('btn-settings').click()`);
  await wait(700);
  await phone.webContents.executeJavaScript(`document.getElementById('gest').click()`);
  await wait(1100);
  await phone.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, 'relay-phone-gestures.png'), i.toPNG()));

  const errs = [...await win.webContents.executeJavaScript('window.__errs || []'), ...await phone.webContents.executeJavaScript('window.__errs || []')];
  ok('no page errors', errs.length === 0, errs.join(' | '));
  fs.writeFileSync(path.join(outDir, 'relay-log.txt'), log.join('\n'));
  console.log('\n' + log.join('\n'));
  app.isQuitting = true; app.quit();
};
