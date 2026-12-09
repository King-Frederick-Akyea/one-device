const { app, BrowserWindow, Tray, Menu, nativeImage, Notification, ipcMain, shell, dialog, globalShortcut, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const { Hub } = require('./hub');
const { Tunnel } = require('./tunnel');
const { trayIcon, appIcon } = require('./icon');
const C = require('./clip');

const DEV_ARGS = app.isPackaged ? [] : [path.resolve(__dirname, '..', '..')];
const MAC = process.platform === 'darwin';
// macOS already uses Cmd+Opt+Space (Finder search) and Ctrl+Opt+Space (input sources), so the Mac gets Ctrl+Opt+O.
const HOTKEY = MAC ? 'Control+Alt+O' : 'Control+Alt+Space';
const CONFIG_REPO = () => (CONFIG.repo || '');
// Your private relay (Cloudflare Worker). Lets phones reach this laptop from any network.
const CONFIG = (() => { try { return require('../config.json'); } catch { return {}; } })();
const DEFAULT_RELAY = process.env.OD_RELAY || CONFIG.relayUrl || '';

const SHOT = process.env.OD_SHOT; // screenshot harness: isolated profile + scripted traffic
if (SHOT) app.setPath('userData', path.join(SHOT, 'profile'));
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setAppUserModelId('One Device');

let win, tray, hub, settings, tunnel;

// macOS: files dropped on the Dock icon (or opened with One Device) go to the phone.
const pendingOpen = [];
app.on('will-finish-launching', () => {
  app.on('open-file', (e, p) => {
    e.preventDefault();
    if (hub) { hub.shareLaptopPaths([p]); notify('Sent to phone', path.basename(p)); } else pendingOpen.push(p);
  });
});
app.on('activate', () => showWindow()); // clicking the Dock icon reopens the window
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch {}
  return {
    saveDir: path.join(app.getPath('downloads'), 'One Device'),
    syncClipboard: true,
    syncImages: true,
    copyIncomingImages: true, // received photos, videos and files land on the clipboard, ready to paste
    syncFiles: true,          // files copied in the file manager (Ctrl+C) go to the phone
    openAtLogin: false,
    relayUrl: DEFAULT_RELAY,
    ...s,
    ...(process.env.OD_RELAY ? { relayUrl: process.env.OD_RELAY } : {}),
    ...(!s.relayUrl && DEFAULT_RELAY ? { relayUrl: DEFAULT_RELAY } : {}),
  };
}
function saveSettings() { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); }

// ---------- clipboard watcher (laptop -> phones, automatic) ----------
// Copies flagged as sensitive (password managers) are never synced.
const clip = { text: '', imgSig: '', files: '', writtenText: null, writtenImgSig: null, writtenFiles: null, busy: false, lastImgCheck: 0 };

