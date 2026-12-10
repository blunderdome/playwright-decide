/**
 * playwright-decide: natural-language assertions for Playwright, backed by
 * decision APIs (TypeSafe Jev, OpenAI Decisions, or your own).
 *
 *   import { test } from '@playwright/test';
 *   import { expect } from 'playwright-decide';
 *
 *   test('definition', async ({ page }) => {
 *     await expect(page.locator('#definition')).toDecide('The text is in Spanish');
 *   });
 */
import { expect as baseExpect, test, type ExpectMatcherState, type TestInfo } from '@playwright/test';
import { evaluate, failureMessage, summary } from './core';
import { createEngine, type DecideOptions } from './engine';
import { subjectToInput, type InputExtractor, type InputMode } from './subject';
import type { DecideInput, DecisionProvider, DecisionResult } from './types';

export interface ToDecideOptions {
  /**
   * What to send for a Locator or Page:
   * - `'text'` (default): visible text (form controls: their value)
   * - `'html'`: outer HTML (for a Page, the whole document)
   * - `'screenshot'`: a screenshot, also attached to the test report
   * - a function `(subject) => value`: return a string (text), a Buffer (image) or anything else (JSON)
   */
  input?: InputMode | InputExtractor;
  /** Minimum probability to pass, in (0.5, 1]. Defaults to the configured threshold (0.7). */
  threshold?: number;
  /** Provider name for this call (`'jev'`, `'openai'`, or a custom one). */
  provider?: string;
  /** Model override for this call. */
  model?: string;
  /** Time allowed for the API call, in ms. Defaults to `requestTimeoutMs` (30 000). */
  timeout?: number;
  /** Record the result as a test annotation (and attach screenshots). Defaults to `true`. */
  log?: boolean;
}

export interface DecideFnOptions extends ToDecideOptions {
  /** Set to `false` to evaluate whether the instruction does *not* hold. Defaults to `true`. */
  expect?: boolean;
}

function currentTest(): TestInfo | undefined {
  try {
    return test.info();
  } catch {
    return undefined; // called outside a running test
  }
}

const ANNOTATION = 'decide';

async function record(result: DecisionResult, input: DecideInput, log: boolean) {
  const info = currentTest();
  if (!info || !log) return;
  info.annotations.push({
    type: ANNOTATION,
    description: `${result.expected ? '' : 'NOT '}${result.instruction} — ${summary(result)}${
      result.passed ? '' : ' ✗'
    }`,
  });
  if (input.kind === 'image') {
    const base64 = input.dataUrl.slice(input.dataUrl.indexOf(',') + 1);
    await info.attach(`decide: ${result.instruction}`, {
      body: Buffer.from(base64, 'base64'),
      contentType: input.mimeType,
    });
  }
}

/**
 * Creates a configured `expect` (with `toDecide`), a `decide()` function and
 * the raw `matchers`, all sharing one set of provider settings.
 *
 * @example
 * // tests/decide.ts
 * import { defineDecide } from 'playwright-decide';
 * export const { expect, decide } = defineDecide({ provider: 'openai', threshold: 0.8 });
 */
export function defineDecide(options: DecideOptions = {}) {
  const engine = createEngine(options);

  async function run(
    subject: unknown,
    instruction: string,
    opts: ToDecideOptions,
    expected: boolean,
    waitTimeout?: number,
  ): Promise<{ result: DecisionResult; input: DecideInput }> {
    if (typeof instruction !== 'string' || !instruction.trim()) {
      throw new Error('playwright-decide: an instruction string is required.');
    }
    const input = await subjectToInput(subject, { input: opts.input, timeout: waitTimeout });
    const r = await engine({
      instruction,
      input,
      provider: opts.provider,
      model: opts.model,
      threshold: opts.threshold,
      timeout: opts.timeout,
    });
    const result = evaluate(instruction, expected, r);
    await record(result, input, opts.log ?? true);
    return { result, input };
  }

  const matchers = {
    /**
     * Asks a decision API whether a natural-language statement holds for the
     * subject: a Locator, Page, API/page Response, string, object, or image Buffer.
     * Use `.not.toDecide()` to assert that it does not hold.
     */
    async toDecide(
      this: ExpectMatcherState,
      received: unknown,
      instruction: string,
      opts: ToDecideOptions = {},
    ) {
      const { result, input } = await run(received, instruction, opts, !this.isNot, this.timeout);
      const hint = this.utils.matcherHint('toDecide', undefined, undefined, { isNot: this.isNot });
      return {
        name: 'toDecide',
        // Playwright inverts `pass` for `.not`, so report whether the positive form would pass.
        pass: this.isNot ? !result.passed : result.passed,
        message: () => `${hint}\n\n${failureMessage(result, input)}`,
        expected: result.expected ? result.threshold : 1 - result.threshold,
        actual: result.probability,
      };
    },
  };

  // `expect.extend()` also registers matchers on the expect it's called on, which
  // would add toDecide to the global `expect` from @playwright/test. Extending an
  // empty extension instead (it gets its own matcher list) keeps ours separate.
  // test/isolation.test.ts fails if a Playwright release changes this.
  const expect = baseExpect.extend({}).extend(matchers);

  /**
   * Evaluates an instruction without asserting, and returns the `DecisionResult`.
   *
   * @example
   * const { probability } = await decide(page.locator('h1'), 'The heading is a question');
   */
  async function decide(
    subject: unknown,
    instruction: string,
    opts: DecideFnOptions = {},
  ): Promise<DecisionResult> {
    const go = async () => (await run(subject, instruction, opts, opts.expect ?? true)).result;
    if (!currentTest()) return go();
    return test.step(`decide ${JSON.stringify(instruction)}`, go, { box: true });
  }

  return { expect, decide, matchers };
}

const defaults = defineDecide();

/** Playwright's `expect` with `toDecide()`, using default settings (env vars). */
export const expect = defaults.expect;
/** Evaluates an instruction without asserting, using default settings (env vars). */
export const decide = defaults.decide;

/** Identity helper for writing custom providers with type checking. */
export function defineProvider(provider: DecisionProvider): DecisionProvider {
  return provider;
}

export { createEngine, DEFAULT_THRESHOLD, type DecideOptions } from './engine';
export { jevProvider, type JevProviderOptions } from './providers/jev';
export { openaiProvider, type OpenAIProviderOptions } from './providers/openai';
export { DecisionApiError } from './providers/http';
export type { InputExtractor, InputMode } from './subject';
export type {
  DecideInput,
  DecisionProvider,
  DecisionRequest,
  DecisionResult,
  ProviderContext,
  ProviderResult,
} from './types';
