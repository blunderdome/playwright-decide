import { defineConfig, devices } from '@playwright/test';

const port = 4317;

export default defineConfig({
  testDir: 'tests',
  // Decision API calls can take a few seconds; give tests room.
  timeout: 60_000,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL: `http://localhost:${port}/` },
  webServer: {
    command: 'node server.mjs',
    url: `http://localhost:${port}/`,
    env: { PORT: String(port) },
    reuseExistingServer: !process.env.CI,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
