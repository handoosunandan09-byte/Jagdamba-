const opentype = require('opentype.js'); const fs = require('fs');
const font = opentype.loadSync('node_modules/@fontsource/cinzel/files/cinzel-latin-700-normal.woff');
// Outline "JAGDAMBA" with generous tracking so no font file is needed anywhere
const text = 'JAGDAMBA', size = 100, track = 14;
let x = 0; const parts = [];
for (const ch of text) {
  const g = font.charToGlyph(ch);
  parts.push(g.getPath(x, 0, size).toPathData(2));
  x += g.advanceWidth * size / font.unitsPerEm + track;
}
x -= track;
const bb = font.getPath(text, 0, 0, size).getBoundingBox();
const d = parts.join(' ');
const out = `// "JAGDAMBA" wordmark outlined from Cinzel Bold (SIL Open Font License), so it renders
// identically everywhere without loading a font. Baseline at y = 0, cap height ~${Math.round(-bb.y1)}.
export const WORDMARK = { d: ${JSON.stringify(d)}, width: ${x.toFixed(1)}, top: ${bb.y1.toFixed(1)}, bottom: ${bb.y2.toFixed(1)} };
`;
fs.writeFileSync('../repo/frontend/src/components/brand/wordmarkPath.js', out);
console.log('width', x.toFixed(1), 'bbox', bb.y1, bb.y2, 'bytes', d.length);
