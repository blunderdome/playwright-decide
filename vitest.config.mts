import { defineConfig } from 'vitest/config';

// Keep vitest away from the Playwright specs in /example.
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
