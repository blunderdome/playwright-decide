import { describe, expect, it, vi } from 'vitest';
import { defaultImageFormat, jevProvider, toJevPayload } from '../src/providers/jev';
import { openaiProvider } from '../src/providers/openai';
import { DecisionApiError, postJson } from '../src/providers/http';
import { encodePng, pngSize } from '../src/png';
import type { DecisionRequest } from '../src/types';

function solidPng(width: number, height: number): Buffer {
  return encodePng({ width, height, data: new Uint8Array(width * height * 4).fill(128) });
}

function imageRequest(png: Uint8Array): DecisionRequest {
  return {
    instruction: 'The chart shows an upward trend',
    input: {
      kind: 'image',
      mimeType: 'image/png',
      dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
    },
  };
}

function mockFetch(...responses: Array<{ status?: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: Array<{ url: string; init: RequestInit; body: any }> = [];
  let i = 0;
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(init.body as string) });
    const r = responses[Math.min(i++, responses.length - 1)];
    return new Response(JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json', ...r.headers },
    });
  });
  return { fetchImpl: fn as unknown as typeof fetch, calls };
}

const textRequest: DecisionRequest = {
  instruction: 'The text is in Spanish',
  input: { kind: 'text', text: 'Hola, ¿cómo estás?' },
};

