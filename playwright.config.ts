import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'test/browser',
  // Playwright empties its outputDir on every run; keep it away from our result JSONs.
  outputDir: 'test-results/playwright',
  timeout: 300_000,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4173' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm exec vite --config test/browser/vite.config.ts',
    url: 'http://localhost:4173/test/browser/index.html',
    reuseExistingServer: !process.env.CI,
  },
});
