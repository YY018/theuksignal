// Draws the Daily Signal app icon and writes public/icon-192.png, public/icon-512.png and
// scripts/daily-signal.ico (a PNG-based .ico, supported by Windows Vista and later).
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const svg = (size) => Buffer.from(`
  <svg width="${size}" height="${size}" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#151b3d"/><stop offset="1" stop-color="#7354d6"/>
    </linearGradient></defs>
    <rect width="512" height="512" rx="112" fill="url(#g)"/>
    <circle cx="256" cy="300" r="34" fill="#fff"/>
    <path d="M166 230 a128 128 0 0 1 180 0" fill="none" stroke="#fff" stroke-width="30" stroke-linecap="round"/>
    <path d="M116 176 a196 196 0 0 1 280 0" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width="30" stroke-linecap="round"/>
    <text x="256" y="440" text-anchor="middle" fill="#fff" font-size="76" font-family="Arial" font-weight="700">UK</text>
  </svg>`);

for (const size of [192, 512]) {
  await sharp(svg(size)).png().toFile(path.join(root, "public", `icon-${size}.png`));
}

const png = await sharp(svg(256)).png().toBuffer();
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(1, 4); // one image
const entry = Buffer.alloc(16);
entry.writeUInt8(0, 0); // width 256
entry.writeUInt8(0, 1); // height 256
entry.writeUInt16LE(1, 4); // colour planes
entry.writeUInt16LE(32, 6); // bits per pixel
entry.writeUInt32LE(png.length, 8);
entry.writeUInt32LE(6 + 16, 12);
await fs.writeFile(path.join(root, "scripts", "daily-signal.ico"), Buffer.concat([header, entry, png]));
console.log("Icons written.");