describe('jevProvider', () => {
  it('sends a System One request with a noul question and reads the probability', async () => {
    const { fetchImpl, calls } = mockFetch({
      body: {
        model: 'jev-1.14.0',
        answers: { decision: { type: 'noul', noul: 0.97 } },
        usage: { input_tokens: 30, output_tokens: 0 },
      },
    });
    const provider = jevProvider({ apiKey: 'k', fetchImpl });
    const result = await provider.decide(textRequest, {});

    expect(result.probability).toBe(0.97);
    expect(result.model).toBe('jev-1.14.0');
    expect(calls[0].url).toBe('https://api.typesafe.ai/v1/systemone');
    expect((calls[0].init.headers as any).Authorization).toBe('Bearer k');
    expect(calls[0].body).toEqual({
      model: 'jev-latest',
      state: 'Hola, ¿cómo estás?',
      questions: { decision: { type: 'noul', instructions: 'The text is in Spanish' } },
    });
  });

  it('supports OpenRouter-style base URLs, model overrides, and criteria', async () => {
    const { fetchImpl, calls } = mockFetch({ body: { answers: { decision: { noul: 0.1 } } } });
    const provider = jevProvider({
      apiKey: 'k',
      baseUrl: 'https://openrouter.ai/api/',
      model: 'typesafe/jev-1.14',
      criteria: { true: 'yes', false: 'no' },
      fetchImpl,
    });
    await provider.decide({ ...textRequest, model: '~typesafe/jev-latest' }, {});
    expect(calls[0].url).toBe('https://openrouter.ai/api/v1/systemone');
    expect(calls[0].body.model).toBe('~typesafe/jev-latest');
    expect(calls[0].body.questions.decision.criteria).toEqual({ true: 'yes', false: 'no' });
  });

  it('sends JSON state as an object', async () => {
    const { fetchImpl, calls } = mockFetch({ body: { answers: { decision: { noul: 0.5 } } } });
    await jevProvider({ apiKey: 'k', fetchImpl }).decide(
      { instruction: 'x', input: { kind: 'json', json: { a: 1 } } },
      {},
    );
    expect(calls[0].body.state).toEqual({ a: 1 });
    expect(calls[0].body.assets).toBeUndefined();
    expect((calls[0].init.headers as any)['TypeSafe-Danger-Zone-Images']).toBeUndefined();
  });

  it('sends screenshots to TypeSafe as a referenced asset with the images header', async () => {
    const { fetchImpl, calls } = mockFetch({ body: { answers: { decision: { noul: 0.5 } } } });
    const png = solidPng(400, 300);
    await jevProvider({ apiKey: 'k', fetchImpl }).decide(imageRequest(png), {});

    const { state, assets } = calls[0].body;
    const [ref] = Object.keys(assets);
    expect(state).toContain(ref);
    expect(assets[ref]).toEqual({
      type: 'image',
      format: 'png',
      data_base64: Buffer.from(png).toString('base64'), // already in range: sent unchanged
    });
    expect((calls[0].init.headers as any)['TypeSafe-Danger-Zone-Images']).toBe('true');
  });

  it('sends screenshots to OpenRouter as image_url parts', async () => {
    const { fetchImpl, calls } = mockFetch({ body: { answers: { decision: { noul: 0.5 } } } });
    const png = solidPng(400, 300);
    await jevProvider({ apiKey: 'k', baseUrl: 'https://openrouter.ai/api', fetchImpl }).decide(
      imageRequest(png),
      {},
    );
    expect(calls[0].body.assets).toBeUndefined();
    expect(calls[0].body.state[1]).toEqual({
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${Buffer.from(png).toString('base64')}` },
    });
    expect((calls[0].init.headers as any)['TypeSafe-Danger-Zone-Images']).toBeUndefined();
  });

  it('lets imageFormat override the host default', () => {
    expect(defaultImageFormat('https://api.typesafe.ai')).toBe('assets');
    expect(defaultImageFormat('https://openrouter.ai/api')).toBe('image_url');
    const payload = toJevPayload(imageRequest(solidPng(400, 300)).input, 'image_url');
    expect(payload.assets).toBeUndefined();
  });

  it('fits screenshots into 280–1568 px', async () => {
    const { fetchImpl, calls } = mockFetch({ body: { answers: { decision: { noul: 0.5 } } } });
    const provider = jevProvider({ apiKey: 'k', fetchImpl });
    await provider.decide(imageRequest(solidPng(1280, 240)), {}); // too short: padded
    await provider.decide(imageRequest(solidPng(3136, 200)), {}); // too wide: scaled, then padded

    const sizes = calls.map((c) => {
      const asset = Object.values(c.body.assets)[0] as any;
      return pngSize(Buffer.from(asset.data_base64, 'base64'));
    });
    expect(sizes).toEqual([
      { width: 1280, height: 280 },
      { width: 1568, height: 280 },
    ]);
  });

  it('rejects image types Jev does not accept', async () => {
    const { fetchImpl, calls } = mockFetch({ body: {} });
    const request: DecisionRequest = {
      instruction: 'x',
      input: { kind: 'image', dataUrl: 'data:image/webp;base64,AA', mimeType: 'image/webp' },
    };
    await expect(jevProvider({ apiKey: 'k', fetchImpl }).decide(request, {})).rejects.toThrow(
      /PNG and JPEG/,
    );
    expect(calls).toHaveLength(0);
  });

  it('reads the API key from TYPESAFE_API_KEY and errors clearly without one', async () => {
    const { fetchImpl, calls } = mockFetch({ body: { answers: { decision: { noul: 0.5 } } } });
    vi.stubEnv('TYPESAFE_API_KEY', 'from-env');
    await jevProvider({ fetchImpl }).decide(textRequest, {});
    expect((calls[0].init.headers as any).Authorization).toBe('Bearer from-env');
    vi.stubEnv('TYPESAFE_API_KEY', '');
    await expect(jevProvider({ fetchImpl }).decide(textRequest, {})).rejects.toThrow(/TYPESAFE_API_KEY/);
    vi.unstubAllEnvs();
  });

  it('surfaces API errors with the status and detail', async () => {
    const { fetchImpl } = mockFetch({ status: 422, body: { detail: [{ msg: 'state is required' }] } });
    await expect(jevProvider({ apiKey: 'k', fetchImpl }).decide(textRequest, {})).rejects.toThrow(
      /\[jev\] 422.*state is required/,
    );
  });

  it('rejects responses without a noul answer', async () => {
    const { fetchImpl } = mockFetch({ body: { answers: {} } });
    await expect(jevProvider({ apiKey: 'k', fetchImpl }).decide(textRequest, {})).rejects.toThrow(
      /Unexpected response/,
    );
  });
});

describe('openaiProvider', () => {
  it('sends a Decisions request with a predicate question and reads the probability', async () => {
    const { fetchImpl, calls } = mockFetch({
      body: {
        model: 'gpt-6-luna',
        answers: [{ type: 'predicate', name: 'decision', probability: 0.88 }],
      },
    });
    const result = await openaiProvider({ apiKey: 'k', project: 'p1', fetchImpl }).decide(textRequest, {});
    expect(result).toMatchObject({ probability: 0.88, model: 'gpt-6-luna' });
    expect(calls[0].url).toBe('https://api.openai.com/v1/decisions');
    expect((calls[0].init.headers as any)['OpenAI-Project']).toBe('p1');
    expect(calls[0].body).toEqual({
      model: 'gpt-6-luna',
      input: 'Hola, ¿cómo estás?',
      questions: [{ type: 'predicate', name: 'decision', instructions: 'The text is in Spanish' }],
    });
  });

  it('sends objects as input_json, other JSON as text, and images as input_image', async () => {
    const { fetchImpl, calls } = mockFetch({ body: { answers: [{ type: 'predicate', name: 'decision', probability: 1 }] } });
    const p = openaiProvider({ apiKey: 'k', imageDetail: 'high', fetchImpl });
    await p.decide({ instruction: 'x', input: { kind: 'json', json: { a: 1 } } }, {});
    await p.decide({ instruction: 'x', input: { kind: 'json', json: [1, 2] } }, {});
    await p.decide(
      { instruction: 'x', input: { kind: 'image', dataUrl: 'data:image/png;base64,AA', mimeType: 'image/png' } },
      {},
    );
    expect(calls[0].body.input[0].content[0]).toEqual({ type: 'input_json', data: { a: 1 } });
    expect(calls[1].body.input[0].content[0]).toEqual({ type: 'input_text', text: '[1,2]' });
    expect(calls[2].body.input[0]).toEqual({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_image', image_url: 'data:image/png;base64,AA', detail: 'high' }],
    });
  });

  it('turns refusals into errors', async () => {
    const { fetchImpl } = mockFetch({ body: { answers: [{ type: 'refusal', name: 'decision' }] } });
    await expect(openaiProvider({ apiKey: 'k', fetchImpl }).decide(textRequest, {})).rejects.toThrow(/refused/);
  });

  it('uses OpenAI-style error messages', async () => {
    const { fetchImpl } = mockFetch({ status: 401, body: { error: { message: 'Incorrect API key provided' } } });
    const err = await openaiProvider({ apiKey: 'k', fetchImpl }).decide(textRequest, {}).catch((e) => e);
    expect(err).toBeInstanceOf(DecisionApiError);
    expect(err.status).toBe(401);
    expect(err.message).toMatch(/Incorrect API key/);
  });
});

describe('postJson retries', () => {
  it('retries 429 and 5xx, honoring Retry-After', async () => {
    const { fetchImpl, calls } = mockFetch(
      { status: 429, body: {}, headers: { 'retry-after': '0' } },
      { status: 503, body: {} },
      { body: { ok: true } },
    );
    const res = await postJson({ url: 'u', apiKey: 'k', body: {}, providerName: 't', retryDelayMs: 1, fetchImpl });
    expect(res).toEqual({ ok: true });
    expect(calls).toHaveLength(3);
  });

  it('does not retry 4xx client errors', async () => {
    const { fetchImpl, calls } = mockFetch({ status: 400, body: { error: 'bad' } }, { body: {} });
    await expect(
      postJson({ url: 'u', apiKey: 'k', body: {}, providerName: 't', retryDelayMs: 1, fetchImpl }),
    ).rejects.toThrow(/400/);
    expect(calls).toHaveLength(1);
  });

  it('gives up after maxRetries', async () => {
    const { fetchImpl, calls } = mockFetch({ status: 500, body: 'boom' });
    await expect(
      postJson({ url: 'u', apiKey: 'k', body: {}, providerName: 't', retryDelayMs: 1, maxRetries: 1, fetchImpl }),
    ).rejects.toThrow(/500.*boom/);
    expect(calls).toHaveLength(2);
  });
});
