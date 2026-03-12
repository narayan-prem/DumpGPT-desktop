import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const resourcesDir = resolve(root, 'resources');
const width = 1024;
const height = 1024;
const pixels = Buffer.alloc(width * height * 4, 0);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);

  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }

  return table;
})();

drawIcon();

const pngPath = resolve(resourcesDir, 'icon.png');
mkdirSync(dirname(pngPath), { recursive: true });
writeFileSync(pngPath, encodePng(width, height, pixels));

convertWithSips('icns', pngPath, resolve(resourcesDir, 'icon.icns'));
convertWithSips('ico', pngPath, resolve(resourcesDir, 'icon.ico'));

console.log(`Wrote ${pngPath}`);

function drawIcon() {
  fillRoundedRect(96, 96, 832, 832, 200, (x, y) =>
    gradientColor(x, y, 160, 128, 864, 896, [245, 158, 11, 255], [180, 83, 9, 255]));

  fillRoundedRect(206, 230, 260, 564, 88, [255, 246, 232, 255]);
  fillRoundedRect(558, 230, 260, 564, 88, [253, 235, 208, 255]);

  fillRoundedRect(328, 336, 156, 154, 46, [217, 119, 6, 255]);
  fillTriangle(
    [352, 490],
    [404, 490],
    [352, 544],
    [217, 119, 6, 255],
  );

  fillRoundedRect(536, 428, 156, 154, 46, [154, 52, 18, 255]);

  drawLine(470, 514, 554, 514, 52, [255, 246, 232, 255]);
  drawLine(516, 468, 564, 514, 52, [255, 246, 232, 255]);
  drawLine(516, 560, 564, 514, 52, [255, 246, 232, 255]);
}

function fillRoundedRect(x, y, rectWidth, rectHeight, radius, colorOrFn) {
  const xEnd = x + rectWidth;
  const yEnd = y + rectHeight;

  for (let py = y; py < yEnd; py += 1) {
    for (let px = x; px < xEnd; px += 1) {
      if (!insideRoundedRect(px, py, x, y, rectWidth, rectHeight, radius)) continue;
      const color = typeof colorOrFn === 'function' ? colorOrFn(px, py) : colorOrFn;
      blendPixel(px, py, color);
    }
  }
}

function fillTriangle(a, b, c, color) {
  const minX = Math.floor(Math.min(a[0], b[0], c[0]));
  const maxX = Math.ceil(Math.max(a[0], b[0], c[0]));
  const minY = Math.floor(Math.min(a[1], b[1], c[1]));
  const maxY = Math.ceil(Math.max(a[1], b[1], c[1]));

  for (let py = minY; py <= maxY; py += 1) {
    for (let px = minX; px <= maxX; px += 1) {
      if (pointInTriangle(px + 0.5, py + 0.5, a, b, c)) {
        blendPixel(px, py, color);
      }
    }
  }
}

function drawLine(x1, y1, x2, y2, thickness, color) {
  const half = thickness / 2;
  const minX = Math.floor(Math.min(x1, x2) - half);
  const maxX = Math.ceil(Math.max(x1, x2) + half);
  const minY = Math.floor(Math.min(y1, y2) - half);
  const maxY = Math.ceil(Math.max(y1, y2) + half);

  for (let py = minY; py <= maxY; py += 1) {
    for (let px = minX; px <= maxX; px += 1) {
      if (distanceToSegment(px + 0.5, py + 0.5, x1, y1, x2, y2) <= half) {
        blendPixel(px, py, color);
      }
    }
  }
}

function blendPixel(x, y, [r, g, b, a]) {
  if (x < 0 || y < 0 || x >= width || y >= height || a <= 0) return;

  const index = (y * width + x) * 4;
  const alpha = a / 255;
  const inverse = 1 - alpha;

  pixels[index] = Math.round(r * alpha + pixels[index] * inverse);
  pixels[index + 1] = Math.round(g * alpha + pixels[index + 1] * inverse);
  pixels[index + 2] = Math.round(b * alpha + pixels[index + 2] * inverse);
  pixels[index + 3] = Math.round(255 * (alpha + (pixels[index + 3] / 255) * inverse));
}

function insideRoundedRect(px, py, x, y, rectWidth, rectHeight, radius) {
  const right = x + rectWidth;
  const bottom = y + rectHeight;

  if (px >= x + radius && px < right - radius) return py >= y && py < bottom;
  if (py >= y + radius && py < bottom - radius) return px >= x && px < right;

  const circleX = px < x + radius ? x + radius : right - radius;
  const circleY = py < y + radius ? y + radius : bottom - radius;
  const dx = px + 0.5 - circleX;
  const dy = py + 0.5 - circleY;

  return dx * dx + dy * dy <= radius * radius;
}

function gradientColor(x, y, x1, y1, x2, y2, from, to) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const projection = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy);
  const t = Math.max(0, Math.min(1, projection));

  return [
    Math.round(from[0] + (to[0] - from[0]) * t),
    Math.round(from[1] + (to[1] - from[1]) * t),
    Math.round(from[2] + (to[2] - from[2]) * t),
    Math.round(from[3] + (to[3] - from[3]) * t),
  ];
}

function pointInTriangle(px, py, a, b, c) {
  const area = edge(a, b, c);
  const w1 = edge([px, py], b, c);
  const w2 = edge(a, [px, py], c);
  const w3 = edge(a, b, [px, py]);

  return area >= 0
    ? w1 >= 0 && w2 >= 0 && w3 >= 0
    : w1 <= 0 && w2 <= 0 && w3 <= 0;
}

function edge(a, b, c) {
  return (c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0]);
}

function distanceToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;

  if (dx === 0 && dy === 0) {
    return Math.hypot(px - x1, py - y1);
  }

  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function encodePng(pngWidth, pngHeight, rgba) {
  const rowLength = pngWidth * 4 + 1;
  const raw = Buffer.alloc(rowLength * pngHeight);

  for (let y = 0; y < pngHeight; y += 1) {
    const rowStart = y * rowLength;
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * pngWidth * 4, (y + 1) * pngWidth * 4);
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(pngWidth, 0);
  ihdr.writeUInt32BE(pngHeight, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const chunks = [
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ];

  return Buffer.concat([signature, ...chunks]);
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuffer, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([length, typeBuffer, data, crc]);
}

function crc32(buffer) {
  let crc = 0xffffffff;

  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

function convertWithSips(format, inputPath, outputPath) {
  const result = spawnSync('sips', ['-s', 'format', format, inputPath, '--out', outputPath], {
    stdio: 'inherit',
  });

  if (result.status !== 0) {
    throw new Error(`Failed to create ${outputPath}`);
  }
}
