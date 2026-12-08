// Picks the right installer for this computer. Files come from the latest GitHub Release.
const REPO = 'King-Frederick-Akyea/one-device';
const base = `https://github.com/${REPO}/releases/latest/download/`;
const ua = navigator.userAgent;
const builds = {
  win: { label: 'Windows', file: 'One-Device-Setup-x64.exe' },
  mac: { label: 'Mac', file: 'One-Device.dmg' },
  linux: { label: 'Linux', file: 'One-Device-x86_64.AppImage' },
};
const os = /Mac/.test(ua) ? 'mac' : /Linux|X11/.test(ua) && !/Android/.test(ua) ? 'linux' : 'win';
const mobile = /iPhone|iPad|Android/.test(ua);
const main = document.getElementById('dl-main');
if (mobile) {
  main.textContent = 'Open the app';
  main.href = '/';
  document.getElementById('dl-note').textContent = 'Install One Device on your laptop first, then scan its code';
} else {
  main.textContent = `Download for ${builds[os].label}`;
  main.href = base + builds[os].file;
}
document.getElementById('others').innerHTML = Object.entries(builds).filter(([k]) => mobile || k !== os)
  .map(([, b]) => `<a href="${base + b.file}">${b.label}</a>`).join('');
