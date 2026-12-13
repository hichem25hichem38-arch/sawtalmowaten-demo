#!/usr/bin/env node
/* يولّد أيقونات التطبيق (PNG) بلا أي تبعيات خارجية:
   مربع مستدير بلون المنصة (/api palette) عليه رسم مبنى بلدي أبيض.
   يُنشئ: icons/icon-192.png، icons/icon-512.png، icons/maskable-512.png، icons/apple-touch-180.png */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..', 'icons');
const BG = [26, 82, 118];      // #1A5276
const FG = [255, 255, 255];
const GOLD = [201, 162, 39];   // #C9A227

/* ───────── ترميز PNG ───────── */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgb) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const src = (y * width + x) * 3;
      const dst = y * (width * 3 + 1) + 1 + x * 3;
      raw[dst] = rgb[src];
      raw[dst + 1] = rgb[src + 1];
      raw[dst + 2] = rgb[src + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 2;  // truecolor RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ───────── الرسم (إحداثيات نسبية) ───────── */
function roundedSquare(x, y, radius) {
  const cx = Math.min(Math.max(x, radius), 1 - radius);
  const cy = Math.min(Math.max(y, radius), 1 - radius);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

// المبنى البلدي: مثلث + عتبة + ثلاثة أعمدة + قاعدة
function building(x, y) {
  if (y >= 0.20 && y <= 0.37) {
    const halfWidth = 0.30 * ((y - 0.20) / 0.17);
    if (Math.abs(x - 0.5) <= halfWidth) return true;
  }
  if (y > 0.37 && y <= 0.44 && x >= 0.18 && x <= 0.82) return true;
  if (y > 0.46 && y <= 0.70) {
    for (const cx of [0.285, 0.5, 0.715]) {
      if (Math.abs(x - cx) <= 0.052) return true;
    }
  }
  if (y > 0.70 && y <= 0.77 && x >= 0.18 && x <= 0.82) return true;
  return false;
}

function goldLine(x, y) {
  return y > 0.795 && y <= 0.83 && x >= 0.30 && x <= 0.70;
}

function render(size, opts) {
  const maskable = !!opts.maskable;
  const scale = maskable ? 0.72 : 0.86;   // هامش أمان أكبر للأيقونة القابلة للقص
  const samples = 4;
  const rgb = Buffer.alloc(size * size * 3);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let bgHits = 0;
      let fgHits = 0;
      let goldHits = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const x = (px + (sx + 0.5) / samples) / size;
          const y = (py + (sy + 0.5) / samples) / size;
          if (maskable || roundedSquare(x, y, 0.23)) bgHits += 1;
          const gx = (x - 0.5) / scale + 0.5;
          const gy = (y - 0.5) / scale + 0.5;
          if (building(gx, gy)) fgHits += 1;
          else if (goldLine(gx, gy)) goldHits += 1;
        }
      }
      const total = samples * samples;
      const bgA = bgHits / total;
      const fgA = fgHits / total;
      const goldA = goldHits / total;
      const mixed = [0, 1, 2].map((i) => {
        let value = BG[i];
        value = value * (1 - goldA) + GOLD[i] * goldA;
        value = value * (1 - fgA) + FG[i] * fgA;
        return Math.round(value);
      });
      const base = [255, 255, 255].map((white, i) => Math.round(white * (1 - bgA) + mixed[i] * bgA));
      const at = (py * size + px) * 3;
      rgb[at] = base[0];
      rgb[at + 1] = base[1];
      rgb[at + 2] = base[2];
    }
  }
  return encodePng(size, size, rgb);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const files = [
  ['icon-192.png', 192, {}],
  ['icon-512.png', 512, {}],
  ['maskable-512.png', 512, { maskable: true }],
  ['apple-touch-180.png', 180, { maskable: true }]
];
files.forEach(([name, size, opts]) => {
  const png = render(size, opts);
  fs.writeFileSync(path.join(OUT_DIR, name), png);
  console.log('  ' + name + '  ' + size + '×' + size + '  ' + (png.length / 1024).toFixed(1) + ' KB');
});
