/** What a provider receives: text, JSON, or an image as a base64 data URL. */
export type DecideInput =
  | { kind: 'text'; text: string }
  | { kind: 'json'; json: unknown }
  | { kind: 'image'; dataUrl: string; mimeType: string };

/** A normalized request handed to a provider. */
export interface DecisionRequest {
  /** A natural-language statement about the input, e.g. "The text is in Spanish". */
  instruction: string;
  input: DecideInput;
  /** Model override for this call. Providers fall back to their configured default. */
  model?: string;
}

/** What a provider must return. */
export interface ProviderResult {
  /** Probability (0–1) that the instruction holds for the input. */
  probability: number;
  /** Model that actually answered, if the API reports it. */
  model?: string;
  /** The raw API response, kept on the result for debugging. */
  raw?: unknown;
}

export interface ProviderContext {
  signal?: AbortSignal;
}

/**
 * A decision backend. Implement this to plug in any API that can answer
 * "how likely is it that <instruction> is true of <input>?".
 */
export interface DecisionProvider {
  name: string;
  decide(request: DecisionRequest, context: ProviderContext): Promise<ProviderResult>;
}

/** Returned by `decide()`, and attached to failures of `toDecide()`. */
export interface DecisionResult {
  instruction: string;
  probability: number;
  threshold: number;
  /** The outcome the test expected (`false` for `.not.toDecide()` / `expect: false`). */
  expected: boolean;
  /** Whether the result meets the threshold for the expected outcome. */
  passed: boolean;
  provider: string;
  model?: string;
  durationMs: number;
  raw?: unknown;
}
