/** Pass/fail logic and messages, kept free of Playwright so they can be unit-tested. */
import type { EngineResult } from './engine';
import type { DecideInput, DecisionResult } from './types';

export function evaluate(instruction: string, expected: boolean, r: EngineResult): DecisionResult {
  const passed = expected ? r.probability >= r.threshold : r.probability <= 1 - r.threshold;
  return { instruction, expected, passed, ...r };
}

const fmt = (n: number) => n.toFixed(2);

export function describeInput(input: DecideInput, max = 200): string {
  if (input.kind === 'image') {
    const bytes = Math.floor(((input.dataUrl.length - input.dataUrl.indexOf(',') - 1) * 3) / 4);
    return `[${input.mimeType} image, ${Math.round(bytes / 1024)} KB]`;
  }
  const s = input.kind === 'text' ? input.text : JSON.stringify(input.json);
  const oneLine = s.replace(/\s+/g, ' ');
  return JSON.stringify(oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine);
}

export function bound(result: DecisionResult): string {
  return result.expected ? `≥ ${fmt(result.threshold)}` : `≤ ${fmt(1 - result.threshold)}`;
}

export function summary(result: DecisionResult): string {
  const model = result.model ? `/${result.model}` : '';
  return `p=${fmt(result.probability)} (needs ${bound(result)}) [${result.provider}${model}, ${result.durationMs}ms]`;
}

export function failureMessage(result: DecisionResult, input: DecideInput): string {
  const verb = result.expected ? 'hold' : 'not hold';
  const model = result.model ? ` / ${result.model}` : '';
  return [
    `Expected the decision to ${verb}: "${result.instruction}"`,
    `  probability: ${fmt(result.probability)} (needs ${bound(result)})`,
    `  provider: ${result.provider}${model}`,
    `  input: ${describeInput(input)}`,
  ].join('\n');
}
