/**
 * Provider selection, thresholds and timeouts. Runs in the Playwright worker
 * (Node), so API keys never reach the browser.
 */
import { jevProvider, type JevProviderOptions } from './providers/jev';
import { openaiProvider, type OpenAIProviderOptions } from './providers/openai';
import type { DecideInput, DecisionProvider } from './types';

export interface DecideOptions {
  /**
   * The default provider: `'jev'`, `'openai'`, the name of one of `providers`,
   * or a provider object. Defaults to `process.env.DECIDE_PROVIDER`, then `'jev'`.
   */
  provider?: string | DecisionProvider;
  /** Options for the built-in Jev provider. */
  jev?: JevProviderOptions;
  /** Options for the built-in OpenAI provider. */
  openai?: OpenAIProviderOptions;
  /** Extra named providers, selectable per call with `{ provider: '<name>' }`. */
  providers?: Record<string, DecisionProvider>;
  /**
   * Minimum probability for a decision to pass (and the margin used for
   * negative assertions). Overridable per call. Defaults to 0.7.
   */
  threshold?: number;
  /** Abort a provider call (including retries) after this many ms. Defaults to 30 000. */
  requestTimeoutMs?: number;
}

export interface EngineCall {
  instruction: string;
  input: DecideInput;
  provider?: string;
  model?: string;
  threshold?: number;
  timeout?: number;
}

export interface EngineResult {
  probability: number;
  threshold: number;
  provider: string;
  model?: string;
  durationMs: number;
  raw?: unknown;
}

export const DEFAULT_THRESHOLD = 0.7;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export function assertThreshold(value: unknown, where: string): asserts value is number {
  if (!(typeof value === 'number' && value > 0.5 && value <= 1)) {
    throw new Error(`playwright-decide: ${where} must be a number in (0.5, 1], got ${value}`);
  }
}

export type Engine = (call: EngineCall) => Promise<EngineResult>;

export function createEngine(options: DecideOptions = {}): Engine {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  assertThreshold(threshold, 'threshold');
  const defaultTimeout = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  const registry = new Map<string, DecisionProvider>();
  const builtIn = (name: string): DecisionProvider | undefined => {
    if (name === 'jev') return jevProvider(options.jev);
    if (name === 'openai') return openaiProvider(options.openai);
    return undefined;
  };
  const getProvider = (name: string): DecisionProvider => {
    let p = registry.get(name);
    if (!p) {
      p = options.providers?.[name] ?? builtIn(name);
      if (!p) {
        const known = ['jev', 'openai', ...Object.keys(options.providers ?? {})];
        throw new Error(`playwright-decide: unknown provider "${name}". Known: ${known.join(', ')}`);
      }
      registry.set(name, p);
    }
    return p;
  };

  const configured = options.provider;
  let defaultName: string | undefined;
  if (configured && typeof configured !== 'string') {
    registry.set(configured.name, configured);
    defaultName = configured.name;
  } else if (configured) {
    defaultName = configured;
  }

  return async function run(call) {
    const callThreshold = call.threshold ?? threshold;
    assertThreshold(callThreshold, '`threshold`');
    // Read DECIDE_PROVIDER at call time, so it can be set after this module loads.
    const provider = getProvider(call.provider ?? defaultName ?? process.env.DECIDE_PROVIDER ?? 'jev');
    const timeoutMs = call.timeout ?? defaultTimeout;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const started = Date.now();
    try {
      const result = await provider.decide(
        { instruction: call.instruction, input: call.input, model: call.model },
        { signal: controller.signal },
      );
      if (!(result.probability >= 0 && result.probability <= 1)) {
        throw new Error(
          `playwright-decide: provider "${provider.name}" returned invalid probability ${result.probability}`,
        );
      }
      return {
        probability: result.probability,
        threshold: callThreshold,
        provider: provider.name,
        model: result.model ?? call.model,
        durationMs: Date.now() - started,
        raw: result.raw,
      };
    } catch (err) {
      if (controller.signal.aborted) {
        throw new Error(`playwright-decide: provider "${provider.name}" timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
}