async function setClipText(t) { clip.writtenText = clip.text = t; await C.writeText(t); }
async function setClipImage(src) {
  const png = await C.writeImage(src);
  if (png) clip.writtenImgSig = clip.imgSig = C.fingerprint(png);
  return !!png;
}
// A received file goes on the clipboard as a file (Ctrl+V into a folder, chat or email), and a photo also as a
// picture (Ctrl+V into a document). What we write is remembered, so the watcher doesn't send it back.
async function setClipFile(item) {
  const isImage = /^image\/(png|jpeg|gif|bmp)/.test(item.mime || '');
  const ok = await C.writeFiles([item.path], process.platform === 'win32' && isImage ? item.path : null);
  if (!ok && isImage) return setClipImage(item.path);
  clip.files = clip.writtenFiles = await C.readFileList();
  clip.text = clip.writtenText = await C.readText();
  if (await C.hasImage()) clip.imgSig = clip.writtenImgSig = C.fingerprint(await C.readImagePNG());
  return ok;
}
async function pollClipboard() {
  const text = await C.readText();
  if (text && text !== clip.text) {
    clip.text = text;
    if (text === clip.writtenText || !text.trim() || text.length > 1_000_000 || await C.isSensitive()) return;
    hub.addItem({ kind: 'text', fromType: 'laptop', from: 'This laptop', text });
    return;
  }
  // Files copied in File Explorer / Finder (Ctrl+C): shared with the phone. Nothing is copied or uploaded;
  // the phone fetches a file only when it asks for it.
  if (settings.syncFiles) {
    const list = await C.readFileList();
    if (list !== clip.files) {
      clip.files = list;
      if (list && list !== clip.writtenFiles) {
        const paths = C.pathsOf(list).filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }).slice(0, 30);
        if (paths.length) hub.shareLaptopPaths(paths, { clip: true });
      }
    }
    if (list) return; // copied files: any picture preview that comes with them is not a separate copy
  }
  // Images are checked less often: reading one means encoding a PNG.
  if (!settings.syncImages || text || Date.now() - clip.lastImgCheck < 1200 || !(await C.hasImage())) return;
  clip.lastImgCheck = Date.now();
  const png = await C.readImagePNG();
  const sig = C.fingerprint(png);
  if (!sig || sig === clip.imgSig) return;
  clip.imgSig = sig;
  if (sig === clip.writtenImgSig || await C.isSensitive()) return;
  const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '.');
  const name = `Clipboard image ${stamp}.png`;
  const file = path.join(hub.outbox, name);
  fs.writeFileSync(file, png);
  hub.addItem({ kind: 'file', fromType: 'laptop', from: 'This laptop', name, size: png.length, mime: 'image/png', path: file, clip: true });
}
async function startClipboardWatcher() {
  clip.text = await C.readText();
  clip.imgSig = C.fingerprint(await C.readImagePNG());
  clip.files = await C.readFileList();
  setInterval(async () => {
    if (!settings.syncClipboard || clip.busy) return;
    clip.busy = true;
    try { await pollClipboard(); } catch (e) { console.warn('clipboard poll', e.message); } finally { clip.busy = false; }
  }, 500);
}

// ---------- phone -> laptop ----------
async function onIncoming(item) {
  try { await deliver(item); } catch (e) { console.warn('deliver failed', e); }
}
// Clipboard syncs (item.clip) are silent: the clipboard just changes, like copying on this laptop.
// Things you deliberately share get one notification.
async function deliver(item) {
  if (item.kind === 'text') {
    await setClipText(item.text);
    if (!item.clip) notify(`Copied from ${item.from}`, item.text.length > 140 ? item.text.slice(0, 140) + '…' : item.text);
    return;
  }
  const onClip = settings.copyIncomingImages && await setClipFile(item);
  if (item.clip) return;
  const kind = /^image\//.test(item.mime || '') ? 'Photo' : /^video\//.test(item.mime || '') ? 'Video' : 'File';
  notify(`${kind} from ${item.from}`, `${item.name}${onClip ? ' is on your clipboard, ready to paste' : ` saved to ${path.basename(path.dirname(item.path))}`}`, () => shell.showItemInFolder(item.path), item.path);
}

function notify(title, body, onClick, imagePath) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false, icon: imagePath && /\.(png|jpe?g)$/i.test(imagePath) ? imagePath : appIcon() });
  n.on('click', () => (onClick ? onClick() : showWindow()));
  n.show();
}

// ---------- window / tray ----------
function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 1080, height: 740, minWidth: 380, minHeight: 520, show: false,
    title: 'One Device', icon: appIcon(),
    backgroundColor: dark ? '#141312' : '#F3F0EA',
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: '#00000000', symbolColor: dark ? '#E9E5DE' : '#1A1917', height: 44 },
    trafficLightPosition: { x: 16, y: 15 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
  });
  win.loadURL(`http://127.0.0.1:${hub.port}/?desk=1#k=${hub.key}`);
  win.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); win.hide(); } });
  nativeTheme.on('updated', () => {
    if (process.platform !== 'darwin') win.setTitleBarOverlay({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#E9E5DE' : '#1A1917', height: 44 });
  });
  // Locked down: the window can only ever show our own page; links open in the real browser.
  const own = (u) => u.startsWith(`http://127.0.0.1:${hub.port}/`);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!own(url)) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  win.webContents.session.setPermissionRequestHandler((_wc, perm, cb) => cb(['clipboard-sanitized-write', 'clipboard-read', 'notifications'].includes(perm)));
}
function showWindow() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
function toggleWindow() { if (win.isVisible() && win.isFocused()) win.hide(); else showWindow(); }

