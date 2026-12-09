// Clipboard adapter over Electron's async (W3C-style) clipboard API.
const { clipboard, ClipboardItem, nativeImage } = require('electron');

const raw = (f) => `electron application/osclipboard;format="${f}"`;
// Formats password managers set so clipboard tools skip their copies (Windows, macOS, KDE).
const SENSITIVE = ['ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'Clipboard Viewer Ignore',
  'org.nspasteboard.ConcealedType', 'org.nspasteboard.TransientType', 'x-kde-passwordManagerHint'];

async function readText() { try { return (await clipboard.readText()) || ''; } catch { return ''; } }
async function writeText(t) { await clipboard.writeText(t); }

async function hasImage() { try { return await clipboard.has('image/png'); } catch { return false; } }
/** PNG bytes of the clipboard image, or null. */
async function readImagePNG() {
  try {
    for (const item of await clipboard.read()) {
      if (!item.types.includes('image/png')) continue;
      const blob = await item.getType('image/png');
      return Buffer.from(await blob.arrayBuffer());
    }
  } catch {}
  return null;
}
/** Accepts PNG bytes, or a file path of any image format Electron can decode. */
async function writeImage(pngOrPath) {
  let png = pngOrPath;
  if (typeof pngOrPath === 'string') {
    const img = nativeImage.createFromPath(pngOrPath);
    if (img.isEmpty()) return null;
    png = img.toPNG();
  }
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  return png;
}
async function isSensitive() {
  for (const f of SENSITIVE) { try { if (await clipboard.has(raw(f))) return true; } catch {} }
  return false;
}
/** Cheap content fingerprint (samples ~4k bytes). */
function fingerprint(buf) {
  if (!buf?.length) return '';
  let h = 2166136261; const step = Math.max(1, Math.floor(buf.length / 4096));
  for (let i = 0; i < buf.length; i += step) { h ^= buf[i]; h = Math.imul(h, 16777619); }
  return `${buf.length}:${h >>> 0}`;
}

// ---------- files on the clipboard (paste into a folder, chat or email; Ctrl+C on files in the file manager) ----------
const { execFile } = require('child_process');
const run = (cmd, args, env) => new Promise((resolve) => {
  execFile(cmd, args, { env: { ...process.env, ...env }, windowsHide: true, timeout: 15000, maxBuffer: 1 << 20 }, (err, stdout) => resolve(err ? null : String(stdout)));
});
const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-Command'];

/** The copied-files list as text (file:// URIs, one per line), or '' (cheap: no process is spawned). */
async function readFileList() {
  try {
    if (!(await clipboard.has('text/uri-list'))) return '';
    for (const item of await clipboard.read()) {
      if (!item.types.includes('text/uri-list')) continue;
      return (await (await item.getType('text/uri-list')).text()).trim();
    }
  } catch {}
  return '';
}
/** Local paths from a file list. */
function pathsOf(list) {
  const { fileURLToPath } = require('url');
  return list.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('file:')).map((l) => { try { return fileURLToPath(l); } catch { return null; } }).filter(Boolean);
}
/**
 * Put files on the clipboard, so Ctrl+V pastes them into a folder, a chat or an email.
 * `imagePath` (Windows): also put the picture itself on, so it pastes into documents and image editors too.
 */
async function writeFiles(paths, imagePath) {
  if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms, System.Drawing',
      '$c = New-Object System.Collections.Specialized.StringCollection',
      'foreach ($x in ($env:OD_PATHS | ConvertFrom-Json)) { [void]$c.Add($x) }',
      '$d = New-Object System.Windows.Forms.DataObject',
      '$d.SetFileDropList($c)',
      'if ($env:OD_IMAGE) { try { $d.SetImage([System.Drawing.Image]::FromFile($env:OD_IMAGE)) } catch {} }',
      '[System.Windows.Forms.Clipboard]::SetDataObject($d, $true)',
    ].join('; ');
    return (await run('powershell.exe', [...PS, script], { OD_PATHS: JSON.stringify(paths), OD_IMAGE: imagePath || '' })) !== null;
  }
  if (process.platform === 'darwin') {
    return (await run('osascript', ['-e', 'on run argv', '-e', 'set the clipboard to (POSIX file (item 1 of argv))', '-e', 'end run', paths[0]])) !== null;
  }
  return new Promise((resolve) => {
    const p = require('child_process').spawn('xclip', ['-selection', 'clipboard', '-t', 'text/uri-list'], { stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('error', () => resolve(false)); p.on('close', (c) => resolve(c === 0));
    p.stdin.end(paths.map((x) => 'file://' + encodeURI(x)).join('\n'));
  });
}

module.exports = { readText, writeText, hasImage, readImagePNG, writeImage, isSensitive, fingerprint, readFileList, pathsOf, writeFiles };
