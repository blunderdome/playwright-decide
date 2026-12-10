/**
 * Turns whatever was passed to `expect(...)` / `decide(...)` into the input
 * sent to a provider. Playwright objects are recognized by shape, so this
 * module doesn't need to import Playwright at runtime.
 */
import type { APIResponse, Locator, Page, Response } from '@playwright/test';
import type { DecideInput } from './types';

export type InputMode = 'text' | 'html' | 'screenshot';
/** Builds the input yourself. Return a string (text), a Buffer (image), or any other value (JSON). */
export type InputExtractor<S = any> = (subject: S) => unknown | Promise<unknown>;

export interface SubjectOptions {
  /** What to send for a locator or page. Defaults to `'text'`. */
  input?: InputMode | InputExtractor;
  /** How long to wait for a locator to match an element. */
  timeout?: number;
}

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null;

export const isLocator = (v: unknown): v is Locator =>
  isObject(v) &&
  typeof v.evaluateAll === 'function' &&
  typeof v.waitFor === 'function' &&
  typeof v.screenshot === 'function';

export const isPage = (v: unknown): v is Page =>
  isObject(v) &&
  typeof v.goto === 'function' &&
  typeof v.mainFrame === 'function' &&
  typeof v.screenshot === 'function';

/** Page `Response` or `APIResponse` from `request.get()` etc. */
export const isResponse = (v: unknown): v is Response | APIResponse =>
  isObject(v) &&
  typeof v.status === 'function' &&
  typeof v.headers === 'function' &&
  typeof v.text === 'function' &&
  typeof v.body === 'function';

const isBinary = (v: unknown): v is Uint8Array => v instanceof Uint8Array; // includes Buffer

export function imageMimeType(buf: Uint8Array): string | undefined {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 12 &&
    Buffer.from(buf.subarray(0, 4)).toString('ascii') === 'RIFF' &&
    Buffer.from(buf.subarray(8, 12)).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return undefined;
}

export function imageInput(buf: Uint8Array): DecideInput {
  const mimeType = imageMimeType(buf);
  if (!mimeType) {
    throw new Error('playwright-decide: binary input must be a PNG, JPEG or WebP image.');
  }
  return {
    kind: 'image',
    mimeType,
    dataUrl: `data:${mimeType};base64,${Buffer.from(buf).toString('base64')}`,
  };
}

export function normalizeWhitespace(s: string): string {
  return s
    .replace(/ /g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Plain values: strings and primitives as text, images as images, the rest as JSON. */
export function valueToInput(value: unknown): DecideInput {
  if (typeof value === 'string') return { kind: 'text', text: value };
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return { kind: 'text', text: String(value) };
  }
  if (isBinary(value)) return imageInput(value);
  if (isObject(value)) return { kind: 'json', json: value };
  throw new Error(
    `playwright-decide: can't evaluate a subject of type ${value === null ? 'null' : typeof value}.`,
  );
}

/**
 * Visible text of each element, evaluated in the page. Form controls contribute
 * their value. Must stay self-contained: Playwright serializes it into the page.
 */
function textOfElements(els: Element[]): string[] {
  return els.map((el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea') return (el as HTMLInputElement).value ?? '';
    if (tag === 'select') {
      return Array.from((el as HTMLSelectElement).selectedOptions, (o) => o.text).join(', ');
    }
    const html = el as HTMLElement;
    return typeof html.innerText === 'string' ? html.innerText : (el.textContent ?? '');
  });
}

function htmlOfElements(els: Element[]): string[] {
  return els.map((el) => el.outerHTML);
}

async function locatorToInput(
  locator: Locator,
  mode: InputMode,
  timeout: number | undefined,
): Promise<DecideInput> {
  // Wait for the element(s) to exist, like any other Playwright assertion would.
  // The decision itself is not retried: it costs money and isn't deterministic.
  await locator.first().waitFor({ state: 'attached', timeout });
  if (mode === 'screenshot') return imageInput(await locator.screenshot({ timeout }));
  if (mode === 'html') return { kind: 'text', text: (await locator.evaluateAll(htmlOfElements)).join('\n') };
  const texts = await locator.evaluateAll(textOfElements);
  return { kind: 'text', text: texts.map(normalizeWhitespace).join('\n\n') };
}

async function pageToInput(page: Page, mode: InputMode, timeout?: number): Promise<DecideInput> {
  if (mode === 'screenshot') return imageInput(await page.screenshot({ timeout }));
  if (mode === 'html') return { kind: 'text', text: await page.content() };
  return locatorToInput(page.locator('body'), 'text', timeout);
}

async function responseToInput(res: Response | APIResponse): Promise<DecideInput> {
  const type = res.headers()['content-type'] ?? '';
  if (/\bjson\b/i.test(type)) {
    const text = await res.text();
    try {
      return valueToInput(JSON.parse(text));
    } catch {
      return { kind: 'text', text };
    }
  }
  if (/^image\//i.test(type)) return imageInput(await res.body());
  return { kind: 'text', text: await res.text() };
}

export async function subjectToInput(subject: unknown, options: SubjectOptions = {}): Promise<DecideInput> {
  const { input: mode = 'text', timeout } = options;

  if (typeof mode === 'function') {
    if (isLocator(subject)) await subject.first().waitFor({ state: 'attached', timeout });
    const out = await mode(subject);
    if (out === undefined) throw new Error('playwright-decide: the `input` function returned undefined.');
    return valueToInput(out);
  }

  if (isLocator(subject)) return locatorToInput(subject, mode, timeout);
  if (isPage(subject)) return pageToInput(subject, mode, timeout);

  if (mode !== 'text') {
    throw new Error(`playwright-decide: \`input: '${mode}'\` needs a Locator or Page.`);
  }
  if (isResponse(subject)) return responseToInput(subject);
  return valueToInput(subject);
}
