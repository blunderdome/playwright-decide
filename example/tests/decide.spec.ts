import { test } from '@playwright/test';
import { decide, expect } from './decide';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('checks an element against a natural-language assertion', async ({ page }) => {
  await expect(page.locator('#definition-container')).toDecide('The text is in Spanish');
});

test('asserts that something does NOT hold', async ({ page }) => {
  const error = page.locator('.error');
  await expect(error).not.toDecide('The message blames the user');
  await expect(error).toDecide('The message tells the user what to do next');
});

test('evaluates the whole page', async ({ page }) => {
  await expect(page).toDecide('The page is a dictionary');
});

test('works on strings, objects and API responses', async ({ page, request }) => {
  await expect('Mamífero carnívoro de la familia de los félidos').toDecide('The text is in Spanish');
  await expect(await page.title()).not.toDecide('The text is in English');
  await expect({ entries: [{ word: 'gato', definition: 'Mamífero carnívoro' }] }).toDecide(
    'Every entry has a definition',
  );
  const res = await request.get('/entries.json');
  await expect(res).toDecide('Every entry has a definition');
});

test('returns the raw result with decide()', async ({ page }) => {
  const result = await decide(page.locator('#definition-container'), 'The text is in English');
  expect(result.passed).toBe(false);
  expect(result.probability).toBeLessThan(0.5);
});

test('sends a screenshot for visual checks', async ({ page }) => {
  await expect(page.locator('#chart')).toDecide('The chart shows an upward trend', { input: 'screenshot' });
  const shots = test.info().attachments.filter((a) => a.name.startsWith('decide:'));
  expect(shots).toHaveLength(1);
});

test('custom input functions', async ({ page }) => {
  await expect(page.locator('#chart')).toDecide('The chart shows an upward trend', {
    input: (chart) => chart.screenshot(),
  });
});

test('fails with a readable message', async ({ page }) => {
  const err = await expect(page.locator('#definition-container'))
    .toDecide('The text is in English')
    .catch((e: Error) => e);
  expect(err).toBeInstanceOf(Error);
  expect(String((err as Error).message)).toContain('Expected the decision to hold: "The text is in English"');
  expect(String((err as Error).message)).toMatch(/probability: 0\.\d\d \(needs ≥ 0\.70\)/);

  const notErr = await expect(page.locator('#definition-container'))
    .not.toDecide('The text is in Spanish')
    .catch((e: Error) => e);
  expect(String((notErr as Error).message)).toContain('Expected the decision to not hold');
  expect(String((notErr as Error).message)).toContain('needs ≤ 0.30');
});

test('records each decision as a test annotation', async ({ page }) => {
  await expect(page.locator('h1')).toDecide('The page is a dictionary');
  const notes = test.info().annotations.filter((a) => a.type === 'decide');
  expect(notes.at(-1)?.description).toMatch(/^The page is a dictionary — p=\d\.\d\d/);
});
