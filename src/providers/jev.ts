import { randomUUID } from 'node:crypto';
import { fitPng } from '../png';
import type { DecisionProvider, DecideInput } from '../types';
import { DecisionApiError, postJson } from './http';

export interface JevProviderOptions {
  /** Defaults to `process.env.TYPESAFE_API_KEY`. */
  apiKey?: string;
  /**
   * Any System One–compatible host. `/v1/systemone` is appended.
   * Defaults to TypeSafe (`https://api.typesafe.ai`). For OpenRouter use
   * `https://openrouter.ai/api` together with a model such as `typesafe/jev-1.14`.
   */
  baseUrl?: string;
  /** Defaults to `jev-latest`. */
  model?: string;
  /** Extra criteria describing what `true` and `false` mean. Optional. */
  criteria?: { true: string; false: string };
  /**
   * How screenshots are sent. `'assets'` is TypeSafe's format (a top-level `assets`
   * map plus the `TypeSafe-Danger-Zone-Images: true` header); `'image_url'` puts an
   * OpenAI-style `image_url` part in `state`, as OpenRouter expects.
   * Defaults to `'image_url'` for openrouter.ai and `'assets'` everywhere else.
   */
  imageFormat?: 'assets' | 'image_url';
  headers?: Record<string, string>;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

const QUESTION_ID = 'decision';
const SCREENSHOT_CAPTION = 'Screenshot of the element under test:';

/** Jev accepts PNG or JPEG images whose sides are all within this range (in pixels). */
export const JEV_IMAGE_MIN_SIDE = 280;
export const JEV_IMAGE_MAX_SIDE = 1568;

type JevImageFormat = NonNullable<JevProviderOptions['imageFormat']>;

interface JevPayload {
  state: unknown;
  assets?: Record<string, { type: 'image'; format: 'png' | 'jpeg'; data_base64: string }>;
  headers?: Record<string, string>;
}

export function defaultImageFormat(baseUrl: string): JevImageFormat {
  try {
    const host = new URL(baseUrl).hostname;
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai') ? 'image_url' : 'assets';
  } catch {
    return 'assets';
  }
}

/** Reads a base64 data URL, fitting PNGs into Jev's size limits. */
function prepareImage(dataUrl: string, mimeType: string): { format: 'png' | 'jpeg'; base64: string } {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  if (mimeType === 'image/jpeg') return { format: 'jpeg', base64 };
  if (mimeType !== 'image/png') {
    throw new DecisionApiError(`[jev] Jev accepts PNG and JPEG images, not ${mimeType}.`);
  }
  try {
    const fitted = fitPng(Buffer.from(base64, 'base64'), JEV_IMAGE_MIN_SIDE, JEV_IMAGE_MAX_SIDE);
    return { format: 'png', base64: Buffer.from(fitted).toString('base64') };
  } catch (err) {
    throw new DecisionApiError(`[jev] Could not prepare the screenshot: ${(err as Error).message}`);
  }
}

export function toJevPayload(input: DecideInput, imageFormat: JevImageFormat): JevPayload {
  switch (input.kind) {
    case 'text':
      return { state: input.text };
    case 'json':
      return { state: input.json };
    case 'image': {
      const { format, base64 } = prepareImage(input.dataUrl, input.mimeType);
      if (imageFormat === 'image_url') {
        return {
          state: [
            SCREENSHOT_CAPTION,
            { type: 'image_url', image_url: { url: `data:image/${format};base64,${base64}` } },
          ],
        };
      }
      // TypeSafe: the state refers to the image by its asset key.
      const ref = randomUUID();
      return {
        state: `${SCREENSHOT_CAPTION} ${ref}`,
        assets: { [ref]: { type: 'image', format, data_base64: base64 } },
        headers: { 'TypeSafe-Danger-Zone-Images': 'true' },
      };
    }
  }
}

/** TypeSafe Jev via the System One API (`POST /v1/systemone`), using a `noul` question. */
export function jevProvider(options: JevProviderOptions = {}): DecisionProvider {
  const baseUrl = (options.baseUrl ?? 'https://api.typesafe.ai').replace(/\/+$/, '');
  const defaultModel = options.model ?? 'jev-latest';
  const imageFormat = options.imageFormat ?? defaultImageFormat(baseUrl);

  return {
    name: 'jev',
    async decide(request, { signal }) {
      const apiKey = options.apiKey ?? process.env.TYPESAFE_API_KEY;
      if (!apiKey) {
        throw new DecisionApiError(
          '[jev] No API key. Set TYPESAFE_API_KEY or pass `jev: { apiKey }` to defineDecide().',
        );
      }

      const question: Record<string, unknown> = {
        type: 'noul',
        instructions: request.instruction,
      };
      if (options.criteria) question.criteria = options.criteria;

      const payload = toJevPayload(request.input, imageFormat);
      const body: Record<string, unknown> = {
        model: request.model ?? defaultModel,
        state: payload.state,
        questions: { [QUESTION_ID]: question },
      };
      if (payload.assets) body.assets = payload.assets;

      const res = await postJson<any>({
        url: `${baseUrl}/v1/systemone`,
        apiKey,
        body,
        headers: { ...payload.headers, ...options.headers },
        signal,
        maxRetries: options.maxRetries,
        fetchImpl: options.fetchImpl,
        providerName: 'jev',
      });

      const answer = res?.answers?.[QUESTION_ID];
      if (!answer || typeof answer.noul !== 'number') {
        throw new DecisionApiError(
          `[jev] Unexpected response: ${JSON.stringify(res).slice(0, 500)}`,
          undefined,
          res,
        );
      }
      return { probability: answer.noul, model: res.model, raw: res };
    },
  };
}
