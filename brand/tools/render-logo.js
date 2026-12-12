// Builds every Jagdamba logo file from the master artwork (brand/source/jagdamba-logo-master-1024.png).
// Usage: node render-logo.js <repo-dir>      (needs: playwright, and wm.bundle.js built from entry2.mjs)
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path');
const R = process.argv[2], FE = path.join(R, 'frontend'), PUB = path.join(FE, 'public/brand'), RES = path.join(FE, 'android/app/src/main/res');
const MASTER = 'data:image/png;base64,' + fs.readFileSync(path.join(R, 'brand/source/jagdamba-logo-master-1024.png')).toString('base64');
const out = (u, f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(u.split(',')[1], 'base64')); console.log('wrote', path.relative(R, f)); };
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  p.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await p.setContent(`<body><script>${fs.readFileSync(path.join(__dirname, 'wm.bundle.js'), 'utf8')}</script><script>
    const load = (u) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = u; });
    const midnight = (x, w, h, solid) => {
      if (solid) { x.fillStyle = '#17152B'; x.fillRect(0, 0, w, h); return; }
      const g = x.createRadialGradient(w / 2, h * 0.42, 0, w / 2, h * 0.42, Math.max(w, h) * 0.75);
      g.addColorStop(0, '#34205F'); g.addColorStop(0.6, '#1C1738'); g.addColorStop(1, '#110E22'); x.fillStyle = g; x.fillRect(0, 0, w, h);
    };
    const gold = (x, y0, y1) => { const g = x.createLinearGradient(0, y0, 0, y1); g.addColorStop(0, '#F6D88A'); g.addColorStop(0.5, '#E0A84A'); g.addColorStop(1, '#B9762A'); return g; };
    const word = (x, cx, base, width) => { const W = window.WORDMARK, k = width / W.width; x.save(); x.translate(cx - width / 2, base); x.scale(k, k); x.fillStyle = gold(x, W.top, W.bottom); x.fill(new Path2D(W.d)); x.restore(); };
    window.make = async (kind, size) => {
      const logo = await load('${MASTER}');
      const c = document.createElement('canvas'), x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
      if (kind === 'logo') { c.width = c.height = size; x.drawImage(logo, 0, 0, size, size); }
      else if (kind === 'icon') { c.width = c.height = 1024; midnight(x, 1024, 1024); x.drawImage(logo, 62, 50, 900, 900); }
      else if (kind === 'icon-fg') { c.width = c.height = 1024; x.drawImage(logo, 162, 156, 700, 700); }
      else if (kind === 'icon-bg') { c.width = c.height = 1024; midnight(x, 1024, 1024); }
      else if (kind === 'splash') {
        c.width = c.height = 2732; midnight(x, 2732, 2732, true); const s = 1100; x.drawImage(logo, (2732 - s) / 2, 1366 - s * 0.66, s, s);
        word(x, 1366, 1366 + 560, 900); x.fillStyle = '#C3B2EA'; x.font = '600 52px sans-serif'; x.textAlign = 'center';
        x.fillText('SHAKTI  ·  SURAKSHA  ·  SWABHIMAAN', 1366, 1366 + 680);
      } else if (kind === 'horizontal') {
        c.width = 1800; c.height = 480; x.drawImage(logo, 10, 10, 460, 460); word(x, 520 + 610, 300, 1200);
        x.fillStyle = '#A48BD8'; x.font = '600 44px sans-serif'; x.textAlign = 'center'; x.fillText('SHAKTI · SURAKSHA · SWABHIMAAN', 520 + 610, 392);
      } else if (kind === 'mono') { // white silhouette for Android notifications
        c.width = c.height = size; x.drawImage(logo, 0, 0, size, size); x.globalCompositeOperation = 'source-in'; x.fillStyle = '#fff'; x.fillRect(0, 0, size, size);
      }
      return c.toDataURL('image/png');
    };
  </script></body>`);
  const mk = (k, s) => p.evaluate(([k, s]) => window.make(k, s), [k, s]);
  for (const s of [512, 256, 128]) out(await mk('logo', s), path.join(PUB, `jagdamba-logo-${s}.png`));
  out(await mk('logo', 1024), path.join(R, 'brand/png/jagdamba-logo-transparent-1024.png'));
  out(await mk('horizontal'), path.join(R, 'brand/png/jagdamba-horizontal.png'));
  out(await mk('icon'), path.join(R, 'brand/png/jagdamba-app-icon-1024.png'));
  out(await mk('icon'), path.join(FE, 'assets/icon-only.png'));
  out(await mk('icon-fg'), path.join(FE, 'assets/icon-foreground.png'));
  out(await mk('icon-bg'), path.join(FE, 'assets/icon-background.png'));
  const sp = await mk('splash');
  out(sp, path.join(FE, 'assets/splash.png')); out(sp, path.join(FE, 'assets/splash-dark.png')); out(sp, path.join(R, 'brand/png/jagdamba-splash-2732.png'));
  for (const [d, px] of [['mdpi', 24], ['hdpi', 36], ['xhdpi', 48], ['xxhdpi', 72], ['xxxhdpi', 96]]) out(await mk('mono', px), path.join(RES, `drawable-${d}/ic_stat_jagdamba.png`));
  out(await mk('logo', 64), path.join(FE, 'public/favicon.png'));
  out(await mk('icon'), path.join(FE, 'public/logo512.png'));
  await b.close();
})();
