// Renders the app's CSS logo animation (same CSS + markup as BrandEmblem.jsx) into frame sequences.
// Usage: node render-anim.js <repo-dir> <out-dir> <size> <fps> <mode:intro|idle> <seconds> [transparent|midnight]
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path');
const [R, OUT, SIZE, FPS, MODE, SECS, BG = 'transparent'] = process.argv.slice(2);
const css = fs.readFileSync(path.join(R, 'frontend/src/index.css'), 'utf8');
const block = css.slice(css.indexOf('/* ---- Jagdamba animated logo'));
const img = 'data:image/png;base64,' + fs.readFileSync(path.join(R, 'frontend/public/brand/jagdamba-logo-512.png')).toString('base64');
const L = 9, depth = 0.045, size = +SIZE;
const slices = Array.from({ length: L }, (_, i) => `<img class="jg-slice" src="${img}" style="position:absolute;inset:0;width:100%;height:100%;transform:translateZ(calc(var(--jg-size) * ${-depth * ((i + 1) / L)}))">`).join('');
const html = `<html><head><style>${block} *{box-sizing:border-box} body{margin:0;background:${BG === 'transparent' ? 'transparent' : '#17152B'}}
  .abs{position:absolute;inset:0}</style></head><body>
  <div class="jg-wrap ${MODE === 'intro' ? 'jg-intro' : ''}" style="position:relative;width:${size}px;height:${size}px;--jg-depth:${depth};margin:${size * 0.1}px">
    <span class="jg-glow" style="position:absolute;inset:-12%;border-radius:50%"></span>
    <div class="jg-stage abs"><div class="jg-spin abs ${MODE === 'intro' ? 'jg-spin-delayed' : ''}">${slices}
      <div class="jg-face abs"><img src="${img}" style="width:100%;height:100%"><span class="jg-sweep abs" style="-webkit-mask-image:url(${img});mask-image:url(${img})"></span></div>
      <img class="jg-face jg-back abs" src="${img}" style="width:100%;height:100%">
    </div></div></div></body></html>`;
(async () => {
  const b = await chromium.launch(); const vp = Math.round(size * 1.2);
  const p = await b.newPage({ viewport: { width: vp, height: vp } });
  await p.setContent(html); await p.waitForTimeout(300);
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
  const n = Math.round(+FPS * +SECS), start = MODE === 'idle' ? 0 : 0;
  for (let i = 0; i < n; i++) {
    const t = (start + i / +FPS) * 1000;
    await p.evaluate((t) => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = t; }), t);
    await p.screenshot({ path: path.join(OUT, `${String(i).padStart(4, '0')}.png`), omitBackground: BG === 'transparent' });
  }
  await b.close(); console.log('frames', n, OUT);
})();
