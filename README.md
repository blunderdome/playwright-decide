# playwright-decide

Natural-language assertions for Playwright, backed by decision APIs.

```ts
await expect(page.locator('#definition-container')).toDecide('The text is in Spanish');
```

`toDecide()` sends the subject (a locator's text, its HTML, a screenshot, an API response, or any string/object) and your instruction to a **decision model**: [TypeSafe Jev](https://docs.typesafe.ai), the [OpenAI Decisions API](https://developers.openai.com/api/docs/guides/decisions), or your own backend. The test fails if the model's probability that the instruction holds is below your threshold.

Decision models return calibrated probabilities instead of generated text, so they're fast and cheap enough to sit inside a test suite, and the result is a number you can threshold rather than prose you have to parse.

This is the Playwright counterpart of [cypress-decide](https://github.com/blunderdome/cypress-decide). Playwright tests already run in Node, so there's no plugin to register: API calls are made from the test worker, and keys never reach the browser.

## Install

```sh
npm install --save-dev playwright-decide
```

Requires `@playwright/test` 1.62 or later and Node 22 or later.

Set your API key in the environment Playwright runs in: `TYPESAFE_API_KEY` for Jev, `OPENAI_API_KEY` for OpenAI. Then import `expect` from `playwright-decide` instead of `@playwright/test`. It's Playwright's own `expect` with `toDecide()` added, so every other matcher still works:

```ts
import { test } from '@playwright/test';
import { expect } from 'playwright-decide';
```

Importing the package doesn't change the `expect` from `@playwright/test`: `toDecide()` exists only on the `expect` you import from here (or make with `defineDecide()`).

To configure the provider or threshold, make your own `expect` once and import it from your specs:

```ts
// tests/decide.ts
import { defineDecide } from 'playwright-decide';

export const { expect, decide } = defineDecide({ provider: 'jev' }); // or 'openai'
```

Already extending `expect` with other matchers? Combine them with `mergeExpects`, or spread `defineDecide().matchers` into your own `expect.extend()`:

```ts
import { mergeExpects } from '@playwright/test';
import { defineDecide } from 'playwright-decide';
import { expect as myExpect } from './my-matchers';

export const expect = mergeExpects(myExpect, defineDecide().expect);
```

## Usage

```ts
// Locator text (the default)
await expect(page.locator('#definition-container')).toDecide('The text is in Spanish');

// Negative assertions
await expect(page.locator('.error')).not.toDecide('The message blames the user');

// Visual checks
await expect(page.locator('canvas#chart')).toDecide('The chart shows an upward trend', {
  input: 'screenshot',
});

// The whole page (its body text, HTML, or a screenshot)
await expect(page).toDecide('The page explains how to cite a source');

// Strings, objects and API responses
await expect(await page.title()).toDecide('The title is in Spanish');
await expect(quiz).toDecide('Every question has exactly one correct answer');
await expect(await request.get('/api/quiz')).toDecide('Every question has exactly one correct answer');

// Soft assertions work like any other matcher
await expect.soft(page.locator('.feedback')).toDecide('The feedback is encouraging');

// Get the result without failing, and assert on it yourself
const result = await decide(page.locator('h1'), 'The heading is phrased as a question');
expect(result.probability).toBeGreaterThan(0.5);
```

### What gets sent

| Subject | Default input |
| --- | --- |
| `Locator` | Visible text (`innerText`); form controls send their value; multiple matches are joined |
| `Page` | The `<body>` text |
| `APIResponse` / `Response` | JSON bodies as JSON, images as images, anything else as text |
| String / number / boolean | The value as text |
| `Buffer` (PNG, JPEG, WebP) | The image, e.g. from `page.screenshot()` |
| Object / array | JSON |

Override with `input`:

- `'text'`: visible text (default)
- `'html'`: the locator's `outerHTML`, or the page's full HTML
- `'screenshot'`: a screenshot of the locator or page
- `(subject) => value`: anything you like. Return a string to send text, a `Buffer` to send an image, or any other value to send JSON. For example `(el) => el.screenshot({ animations: 'disabled' })`, or `(page) => page.screenshot({ fullPage: true })`.

Locators are waited on (up to the expect timeout) until at least one element is attached, as with other Playwright assertions. The decision itself is **not** retried, since it costs money and isn't deterministic. If content loads asynchronously, wait for it first:

```ts
const definition = page.locator('#definition-container');
await expect(definition).not.toBeEmpty();
await expect(definition).toDecide('The text is in Spanish');
```

### Options

`toDecide(instruction, options)` and `decide(subject, instruction, options)` accept:

| Option | Default | |
| --- | --- | --- |
| `input` | `'text'` | See above |
| `threshold` | configured (`0.7`) | Minimum probability to pass, in (0.5, 1] |
| `provider` | configured default | Pick a provider for this call |
| `model` | provider default | Model override for this call |
| `timeout` | `requestTimeoutMs` (`30000`) | ms for the API call, including retries |
| `log` | `true` | Record the result as a test annotation and attach screenshots to the report |
| `expect` | `true` | `decide()` only: `false` evaluates that the instruction does **not** hold |

`.not.toDecide()` passes when the probability is at most `1 − threshold`. Between the two bounds (0.3–0.7 by default), both `toDecide()` and `.not.toDecide()` fail: the model isn't sure either way.

Each decision is added to the test's annotations (`The text is in Spanish — p=0.94 (needs ≥ 0.70) [jev/jev-1.14.0, 412ms]`), so it shows up in the HTML report, and screenshots sent to the model are attached to the test. `decide()` calls appear as their own steps. Failures read like this:

```
Error: expect(received).toDecide(expected)

Expected the decision to hold: "The text is in English"
  probability: 0.04 (needs ≥ 0.70)
  provider: jev / jev-1.14.0
  input: "gato Mamífero carnívoro de la familia de los félidos…"
```

`decide()` returns a `DecisionResult`:

```ts
{
  instruction: string;
  probability: number; // 0–1
  threshold: number;
  expected: boolean;
  passed: boolean;
  provider: string;
  model?: string;
  durationMs: number;
  raw?: unknown; // the API response
}
```

## Providers

### TypeSafe Jev (`'jev'`)

Uses the System One API (`POST /v1/systemone`) with a single `noul` question.

```ts
defineDecide({
  provider: 'jev',
  jev: {
    apiKey: process.env.TYPESAFE_API_KEY, // default
    baseUrl: 'https://api.typesafe.ai',   // default
    model: 'jev-latest',                  // default
    // Optional: spell out what true/false mean for every question
    criteria: { true: 'The statement holds', false: 'The statement does not hold' },
  },
});
```

Any System One–compatible host works by changing `baseUrl` (`/v1/systemone` is appended) and `model`:

| Host | `baseUrl` | `model` example |
| --- | --- | --- |
| TypeSafe | `https://api.typesafe.ai` | `jev-latest` |
| OpenRouter | `https://openrouter.ai/api` | `typesafe/jev-1.14` |
| DigitalOcean | `https://inference.do-ai.run` | `typesafe-jev-1.13.0` |
| LiteLLM proxy | your proxy URL | your model alias |

**Screenshots** are fitted to Jev's limits before sending: images larger than 1568 px on a side are scaled down, and sides shorter than 280 px are padded with white. TypeSafe receives them as an `assets` entry with the `TypeSafe-Danger-Zone-Images: true` header; OpenRouter receives an `image_url` part. Other hosts get the TypeSafe format unless you set `imageFormat: 'image_url'`. Jev accepts PNG and JPEG.

### OpenAI Decisions (`'openai'`)

Uses `POST /v1/decisions` with a single `predicate` question.

```ts
defineDecide({
  provider: 'openai',
  openai: {
    apiKey: process.env.OPENAI_API_KEY,   // default
    baseUrl: 'https://api.openai.com/v1', // default
    model: 'gpt-6-luna',                  // default
    imageDetail: 'high',                  // for screenshots
    project: 'proj_...',                  // optional
  },
});
```

If the model refuses a question, the assertion fails with a clear error rather than treating the refusal as "false".

### Your own provider

A provider is anything that turns an instruction and an input into a probability:

```ts
import { defineDecide, defineProvider } from 'playwright-decide';

const inHouse = defineProvider({
  name: 'in-house',
  async decide({ instruction, input, model }, { signal }) {
    const res = await fetch('https://decisions.internal/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction, input }),
      signal,
    });
    const body = await res.json();
    return { probability: body.p_true, model: body.model, raw: body };
  },
});

export const { expect, decide } = defineDecide({ provider: inHouse });
```

`input` is one of `{ kind: 'text', text }`, `{ kind: 'json', json }`, or `{ kind: 'image', dataUrl, mimeType }`.

### Several providers at once

```ts
export const { expect } = defineDecide({
  provider: 'jev',
  openai: { model: 'gpt-6-luna' },
  providers: { 'in-house': inHouse },
});

await expect(page.locator('#chart')).toDecide('Shows an upward trend', {
  input: 'screenshot',
  provider: 'openai',
});
```

When no `provider` is configured, the default comes from `DECIDE_PROVIDER`, then `'jev'`. That's handy for running the same suite against different backends in CI.

### `defineDecide` options

| Option | Default | |
| --- | --- | --- |
| `provider` | `DECIDE_PROVIDER`, then `'jev'` | Name or provider object |
| `jev`, `openai` | | Built-in provider settings |
| `providers` | | Extra named providers |
| `threshold` | `0.7` | Default pass threshold |
| `requestTimeoutMs` | `30000` | Per API call, including retries |

Requests are retried twice with exponential backoff on network errors, 408, 409, 429, and 5xx (honoring `Retry-After`). Playwright's default test timeout is also 30 s, so raise it (`timeout` in `playwright.config.ts`) for suites that make several decisions per test.

## Writing good instructions

- **Write a statement that's true when things are right**: "The text is in Spanish", not "Is it Spanish?" or "Check the language".
- **Keep one idea per call.** Make several `toDecide()` assertions instead of joining them with "and"; the failure message then tells you which one broke.
- **Raise the threshold for things that must be right** (`{ threshold: 0.9 }`) and keep the default for fuzzier qualities like tone.
- **Use `.not.toDecide()`** instead of negating in prose ("The message doesn't blame the user"), which models handle less reliably.
- **These calls aren't deterministic and they cost money.** Use `toDecide()` for things conventional assertions can't express, and keep `toHaveText()` and friends for the rest.

## Development

```sh
npm install
npm test           # unit tests (vitest)
npm run typecheck
npm run test:e2e   # Playwright suite in /example (needs `npx playwright install chromium`)
```

The example suite uses an offline stand-in provider unless `TYPESAFE_API_KEY`, `OPENAI_API_KEY`, or `DECIDE_PROVIDER` is set, so CI runs without network access.

## License

MIT