function createTray() {
  tray = new Tray(trayIcon(MAC));
  tray.setToolTip('One Device');
  tray.on('click', toggleWindow);
  const rebuild = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open One Device', accelerator: HOTKEY, click: showWindow },
    { label: 'Send files to phone…', click: pickAndShare },
    { type: 'separator' },
    { label: 'Sync clipboard', type: 'checkbox', checked: settings.syncClipboard, click: (m) => { settings.syncClipboard = m.checked; saveSettings(); pushSettings(); } },
    { label: 'Open received folder', click: () => { fs.mkdirSync(settings.saveDir, { recursive: true }); shell.openPath(settings.saveDir); } },
    { type: 'separator' },
    { label: 'Quit One Device', click: () => { app.isQuitting = true; app.quit(); } },
  ]));
  rebuild();
  tray.rebuild = rebuild;
}
async function pickAndShare() {
  const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], title: 'Send to phone' });
  if (!r.canceled) hub.shareLaptopPaths(r.filePaths);
}
function pushSettings() { win?.webContents.send('settings', settings); tray?.rebuild?.(); }

// Windows Explorer: right-click > Send to > One Device
function ensureSendTo() {
  if (process.platform !== 'win32') return;
  try {
    const link = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'SendTo', 'One Device (phone).lnk');
    shell.writeShortcutLink(link, fs.existsSync(link) ? 'replace' : 'create', {
      target: process.execPath, args: [...DEV_ARGS.map((a) => `"${a}"`), '--send'].join(' '),
      description: 'Send to your phone with One Device', icon: process.execPath, iconIndex: 0,
    });
  } catch (e) { console.warn('SendTo link failed', e.message); }
  // Right-click > "Send to phone", directly in the menu (no Send to submenu). Current user only; the
  // uninstaller removes it (build/installer.nsh). On Windows 11 it sits under "Show more options".
  if (!app.isPackaged) return;
  const key = 'HKCU\\Software\\Classes\\*\\shell\\OneDevice';
  const reg = (args) => require('child_process').execFile('reg.exe', ['add', ...args, '/f'], { windowsHide: true }, () => {});
  reg([key, '/ve', '/d', 'Send to phone']);
  reg([key, '/v', 'Icon', '/d', `"${process.execPath}",0`]);
  reg([key, '/v', 'MultiSelectModel', '/d', 'Player']);
  reg([`${key}\\command`, '/ve', '/d', `"${process.execPath}" --send "%1"`]);
}
function filesFromArgv(argv) {
  const i = argv.indexOf('--send');
  if (i < 0) return [];
  return argv.slice(i + 1).filter((a) => !a.startsWith('--') && fs.existsSync(a));
}

// ---------- updates: download quietly from GitHub Releases, install on next restart ----------
function startAutoUpdate() {
  if (!app.isPackaged) return;
  if (MAC) return startMacUpdateCheck();
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-downloaded', (i) => notify('One Device updated', `Version ${i.version} installs when you restart`, () => { app.isQuitting = true; autoUpdater.quitAndInstall(); }));
    autoUpdater.on('error', () => {});
    const check = () => autoUpdater.checkForUpdates().catch(() => {});
    check(); setInterval(check, 3600 * 1000);
  } catch (e) { console.warn('updater unavailable', e.message); }
}

