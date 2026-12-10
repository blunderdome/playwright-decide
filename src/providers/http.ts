export interface PostJsonOptions {
  url: string;
  apiKey: string;
  body: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Retries for 408/409/429/5xx and network errors. */
  maxRetries?: number;
  /** Base delay for exponential backoff, in ms. */
  retryDelayMs?: number;
  /** Used in error messages. */
  providerName: string;
  /** Override for tests. */
  fetchImpl?: typeof fetch;
}

export class DecisionApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'DecisionApiError';
  }
}

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504]);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function retryAfterMs(res: Response): number | undefined {
  const header = res.headers.get('retry-after');
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function describeError(body: unknown): string {
  if (typeof body === 'string') return body.slice(0, 500);
  if (body && typeof body === 'object') {
    const b = body as Record<string, any>;
    if (typeof b.error?.message === 'string') return b.error.message;
    if (typeof b.error === 'string') return b.error;
    if (typeof b.message === 'string') return b.message;
    if (b.detail !== undefined) return JSON.stringify(b.detail).slice(0, 500);
  }
  return JSON.stringify(body).slice(0, 500);
}

export async function postJson<T = unknown>(opts: PostJsonOptions): Promise<T> {
  const {
    url,
    apiKey,
    body,
    headers = {},
    signal,
    maxRetries = 2,
    retryDelayMs = 500,
    providerName,
    fetchImpl = fetch,
  } = opts;

  let attempt = 0;
  for (;;) {
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...headers,
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal?.aborted || attempt >= maxRetries) {
        throw new DecisionApiError(
          `[${providerName}] Request to ${url} failed: ${(err as Error).message}`,
        );
      }
      await sleep(retryDelayMs * 2 ** attempt);
      attempt++;
      continue;
    }

    if (res.ok) return (await res.json()) as T;

    const errorBody = await readBody(res);
    if (RETRYABLE.has(res.status) && attempt < maxRetries) {
      await sleep(retryAfterMs(res) ?? retryDelayMs * 2 ** attempt);
      attempt++;
      continue;
    }
    throw new DecisionApiError(
      `[${providerName}] ${res.status} ${res.statusText}: ${describeError(errorBody)}`,
      res.status,
      errorBody,
    );
  }
}
