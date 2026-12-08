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

module.exports = { readText, writeText, hasImage, readImagePNG, writeImage, isSensitive, fingerprint };
