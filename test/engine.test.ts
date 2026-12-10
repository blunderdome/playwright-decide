import { describe, expect, it, vi } from 'vitest';
import { evaluate, failureMessage, summary } from '../src/core';
import { createEngine } from '../src/engine';
import { defineProvider } from '../src/index';

const text = { kind: 'text', text: 't' } as const;

const fixed = (name: string, probability: number) =>
  defineProvider({ name, decide: vi.fn(async () => ({ probability, model: `${name}-model` })) });

describe('createEngine', () => {
  it('uses the default provider and threshold', async () => {
    const run = createEngine({ provider: fixed('mine', 0.9) });
    const res = await run({ instruction: 'i', input: text });
    expect(res).toMatchObject({ probability: 0.9, threshold: 0.7, provider: 'mine', model: 'mine-model' });
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('selects named providers per call and passes model + threshold through', async () => {
    const a = fixed('a', 0.1);
    const b = fixed('b', 0.8);
    const run = createEngine({ provider: 'a', providers: { a, b }, threshold: 0.9 });
    const res = await run({ instruction: 'i', input: text, provider: 'b', model: 'm', threshold: 0.6 });
    expect(res).toMatchObject({ provider: 'b', threshold: 0.6 });
    expect((b.decide as any).mock.calls[0][0]).toMatchObject({ instruction: 'i', model: 'm' });
  });

  it('reports unknown provider names', async () => {
    const run = createEngine({ provider: 'jev', jev: { apiKey: '' } });
    await expect(run({ instruction: 'i', input: text, provider: 'nope' })).rejects.toThrow(
      /unknown provider "nope".*jev, openai/,
    );
  });

  it('honors DECIDE_PROVIDER, read at call time', async () => {
    const run = createEngine({ providers: { b: fixed('b', 0.75) } });
    vi.stubEnv('DECIDE_PROVIDER', 'b');
    expect((await run({ instruction: 'i', input: text })).provider).toBe('b');
    vi.unstubAllEnvs();
  });

  it('validates thresholds', async () => {
    expect(() => createEngine({ threshold: 0.4 })).toThrow(/threshold/);
    const run = createEngine({ provider: fixed('a', 1) });
    await expect(run({ instruction: 'i', input: text, threshold: 2 })).rejects.toThrow(/threshold/);
  });

  it('rejects out-of-range probabilities from providers', async () => {
    const run = createEngine({ provider: fixed('bad', 1.5) });
    await expect(run({ instruction: 'i', input: text })).rejects.toThrow(/invalid probability/);
  });

  it('times out slow providers, per engine and per call', async () => {
    const slow = defineProvider({
      name: 'slow',
      decide: (_req, { signal }) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    });
    const run = createEngine({ provider: slow, requestTimeoutMs: 20 });
    await expect(run({ instruction: 'i', input: text })).rejects.toThrow(/timed out after 20ms/);
    await expect(run({ instruction: 'i', input: text, timeout: 5 })).rejects.toThrow(/timed out after 5ms/);
  });
});

describe('evaluate', () => {
  const r = (probability: number) => ({ probability, threshold: 0.7, provider: 'p', durationMs: 1 });

  it('passes positive decisions at or above the threshold', () => {
    expect(evaluate('i', true, r(0.7)).passed).toBe(true);
    expect(evaluate('i', true, r(0.69)).passed).toBe(false);
  });

  it('passes negative decisions at or below 1 − threshold, leaving a gray zone', () => {
    expect(evaluate('i', false, r(0.3)).passed).toBe(true);
    expect(evaluate('i', false, r(0.5)).passed).toBe(false);
    expect(evaluate('i', true, r(0.5)).passed).toBe(false);
  });

  it('explains failures', () => {
    const result = evaluate('The text is in Spanish', false, { ...r(0.91), model: 'm' });
    expect(summary(result)).toMatch(/^p=0\.91 \(needs ≤ 0\.30\) \[p\/m, 1ms\]$/);
    expect(failureMessage(result, { kind: 'text', text: 'Hola  mundo' })).toBe(
      [
        'Expected the decision to not hold: "The text is in Spanish"',
        '  probability: 0.91 (needs ≤ 0.30)',
        '  provider: p / m',
        '  input: "Hola mundo"',
      ].join('\n'),
    );
  });
});
