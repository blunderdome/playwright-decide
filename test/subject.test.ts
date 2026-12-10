/**
 * Subject → input conversion for plain values and Playwright-shaped stand-ins.
 * Real Locators and Pages are covered by the Playwright suite in /example.
 */
import { describe, expect, it, vi } from 'vitest';
import { encodePng } from '../src/png';
import { imageMimeType, normalizeWhitespace, subjectToInput } from '../src/subject';

const png = encodePng({ width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) });

function fakeResponse(contentType: string, body: string | Buffer) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return {
    status: () => 200,
    headers: () => ({ 'content-type': contentType }),
    text: async () => buf.toString(),
    body: async () => buf,
  };
}

function fakeLocator(texts: string[]) {
  return {
    first: () => ({ waitFor: vi.fn(async () => {}) }),
    waitFor: async () => {},
    evaluateAll: async () => texts,
    screenshot: async () => png,
  };
}

describe('subjectToInput', () => {
  it('sends strings and primitives as text, objects as JSON', async () => {
    expect(await subjectToInput('hola')).toEqual({ kind: 'text', text: 'hola' });
    expect(await subjectToInput(42)).toEqual({ kind: 'text', text: '42' });
    expect(await subjectToInput({ a: [1] })).toEqual({ kind: 'json', json: { a: [1] } });
  });

  it('sends image buffers as data URLs and rejects other binaries', async () => {
    const input = await subjectToInput(png);
    expect(input).toMatchObject({ kind: 'image', mimeType: 'image/png' });
    expect((input as any).dataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`);
    await expect(subjectToInput(Buffer.from('nope'))).rejects.toThrow(/PNG, JPEG or WebP/);
  });

  it('detects image types by signature', () => {
    expect(imageMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageMimeType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
  });

  it('reads responses by content type', async () => {
    expect(await subjectToInput(fakeResponse('application/json; charset=utf-8', '{"ok":true}'))).toEqual({
      kind: 'json',
      json: { ok: true },
    });
    expect(await subjectToInput(fakeResponse('text/html', '<p>hi</p>'))).toEqual({
      kind: 'text',
      text: '<p>hi</p>',
    });
    expect(await subjectToInput(fakeResponse('image/png', png))).toMatchObject({ kind: 'image' });
  });

  it('joins and tidies the text of locators', async () => {
    expect(await subjectToInput(fakeLocator(['  a  b ', 'c\n\n\n\nd']))).toEqual({
      kind: 'text',
      text: 'a b\n\nc\n\nd',
    });
  });

  it('takes locator screenshots', async () => {
    expect(await subjectToInput(fakeLocator([]), { input: 'screenshot' })).toMatchObject({
      kind: 'image',
      mimeType: 'image/png',
    });
  });

  it('runs custom input functions on any subject', async () => {
    expect(await subjectToInput({ a: 1 }, { input: (s) => (s as any).a })).toEqual({ kind: 'text', text: '1' });
    expect(await subjectToInput('x', { input: async () => ({ b: 2 }) })).toEqual({ kind: 'json', json: { b: 2 } });
    await expect(subjectToInput('x', { input: () => undefined })).rejects.toThrow(/returned undefined/);
  });

  it('refuses page-only modes for plain values, and unusable subjects', async () => {
    await expect(subjectToInput('x', { input: 'screenshot' })).rejects.toThrow(/Locator or Page/);
    await expect(subjectToInput(null)).rejects.toThrow(/type null/);
    await expect(subjectToInput(undefined)).rejects.toThrow(/type undefined/);
  });
});

describe('normalizeWhitespace', () => {
  it('collapses runs of spaces and blank lines', () => {
    expect(normalizeWhitespace(' a \t b \n\n\n\n c ')).toBe('a b\n\nc');
  });
});
