// Motion: physical springs baked into CSS linear() easings, FLIP layout transitions, and the "fly" handoff.
export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Sample a damped spring (0 -> 1) into a CSS linear() easing. */
function springEasing(stiffness, damping, mass = 1) {
  const pts = []; let x = 0, v = 0; const dt = 1 / 240;
  const samples = [];
  for (let t = 0; t < 3; t += dt) {
    const a = (-stiffness * (x - 1) - damping * v) / mass;
    v += a * dt; x += v * dt; samples.push(x);
    if (t > 0.2 && Math.abs(x - 1) < 0.0005 && Math.abs(v) < 0.001) break;
  }
  const n = 48;
  for (let i = 0; i <= n; i++) pts.push(+samples[Math.round((i / n) * (samples.length - 1))].toFixed(4));
  pts[n] = 1;
  return `linear(${pts.join(', ')})`;
}
const supportsLinear = CSS.supports?.('animation-timing-function', 'linear(0, 1)');
export const spring = {
  soft: supportsLinear ? springEasing(170, 24) : 'cubic-bezier(.2, .9, .25, 1)',
  bouncy: supportsLinear ? springEasing(260, 14) : 'cubic-bezier(.3, 1.4, .5, 1)',
  snappy: supportsLinear ? springEasing(380, 32) : 'cubic-bezier(.2, .9, .3, 1)',
};

export function flipCapture(els) {
  const m = new Map();
  for (const el of els) m.set(el, el.getBoundingClientRect());
  return m;
}
export function flipPlay(snap, duration = 560) {
  if (reduced()) return;
  for (const [el, r0] of snap) {
    if (!el.isConnected) continue;
    const r1 = el.getBoundingClientRect();
    const dx = r0.left - r1.left, dy = r0.top - r1.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    el._flip?.cancel();
    el._flip = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration, easing: spring.soft, composite: 'add' });
  }
}
export function enter(el, delay = 0) {
  if (reduced()) return;
  el.animate(
    [{ opacity: 0, transform: 'translateY(-12px) scale(.95)', filter: 'blur(6px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }],
    { duration: 620, delay, easing: spring.soft, fill: 'backwards' },
  );
}
export async function leave(el, delay = 0) {
  if (reduced() || !el.isConnected) return;
  const h = el.offsetHeight;
  el.style.pointerEvents = 'none';
  await el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)', filter: 'blur(4px)' }],
    { duration: 200, delay, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' }).finished;
  await el.animate([{ height: h + 'px', marginBottom: '0px' }, { height: '0px', marginBottom: '-12px', paddingTop: 0, paddingBottom: 0 }],
    { duration: 260, easing: spring.snappy, fill: 'forwards' }).finished;
}

/** A small card leaves the drop point / composer and arcs into its place in the feed. */
export function flyTo(fromRect, target, imgUrl, label) {
  if (reduced() || !target?.isConnected) return;
  const size = 76;
  const f = document.createElement('div');
  f.className = 'flyer';
  f.style.cssText = `left:${fromRect.left + fromRect.width / 2 - size / 2}px;top:${fromRect.top + fromRect.height / 2 - size / 2}px;width:${size}px;height:${size}px`;
  if (imgUrl) f.innerHTML = `<img src="${imgUrl}" alt="">`;
  else { f.textContent = (label || '').slice(0, 18); f.style.padding = '8px'; f.style.textAlign = 'center'; f.style.lineHeight = '1.2'; }
  document.body.append(f);
  const sx = fromRect.left + fromRect.width / 2, sy = fromRect.top + fromRect.height / 2;
  requestAnimationFrame(() => {
    const t = target.getBoundingClientRect();
    const tx = t.left + Math.min(t.width, 160) / 2 - sx, ty = t.top + 40 - sy;
    const lift = Math.min(140, Math.abs(tx) * 0.25 + 60);
    target.animate([{ opacity: 0.25 }, { opacity: 0.25, offset: 0.55 }, { opacity: 1 }], { duration: 720, easing: 'ease-out' });
    f.animate([
      { transform: 'translate(0,0) scale(.6) rotate(-6deg)', opacity: 0 },
      { transform: 'translate(0,0) scale(1.05) rotate(-3deg)', opacity: 1, offset: 0.14 },
      { transform: `translate(${tx * 0.5}px, ${ty * 0.5 - lift}px) scale(1) rotate(2deg)`, offset: 0.55 },
      { transform: `translate(${tx}px, ${ty}px) scale(.55) rotate(0)`, opacity: 0 },
    ], { duration: 720, easing: 'cubic-bezier(.45,.05,.3,1)' }).finished.then(() => f.remove());
  });
}
