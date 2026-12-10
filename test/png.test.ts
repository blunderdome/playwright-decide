import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodePng, encodePng, fitPng, isPng, pngSize, type RgbaImage } from '../src/png';

/** Builds a PNG by hand so the decoder sees filters and color types our encoder never writes. */
function handmadePng(opts: {
  width: number;
  height: number;
  colorType: number;
  channels: number;
  pixels: number[]; // unfiltered samples, row-major
  filterFor?: (y: number) => number;
  extraChunks?: Array<[string, Buffer]>;
}): Buffer {
  const { width, height, colorType, channels, pixels } = opts;
  const stride = width * channels;
  const raw: number[] = [];
  for (let y = 0; y < height; y++) {
    const filter = opts.filterFor?.(y) ?? 0;
    raw.push(filter);
    for (let x = 0; x < stride; x++) {
      const cur = pixels[y * stride + x];
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      raw.push((cur - pred) & 0xff);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const chunks: Array<[string, Buffer]> = [
    ['IHDR', ihdr],
    ...(opts.extraChunks ?? []),
    ['IDAT', deflateSync(Buffer.from(raw))],
    ['IEND', Buffer.alloc(0)],
  ];
  const parts: Buffer[] = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  for (const [type, data] of chunks) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    parts.push(head, data, Buffer.alloc(4)); // the decoder doesn't check CRCs
  }
  return Buffer.concat(parts);
}

function pixel(img: RgbaImage, x: number, y: number): number[] {
  const i = (y * img.width + x) * 4;
  return Array.from(img.data.subarray(i, i + 4));
}

describe('png', () => {
  it('round-trips RGBA through encodePng and decodePng', () => {
    const data = Uint8Array.from({ length: 3 * 2 * 4 }, (_, i) => (i * 37) % 256);
    const png = encodePng({ width: 3, height: 2, data });
    expect(isPng(png)).toBe(true);
    expect(pngSize(png)).toEqual({ width: 3, height: 2 });
    expect(decodePng(png)).toEqual({ width: 3, height: 2, data });
  });

  it('decodes every filter type', () => {
    const width = 4;
    const height = 5;
    const pixels = Array.from({ length: width * height * 3 }, (_, i) => (i * 53 + 7) % 256);
    const png = handmadePng({ width, height, colorType: 2, channels: 3, pixels, filterFor: (y) => y });
    const img = decodePng(png);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const s = (y * width + x) * 3;
        expect(pixel(img, x, y)).toEqual([...pixels.slice(s, s + 3), 255]);
      }
    }
  });

  it('decodes grayscale, gray+alpha and palette PNGs', () => {
    const gray = decodePng(handmadePng({ width: 1, height: 1, colorType: 0, channels: 1, pixels: [9] }));
    expect(pixel(gray, 0, 0)).toEqual([9, 9, 9, 255]);

    const grayAlpha = decodePng(
      handmadePng({ width: 1, height: 1, colorType: 4, channels: 2, pixels: [9, 50] }),
    );
    expect(pixel(grayAlpha, 0, 0)).toEqual([9, 9, 9, 50]);

    const palette = decodePng(
      handmadePng({
        width: 2,
        height: 1,
        colorType: 3,
        channels: 1,
        pixels: [1, 0],
        extraChunks: [
          ['PLTE', Buffer.from([10, 20, 30, 40, 50, 60])],
          ['tRNS', Buffer.from([0])],
        ],
      }),
    );
    expect(pixel(palette, 0, 0)).toEqual([40, 50, 60, 255]);
    expect(pixel(palette, 1, 0)).toEqual([10, 20, 30, 0]);
  });

  it('rejects data that is not a PNG', () => {
    expect(() => pngSize(Buffer.from('nope'))).toThrow(/Not a PNG/);
  });

  describe('fitPng', () => {
    const solid = (width: number, height: number, value = 100) =>
      encodePng({ width, height, data: new Uint8Array(width * height * 4).fill(value) });

    it('returns images that already fit unchanged', () => {
      const png = solid(300, 300);
      expect(fitPng(png, 280, 1568)).toBe(png);
    });

    it('pads short images with white, keeping the original centered', () => {
      const img = decodePng(fitPng(solid(400, 100, 0), 280, 1568));
      expect([img.width, img.height]).toEqual([400, 280]);
      expect(pixel(img, 0, 0)).toEqual([255, 255, 255, 255]); // padding
      expect(pixel(img, 200, 140)).toEqual([0, 0, 0, 0]); // original
      expect(pixel(img, 0, 279)).toEqual([255, 255, 255, 255]);
    });

    it('scales large images down, keeping the aspect ratio and averaging pixels', () => {
      // Alternating black and white columns, scaled by exactly 1/2, average to mid-gray.
      const width = 3136;
      const height = 1600;
      const data = new Uint8Array(width * height * 4);
      for (let i = 0; i < width * height; i++) data.fill(i % 2 ? 255 : 0, i * 4, i * 4 + 4);
      const img = decodePng(fitPng(encodePng({ width, height, data }), 280, 1568));
      expect([img.width, img.height]).toEqual([1568, 800]);
      expect(pixel(img, 0, 0)).toEqual([128, 128, 128, 128]);
      expect(pixel(img, 1000, 700)).toEqual([128, 128, 128, 128]);
    });

    it('scales very wide images down and then pads them', () => {
      const img = decodePng(fitPng(solid(4000, 100), 280, 1568));
      expect([img.width, img.height]).toEqual([1568, 280]);
    });
  });
});
