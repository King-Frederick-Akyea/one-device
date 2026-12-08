// Draws the One Device mark in code (persimmon squircle, white ring and dot) and encodes it as PNG.
const zlib = require('zlib');
const ni = () => require('electron').nativeImage;

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgbaAt) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const [r, g, b, a] = rgbaAt(x + 0.5, y + 0.5);
    raw.set([r, g, b, a], y * (size * 4 + 1) + 1 + x * 4);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const clamp = (v) => Math.max(0, Math.min(1, v));
function squircle(px, py, s, r) { // signed distance to a rounded square centred in s*s
  const h = s / 2, qx = Math.abs(px - h) - (h - r), qy = Math.abs(py - h) - (h - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
function mark(size, { mono = false, full = false } = {}) {
  const s = size, pad = full ? -s : s * 0.06, inner = s - pad * 2, aa = 1;
  return png(size, (x, y) => {
    const bg = clamp(0.5 - squircle(x - pad, y - pad, inner, inner * 0.3) / aa);
    const d = Math.hypot(x - s / 2, y - s / 2);
    const ring = clamp(0.5 - (Math.abs(d - s * 0.215) - s * 0.055) / aa);
    const dot = clamp(0.5 - (d - s * 0.075) / aa);
    const fg = Math.max(ring, dot);
    if (mono) return [255, 255, 255, Math.round(255 * fg)];
    // persimmon background, white glyph
    const r = 255, g = Math.round(91 + (255 - 91) * fg), b = Math.round(46 + (255 - 46) * fg);
    return [r, g, b, Math.round(255 * bg)];
  });
}

let _app, _tray;
function appIcon() { return (_app ||= ni().createFromBuffer(mark(256))); }
function trayIcon(mac = false) {
  if (_tray) return _tray;
  // macOS menu bar: a monochrome template image that follows light/dark menu bars automatically.
  const sz = mac ? 18 : 16;
  const img = ni().createFromBuffer(mark(sz, { mono: mac }), { scaleFactor: 1 });
  img.addRepresentation({ scaleFactor: 2, buffer: mark(sz * 2, { mono: mac }) });
  if (mac) img.setTemplateImage(true);
  return (_tray = img);
}
module.exports = { appIcon, trayIcon, mark };
