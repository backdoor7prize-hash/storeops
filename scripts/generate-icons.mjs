// Generates crisp, real PNG PWA icons (192x192, 512x512, 512x512 maskable, 180x180 apple-touch)
// using pure Node built-in zlib — zero external dependencies.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_DIR = path.resolve('public');
fs.mkdirSync(OUT_DIR, { recursive: true });

// CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function roundedRectSDF(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inn = Math.min(Math.max(qx, qy), 0);
  return out + inn - r;
}

function renderIcon(size, maskable) {
  const rgba = Buffer.alloc(size * size * 4);
  const bgR = 15, bgG = 23, bgB = 42;     // #0F172A deep slate
  const cardR = 23, cardG = 37, cardB = 64;
  const tealR = 13, tealG = 148, tealB = 136; // #0D9488 operational teal
  const mintR = 45, mintG = 212, mintB = 191; // #2DD4BF highlight
  const whiteR = 248, whiteG = 250, whiteB = 252;

  const scale = maskable ? 0.68 : 0.90;
  const cx = size / 2;
  const cy = size / 2;
  const half = (size * scale) / 2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = bgR, g = bgG, b = bgB;

      // Subtle diagonal ambient tint across full bleed
      const t = (x + y) / (size * 2);
      r = Math.round(bgR + t * 8);
      g = Math.round(bgG + t * 14);
      b = Math.round(bgB + t * 24);

      if (!maskable) {
        const bgDist = roundedRectSDF(x + 0.5, y + 0.5, cx, cy, size / 2, size / 2, size * 0.22);
        const alpha = clamp(0.5 - bgDist, 0, 1);
        if (alpha === 0) {
          const i = (y * size + x) * 4;
          rgba[i] = 0; rgba[i + 1] = 0; rgba[i + 2] = 0; rgba[i + 3] = 0;
          continue;
        }
        const i = (y * size + x) * 4;
        rgba[i + 3] = Math.round(alpha * 255);
      } else {
        const i = (y * size + x) * 4;
        rgba[i + 3] = 255;
      }

      // Inner crisp frame for non-maskable subtle depth
      const innerCard = roundedRectSDF(x + 0.5, y + 0.5, cx, cy, half * 0.88, half * 0.88, half * 0.26);
      if (innerCard < 0) {
        r = cardR; g = cardG; b = cardB;
      }

      // Stylized geometric storefront + stacked grid bars mark
      const u = (x + 0.5 - cx) / half; // -1..1
      const v = (y + 0.5 - cy) / half; // -1..1

      // Roof / awning bar (teal)
      const awning = roundedRectSDF(u, v, 0, -0.34, 0.52, 0.12, 0.05);
      // 2x2 crisp store/fuel/grid blocks inside
      const b1 = roundedRectSDF(u, v, -0.24, 0.02, 0.18, 0.14, 0.04);
      const b2 = roundedRectSDF(u, v, 0.24, 0.02, 0.18, 0.14, 0.04);
      const b3 = roundedRectSDF(u, v, -0.24, 0.36, 0.18, 0.10, 0.04);
      const b4 = roundedRectSDF(u, v, 0.24, 0.36, 0.18, 0.10, 0.04);

      const aa = (d) => clamp(0.5 - d * half * 0.9, 0, 1);

      const aAwning = aa(awning);
      if (aAwning > 0) {
        const ar = Math.round(tealR + (u + 0.5) * (mintR - tealR) * 0.5);
        const ag = Math.round(tealG + (u + 0.5) * (mintG - tealG) * 0.5);
        const ab = Math.round(tealB + (u + 0.5) * (mintB - tealB) * 0.5);
        r = Math.round(r * (1 - aAwning) + ar * aAwning);
        g = Math.round(g * (1 - aAwning) + ag * aAwning);
        b = Math.round(b * (1 - aAwning) + ab * aAwning);
      }

      const blocks = [b1, b2, b3, b4];
      for (let bi = 0; bi < blocks.length; bi++) {
        const ab = aa(blocks[bi]);
        if (ab > 0) {
          const isAccent = bi === 1;
          const tr = isAccent ? mintR : whiteR;
          const tg = isAccent ? mintG : whiteG;
          const tb = isAccent ? mintB : whiteB;
          r = Math.round(r * (1 - ab) + tr * ab);
          g = Math.round(g * (1 - ab) + tg * ab);
          b = Math.round(b * (1 - ab) + tb * ab);
        }
      }

      const i = (y * size + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
    }
  }
  return encodePNG(size, size, rgba);
}

fs.writeFileSync(path.join(OUT_DIR, 'pwa-192x192.png'), renderIcon(192, false));
fs.writeFileSync(path.join(OUT_DIR, 'pwa-512x512.png'), renderIcon(512, false));
fs.writeFileSync(path.join(OUT_DIR, 'pwa-maskable-512x512.png'), renderIcon(512, true));
fs.writeFileSync(path.join(OUT_DIR, 'apple-touch-icon.png'), renderIcon(180, true));

console.log('Generated StoreOps PNG icons in public/.');
