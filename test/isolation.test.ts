/**
 * Playwright's `expect.extend()` also registers matchers on the expect it's
 * called on. Importing this package, or calling defineDecide(), must leave
 * the global `expect` from @playwright/test untouched.
 */
import { expect as playwrightExpect } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { defineDecide, expect as decideExpect } from '../src/index';

const hasToDecide = (e: any) => typeof e('x').toDecide === 'function' || typeof e.toDecide === 'function';

describe('expect isolation', () => {
  it('adds toDecide to our expect only', () => {
    defineDecide({ threshold: 0.8 });
    expect(hasToDecide(decideExpect)).toBe(true);
    expect(hasToDecide(playwrightExpect)).toBe(false);
  });

  it('keeps separately defined expects independent', () => {
    const a = defineDecide().expect;
    const b = (playwrightExpect as any).extend({ toBeShout: () => ({ pass: true, message: () => '' }) });
    expect(typeof (a as any)('x').toBeShout).toBe('undefined');
    expect(typeof b('x').toDecide).toBe('undefined');
  });
});