// macOS only installs updates in place for apps signed with a paid Apple certificate.
// Until then: check GitHub for a newer release and offer the download.
function startMacUpdateCheck() {
  const repo = CONFIG_REPO(); if (!repo) return;
  const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
  let told = '';
  const check = async () => {
    try {
      const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { accept: 'application/vnd.github+json' } });
      if (!r.ok) return;
      const v = String((await r.json()).tag_name || '').replace(/^v/, '');
      if (v && v !== told && newer(v, app.getVersion())) {
        told = v;
        notify('One Device update', `Version ${v} is ready. Click to download.`, () => shell.openExternal(`https://github.com/${repo}/releases/latest/download/One-Device.dmg`));
      }
    } catch {}
  };
  check(); setInterval(check, 3600 * 1000);
}

// The relay keeps the current pairing code for 15 minutes so a phone can pair by typing it.
function sendPairCode(c = hub._code) {
  if (!c || c.exp < Date.now() || !tunnel) return;
  tunnel.send({ t: 'pair-code', code: c.code, room: hub.room.id, key: hub.key, exp: c.exp });
}

// ---------- relay (any network) ----------
function startTunnel() {
  tunnel?.stop(); tunnel = null;
  if (!settings.relayUrl) { win?.webContents.send('relay', 'off'); return; }
  tunnel = new Tunnel({ relayUrl: settings.relayUrl, room: hub.room.id, token: hub.room.token, port: hub.port, hub });
  tunnel.on('status', (st) => { win?.webContents.send('relay', st); if (st === 'online') sendPairCode(); });
  tunnel.start();
}

