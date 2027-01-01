// Draws the Claude Code plugin icon from the pixel letters of the REWA logo
// and writes it as a 512 by 512 PNG. Node's zlib writes the PNG; no other
// dependency is needed. Run with `node scripts/make-icon.mjs`.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "templates", "plugins", "claude", ".claude-plugin", "icon.png");
const SIZE = 512;

/** One line per row of pixels, from the logo in src/tui/logo.ts. */
const WORD = [
  "####. ##### #.....# .###.",
  "#...# #.... #.....# #...#",
  "#...# #.... #.....# #...#",
  "####. ####. #..#..# #####",
  "#.#.. #.... #.#.#.# #...#",
  "#..#. #.... ##...## #...#",
  "#...# ##### #.....# #...#",
];

/** Brand colours of src/tui/palette.ts. */
const PINK = [0xff, 0x62, 0xd0];
const PURPLE = [0xa2, 0x7d, 0xff];
const DEEP = [0x6d, 0x4c, 0xd6];
const DARK = [0x18, 0x10, 0x2e];
const WHITE = [0xff, 0xff, 0xff];

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

const cols = WORD[0].length;
const rows = WORD.length;
const cell = 16;
const x0 = Math.floor((SIZE - cols * cell) / 2);
const y0 = Math.floor((SIZE - rows * cell) / 2);

/** RGB of one pixel: a dark violet field with the word in pink to purple. */
function pixel(x, y) {
  const shade = (x + y) / (2 * SIZE);
  let colour = mix(DEEP, DARK, 0.55 + shade * 0.45);
  const col = Math.floor((x - x0) / cell);
  const row = Math.floor((y - y0) / cell);
  if (x >= x0 && y >= y0 && col >= 0 && col < cols && row >= 0 && row < rows && WORD[row][col] === "#") {
    const share = col / (cols - 1);
    colour = mix(PINK, PURPLE, share);
    const inRow = (y - y0) % cell;
    if (inRow < 3) colour = mix(colour, WHITE, 0.35);
    else if (inRow > cell - 4) colour = mix(colour, DEEP, 0.35);
  }
  return colour;
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const body = Buffer.concat([head.subarray(4), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, data, tail]);
}

const raw = Buffer.alloc((SIZE * 3 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  const at = y * (SIZE * 3 + 1);
  raw[at] = 0;
  for (let x = 0; x < SIZE; x++) {
    const [r, g, b] = pixel(x, y);
    raw[at + 1 + x * 3] = r;
    raw[at + 2 + x * 3] = g;
    raw[at + 3 + x * 3] = b;
  }
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // RGB
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, png);
console.log(`${OUT}: ${png.length} bytes`);
