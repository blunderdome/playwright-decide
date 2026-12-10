import type { DecisionProvider, DecideInput } from '../types';
import { DecisionApiError, postJson } from './http';

export interface OpenAIProviderOptions {
  /** Defaults to `process.env.OPENAI_API_KEY`. */
  apiKey?: string;
  /** Defaults to `https://api.openai.com/v1`. `/decisions` is appended. */
  baseUrl?: string;
  /** Defaults to `gpt-6-luna`. */
  model?: string;
  /** Detail level for screenshot input. Defaults to the API default (`auto`). */
  imageDetail?: 'low' | 'high' | 'auto' | 'original';
  /** Sent as `OpenAI-Organization` / `OpenAI-Project` when set. */
  organization?: string;
  project?: string;
  headers?: Record<string, string>;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

const QUESTION_NAME = 'decision';

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function toOpenAIInput(
  input: DecideInput,
  imageDetail?: OpenAIProviderOptions['imageDetail'],
): unknown {
  switch (input.kind) {
    case 'text':
      return input.text;
    case 'json': {
      const { json } = input;
      // input_json accepts an object or an array of objects; anything else goes in as text.
      const fitsInputJson =
        isPlainObject(json) || (Array.isArray(json) && json.length > 0 && json.every(isPlainObject));
      const part = fitsInputJson
        ? { type: 'input_json', data: json }
        : { type: 'input_text', text: JSON.stringify(json) };
      return [{ type: 'message', role: 'user', content: [part] }];
    }
    case 'image': {
      const part: Record<string, unknown> = { type: 'input_image', image_url: input.dataUrl };
      if (imageDetail) part.detail = imageDetail;
      return [{ type: 'message', role: 'user', content: [part] }];
    }
  }
}

/** OpenAI Decisions API (`POST /v1/decisions`), using a `predicate` question. */
export function openaiProvider(options: OpenAIProviderOptions = {}): DecisionProvider {
  const baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  const defaultModel = options.model ?? 'gpt-6-luna';

  return {
    name: 'openai',
    async decide(request, { signal }) {
      const apiKey = options.apiKey ?? process.env.OPENAI_API_KEY;
      if (!apiKey) {
        throw new DecisionApiError(
          '[openai] No API key. Set OPENAI_API_KEY or pass `openai: { apiKey }` to defineDecide().',
        );
      }

      const headers: Record<string, string> = { ...options.headers };
      if (options.organization) headers['OpenAI-Organization'] = options.organization;
      if (options.project) headers['OpenAI-Project'] = options.project;

      const body = {
        model: request.model ?? defaultModel,
        input: toOpenAIInput(request.input, options.imageDetail),
        questions: [
          { type: 'predicate', name: QUESTION_NAME, instructions: request.instruction },
        ],
      };

      const res = await postJson<any>({
        url: `${baseUrl}/decisions`,
        apiKey,
        body,
        headers,
        signal,
        maxRetries: options.maxRetries,
        fetchImpl: options.fetchImpl,
        providerName: 'openai',
      });

      const answers: any[] = Array.isArray(res?.answers) ? res.answers : [];
      const answer = answers.find((a) => a?.name === QUESTION_NAME) ?? answers[0];

      if (answer?.type === 'refusal') {
        throw new DecisionApiError(
          '[openai] The model refused to answer this question.',
          undefined,
          res,
        );
      }
      if (!answer || typeof answer.probability !== 'number') {
        throw new DecisionApiError(
          `[openai] Unexpected response: ${JSON.stringify(res).slice(0, 500)}`,
          undefined,
          res,
        );
      }
      return { probability: answer.probability, model: res.model, raw: res };
    },
  };
}
