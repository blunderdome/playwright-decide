import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['cjs', 'esm'],
  dts: true,
  clean: true,
  target: 'es2022',
  sourcemap: true,
  external: ['@playwright/test'],
});
