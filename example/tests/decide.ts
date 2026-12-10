/**
 * The project's configured `expect` and `decide`. Specs import from here.
 */
import { defineDecide, defineProvider, type DecideOptions } from '../../src/index';

/**
 * Offline stand-in used when no API key is configured, so this suite (and CI)
 * can exercise the plumbing without network access or cost. It is NOT a real
 * decision model: it just checks a few hard-coded instructions.
 */
const offline = defineProvider({
  name: 'offline',
  async decide({ instruction, input }) {
    const text = input.kind === 'text' ? input.text : JSON.stringify(input);
    const rules: Record<string, () => boolean> = {
      'The text is in Spanish': () => /\b(de|la|los|el)\b/.test(text),
      'The text is in English': () => /\b(the|and|of)\b/i.test(text),
      'The message blames the user': () => /your fault|you did/i.test(text),
      'The message tells the user what to do next': () => /try again/i.test(text),
      'The page is a dictionary': () => /diccionario/i.test(text),
      'The chart shows an upward trend': () => input.kind === 'image',
      'Every entry has a definition': () => input.kind === 'json' && /"definition":"[^"]+"/.test(text),
    };
    const rule = rules[instruction];
    if (!rule) throw new Error(`offline provider has no rule for "${instruction}"`);
    return { probability: rule() ? 0.95 : 0.05, model: 'offline-rules' };
  },
});

function decideOptions(): DecideOptions {
  if (process.env.DECIDE_PROVIDER) return {}; // e.g. DECIDE_PROVIDER=openai with OPENAI_API_KEY
  if (process.env.TYPESAFE_API_KEY) return { provider: 'jev' };
  if (process.env.OPENAI_API_KEY) return { provider: 'openai' };
  return { provider: offline };
}

export const { expect, decide } = defineDecide(decideOptions());