// ---------- IPC for the dashboard ----------
function wireIpc() {
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:set', (_e, patch) => {
    Object.assign(settings, patch);
    if ('openAtLogin' in patch) app.setLoginItemSettings({ openAtLogin: !!patch.openAtLogin, args: [...DEV_ARGS, '--hidden'] });
    saveSettings(); pushSettings();
    if ('relayUrl' in patch) startTunnel();
    return settings;
  });
  ipcMain.handle('folder:pick', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.saveDir, title: 'Where should phone files go?' });
    if (r.canceled) return settings;
    settings.saveDir = r.filePaths[0]; saveSettings(); pushSettings(); return settings;
  });
  ipcMain.handle('relay:status', () => (tunnel ? tunnel.status : 'off'));
  ipcMain.handle('pair:info', async () => {
    const addrs = hub.addresses();
    const relay = settings.relayUrl ? settings.relayUrl.replace(/\/$/, '') : '';
    const url = hub.pairUrl(relay);
    return {
      code: (() => { const c = hub.pairCode(); sendPairCode(c); return c.code; })(),
      url, relay, room: hub.room.id, relayStatus: tunnel ? tunnel.status : 'off', lanUrl: hub.lanUrl(addrs[0]?.address),
      key: hub.key, port: hub.port, host: hub.hostname(),
      addresses: addrs.map((a) => a.address),
      qr: await QRCode.toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#1A1917', light: '#0000' } }),
      qrLan: await QRCode.toString(hub.lanUrl(addrs[0]?.address), { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#1A1917', light: '#0000' } }),
    };
  });
  ipcMain.handle('pair:reset', () => { hub.resetKey(); return true; });
  ipcMain.handle('share:paths', (_e, paths) => hub.shareLaptopPaths(paths).map((i) => hub.publicItem(i)));
  ipcMain.handle('share:pick', pickAndShare);
  ipcMain.handle('item:reveal', (_e, id) => { const it = hub.getItem(id); if (it?.path) shell.showItemInFolder(it.path); });
  ipcMain.handle('item:open', (_e, id) => { const it = hub.getItem(id); if (it?.path) shell.openPath(it.path); });
  ipcMain.handle('item:copy', async (_e, id) => {
    const it = hub.getItem(id);
    if (!it) return false;
    if (it.kind === 'text') { await setClipText(it.text); return true; }
    return setClipImage(it.path);
  });
  ipcMain.on('item:drag', (e, id) => {
    const it = hub.getItem(id);
    if (!it?.path) return;
    let icon = nativeImage.createFromPath(it.path);
    icon = icon.isEmpty() ? appIcon() : icon.resize({ width: 96 });
    e.sender.startDrag({ file: it.path, icon });
  });
}

// The Wi-Fi name tells the iPhone shortcuts when they can skip the internet and talk to this laptop directly.
function readWifi() {
  const cmd = process.platform === 'win32' ? ['netsh', ['wlan', 'show', 'interfaces']]
    : process.platform === 'darwin' ? ['/usr/sbin/networksetup', ['-getairportnetwork', 'en0']]
    : ['nmcli', ['-t', '-f', 'active,ssid', 'dev', 'wifi']];
  return new Promise((resolve) => require('child_process').execFile(cmd[0], cmd[1], { windowsHide: true, timeout: 5000 }, (err, out = '') => {
    let m;
    if (process.platform === 'win32') m = out.match(/^\s*SSID\s*:\s*(.+)$/m);
    else if (process.platform === 'darwin') m = out.match(/Network:\s*(.+)$/m);
    else m = out.match(/^yes:(.+)$/m);
    resolve(m ? m[1].trim() : null);
  }));
}
function watchWifi() {
  const check = async () => {
    const w = await readWifi();
    if (w !== hub.wifi) { hub.wifi = w; hub.broadcast?.({ type: 'lan', lan: hub.lanInfo() }); }
  };
  check(); setInterval(check, 60 * 1000);
}

app.whenReady().then(async () => {
  settings = loadSettings();
  hub = new Hub({ port: SHOT ? Number(process.env.OD_PORT || 47101) : 47100, dataDir: app.getPath('userData'), getSaveDir: () => settings.saveDir, onIncoming });
  try { await hub.start(); } catch (e) {
    dialog.showErrorBox('One Device', `Couldn't start on port ${hub.port}: ${e.message}`); app.quit(); return;
  }
  watchWifi();
  wireIpc();
  createWindow();
  startTunnel();
  createTray();
  if (SHOT) {
    settings.saveDir = path.join(SHOT, 'received');
    win.webContents.on('console-message', (e) => console.log('[desk]', e.message));
    win.once('ready-to-show', () => {
      showWindow();
      if (app.isPackaged) return; // test harness scripts are not shipped
      if (process.env.OD_RELAY) require('../../scripts/relay-test')({ hub, win, outDir: SHOT, relay: settings.relayUrl, tunnelStatus: () => tunnel?.status, startWatcher: startClipboardWatcher, C });
      else require('../../scripts/shot')({ hub, win, outDir: SHOT });
    });
    return;
  }
  startClipboardWatcher();
  ensureSendTo();
  startAutoUpdate();
  globalShortcut.register(HOTKEY, toggleWindow);

  const initial = [...filesFromArgv(process.argv), ...pendingOpen.splice(0)];
  if (initial.length) hub.shareLaptopPaths(initial);
  if (!process.argv.includes('--hidden') && !initial.length) win.once('ready-to-show', showWindow);
});

app.on('second-instance', (_e, argv) => {
  const files = filesFromArgv(argv);
  if (files.length) { hub.shareLaptopPaths(files); sentNotice(files); }
  else showWindow();
});
// Right-clicking 10 files starts 10 commands: one notification for the batch.
let sentBatch = [], sentTimer = 0;
function sentNotice(files) {
  sentBatch.push(...files);
  clearTimeout(sentTimer);
  sentTimer = setTimeout(() => {
    notify('Sent to phone', sentBatch.length === 1 ? path.basename(sentBatch[0]) : `${sentBatch.length} files`);
    sentBatch = [];
  }, 800);
}
app.on('window-all-closed', (e) => e.preventDefault?.());
app.on('will-quit', () => { globalShortcut.unregisterAll(); tunnel?.stop(); hub?.stop(); });
