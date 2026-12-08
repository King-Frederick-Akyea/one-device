// Visual check: `OD_SHOT=<outdir> npx electron .` loads this from main.js.
// Pushes real traffic through the hub's HTTP API, then screenshots the laptop dashboard and a phone-sized view.
const { BrowserWindow, app } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function req(hub, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: hub.port, path: p, method, headers: { 'x-key': hub.key, 'x-device-id': 'test-iphone', 'x-device-name': 'iPhone', ...headers } }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c).toString() }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

module.exports = async function shot({ hub, win, outDir }) {
  if (process.env.OD_THEME) require('electron').nativeTheme.themeSource = process.env.OD_THEME;
  fs.mkdirSync(outDir, { recursive: true });
  const { mark } = require('../src/main/icon');
  const log = [];
  await wait(1200);
  await win.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, '0-desk-empty.png'), i.toPNG()));

  const phone = new BrowserWindow({ width: 390, height: 844, show: true, x: 40, y: 40, webPreferences: { partition: 'phone-test' } });
  phone.webContents.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
  const ip = hub.addresses()[0]?.address || '127.0.0.1';
  await phone.loadURL(`http://${ip}:${hub.port}/#k=${hub.key}`);
  await wait(1000);

  // real API traffic
  log.push(['text', (await req(hub, 'POST', '/api/text', 'Meeting notes link: https://example.com/notes/q4-plan\nRemember to send the deck before 3pm.', { 'content-type': 'text/plain' })).status]);
  await wait(500);
  hub.addItem({ kind: 'text', fromType: 'laptop', from: 'This laptop', text: 'npm run build && npm run deploy -- --prod' });
  await wait(500);
  const img = mark(640, { full: true });
  log.push(['file', (await req(hub, 'POST', '/api/file', img, { 'x-filename': encodeURIComponent('IMG_4821.png'), 'content-length': img.length })).status]);
  const tap1 = JSON.parse((await req(hub, 'POST', '/api/tap', 'npm run build && npm run deploy -- --prod')).body);
  const tap2 = JSON.parse((await req(hub, 'POST', '/api/tap', 'fresh phone copy')).body);
  const tap3 = JSON.parse((await req(hub, 'POST', '/api/tap', 'fresh phone copy')).body);
  hub.addItem({ kind: 'text', fromType: 'laptop', from: 'This laptop', text: 'Wi-Fi password is on the fridge' });
  const tap4 = JSON.parse((await req(hub, 'POST', '/api/tap', 'fresh phone copy')).body);
  log.push(['tap same-as-laptop (expect none)', tap1.action], ['tap new (expect sent)', tap2.action], ['tap repeat (expect none)', tap3.action], ['tap after laptop copy (expect received)', tap4.action]);
  log.push(['unauth', (await req(hub, 'GET', '/api/ping', null, { 'x-key': 'nope' })).status]);

  // a slow in-flight upload so the progress card is visible
  const big = Buffer.alloc(6 * 1024 * 1024, 7);
  const slow = http.request({ host: '127.0.0.1', port: hub.port, path: '/api/file', method: 'POST', headers: { 'x-key': hub.key, 'x-device-name': 'iPhone', 'x-device-id': 'test-iphone', 'x-filename': 'Holiday.mov', 'x-item-id': 'slow-upload-0001', 'content-length': big.length } });
  slow.on('error', () => {});
  slow.on('response', (r) => r.resume());
  slow.write(big.subarray(0, big.length * 0.62));
  await wait(1400);

  await win.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, '1-desk-feed.png'), i.toPNG()));
  await phone.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, '2-phone-feed.png'), i.toPNG()));
  slow.end(big.subarray(big.length * 0.62));
  await wait(900);
  await win.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, '3-desk-done.png'), i.toPNG()));

  await win.webContents.executeJavaScript(`document.getElementById('btn-pair').click()`);
  await wait(900);
  await win.webContents.capturePage().then((i) => fs.writeFileSync(path.join(outDir, '4-desk-pair.png'), i.toPNG()));

  const errs = await win.webContents.executeJavaScript('window.__errs || []');
  const files = fs.readdirSync(hub.getSaveDir());
  fs.writeFileSync(path.join(outDir, 'log.json'), JSON.stringify({ log, errs, saved: files }, null, 2));
  app.isQuitting = true; app.quit();
};
