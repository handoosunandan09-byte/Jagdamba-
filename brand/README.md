# Jagdamba brand kit

> The large media files (`png/`, `web/`, `video/`) are kept out of the code repository to keep it light.
> They are in **jagdamba-brand-kit.zip** (shared separately) and can be regenerated with `tools/`.

**Shakti · Suraksha · Swabhimaan.** The logo: a serene woman with a bindi and gold earrings on a
royal-purple shield with a gold rim, held by magenta lotus petals, with a flowing gold ribbon.
(Original artwork: `source/jagdamba-logo-original-animation.gif`, made by the founder.)

Palette: Royal Purple `#51258C`, Deep Midnight `#17152B`, Magenta `#D72D83`, Metallic Gold `#D9A441`, Coral `#F05A75`.
Wordmark: "JAGDAMBA" in Cinzel Bold (SIL Open Font License), outlined, so no font file is needed.

| | Deliverable | File(s) |
|---|---|---|
| Master | Cleaned, enlarged artwork (all files are made from this) | `source/jagdamba-logo-master-1024.png` |
| A | Animated logo, live in the app | `frontend/src/components/brand/BrandEmblem.jsx` + styles in `frontend/src/index.css` (`jg-*`) |
| B | Transparent-background logo | `png/jagdamba-logo-transparent-1024.png`; in the app: `frontend/public/brand/jagdamba-logo-512/256/128.png` |
| C | Static mobile app icon | `png/jagdamba-app-icon-1024.png` (Android icons are generated from `frontend/assets/`) |
| D | Horizontal logo with JAGDAMBA | `png/jagdamba-horizontal.png` (transparent) |
| E | Animated splash | In the app: `frontend/src/components/LaunchScreen.jsx`. Android launch image: `png/jagdamba-splash-2732.png` |
| F | Lightweight web animation | `web/jagdamba-logo-intro.webp` (3 s, plays once), `web/jagdamba-logo-rotate.webp` (seamless loop), `video/jagdamba-logo-rotate-transparent.webm`, `video/jagdamba-logo-animation.mp4` (intro plus one turn, for social media) |
| G | Simplified vector SVG | `svg/jagdamba-logo-traced.svg` (in the brand-kit zip) (traced from the artwork: flatter colours, scales to any size, good for print) |

## The animation
The logo is a picture, so the 3D turn is built with CSS 3D: the artwork plus nine darker copies
stacked behind it gives the medallion a real gold edge when seen from the side. It needs no 3D
library and no WebGL, so it runs smoothly on low-end Android phones.

- Intro (3 s): out of darkness, golden and magenta glow, the logo resolves, a light sweep, then the turn eases in.
- Idle: one smooth, seamless turn every 10 s.
- "Reduce motion" turned on: a still logo.

The logo is decorative only. SOS and Call 112 are on screen for the whole intro.

**Lottie:** not used. Lottie is for vector animation, and this logo is a painted picture.

## Making the files again (after changing the artwork)
1. Replace `source/jagdamba-logo-master-1024.png`. It should be 1024×1024 with a transparent background.
2. Put `tools/` next to the repo as `brandtool/`. Install `esbuild playwright`, then build the
   wordmark bundle: `esbuild entry2.mjs --bundle --format=iife --outfile=wm.bundle.js`.
3. Run `node render-logo.js ../repo` to make the icons, splash, logos and favicon.
4. Run `node render-anim.js ../repo <out> 360 20 idle 10` to make animation frames, then
   encode them with ffmpeg.
5. In `frontend/`, run `npm run android:assets`.
