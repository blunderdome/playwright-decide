/**
 * Just enough PNG handling to fit screenshots into a decision API's size limits,
 * without a native image dependency. Supports 8-bit, non-interlaced PNGs, which is
 * what Playwright (Chromium, Firefox, WebKit) produces.
 */
import { deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** RGBA pixels, 4 bytes per pixel, row-major. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export function isPng(buf: Uint8Array): boolean {
  return buf.length >= 8 && SIGNATURE.equals(Buffer.from(buf.subarray(0, 8)));
}

/** Width and height from the IHDR chunk, without decoding the image. */
export function pngSize(buf: Uint8Array): { width: number; height: number } {
  if (!isPng(buf) || buf.length < 24) throw new Error('Not a PNG image.');
  const b = Buffer.from(buf);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(buf: Uint8Array): RgbaImage {
  if (!isPng(buf)) throw new Error('Not a PNG image.');
  const b = Buffer.from(buf);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | undefined;
  let transparency: Buffer | undefined;
  const idat: Buffer[] = [];

  for (let pos = 8; pos + 8 <= b.length; ) {
    const length = b.readUInt32BE(pos);
    const type = b.toString('ascii', pos + 4, pos + 8);
    const chunk = b.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === 'PLTE') palette = chunk;
    else if (type === 'tRNS') transparency = chunk;
    else if (type === 'IDAT') idat.push(chunk);
    else if (type === 'IEND') break;
    pos += 12 + length;
  }

  const channels = CHANNELS[colorType];
  if (bitDepth !== 8 || channels === undefined || interlace !== 0) {
    throw new Error(
      `Unsupported PNG (bit depth ${bitDepth}, color type ${colorType}, interlace ${interlace}); ` +
        'only 8-bit, non-interlaced PNGs can be resized.',
    );
  }
  if (colorType === 3 && !palette) throw new Error('PNG palette (PLTE) is missing.');

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : undefined;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? out[x - channels] : 0;
      const up = prev ? prev[x] : 0;
      const upLeft = prev && x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += left;
      else if (filter === 2) v += up;
      else if (filter === 3) v += (left + up) >> 1;
      else if (filter === 4) v += paeth(left, up, upLeft);
      else if (filter !== 0) throw new Error(`Invalid PNG filter type ${filter}.`);
      out[x] = v & 0xff;
    }
  }

  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    const d = i * 4;
    if (colorType === 6) data.set(pixels.subarray(s, s + 4), d);
    else if (colorType === 2) {
      data.set(pixels.subarray(s, s + 3), d);
      data[d + 3] = 255;
    } else if (colorType === 0 || colorType === 4) {
      data[d] = data[d + 1] = data[d + 2] = pixels[s];
      data[d + 3] = colorType === 4 ? pixels[s + 1] : 255;
    } else {
      const idx = pixels[s];
      data.set(palette!.subarray(idx * 3, idx * 3 + 3), d);
      data[d + 3] = transparency && idx < transparency.length ? transparency[idx] : 255;
    }
  }
  return { width, height, data };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

export function encodePng(img: RgbaImage): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = img.width * 4;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    raw.set(img.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Box-filter downscale (averages every source pixel that lands in each output pixel). */
function downscale(img: RgbaImage, width: number, height: number): RgbaImage {
  const sums = new Float64Array(width * height * 4);
  const counts = new Uint32Array(width * height);
  for (let y = 0; y < img.height; y++) {
    const dy = Math.min(height - 1, Math.floor((y * height) / img.height));
    for (let x = 0; x < img.width; x++) {
      const dx = Math.min(width - 1, Math.floor((x * width) / img.width));
      const d = dy * width + dx;
      const s = (y * img.width + x) * 4;
      for (let c = 0; c < 4; c++) sums[d * 4 + c] += img.data[s + c];
      counts[d]++;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 4; c++) data[i * 4 + c] = Math.round(sums[i * 4 + c] / counts[i]);
  }
  return { width, height, data };
}

/** Centers the image on a white canvas of at least `width` × `height`. */
function pad(img: RgbaImage, width: number, height: number): RgbaImage {
  const data = new Uint8Array(width * height * 4).fill(255);
  const ox = Math.floor((width - img.width) / 2);
  const oy = Math.floor((height - img.height) / 2);
  for (let y = 0; y < img.height; y++) {
    data.set(
      img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4),
      ((oy + y) * width + ox) * 4,
    );
  }
  return { width, height, data };
}

/**
 * Returns a PNG whose sides are all within [min, max]: larger images are scaled
 * down (keeping their aspect ratio), then smaller sides are padded with white.
 * A PNG that already fits is returned unchanged.
 */
export function fitPng(buf: Uint8Array, min: number, max: number): Uint8Array {
  const { width, height } = pngSize(buf);
  if (width >= min && height >= min && width <= max && height <= max) return buf;

  let img = decodePng(buf);
  const scale = Math.min(1, max / Math.max(width, height));
  if (scale < 1) {
    img = downscale(
      img,
      Math.max(1, Math.round(width * scale)),
      Math.max(1, Math.round(height * scale)),
    );
  }
  if (img.width < min || img.height < min) {
    img = pad(img, Math.max(min, img.width), Math.max(min, img.height));
  }
  return encodePng(img);
}
