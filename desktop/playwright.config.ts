import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const playwrightOutputDir =
  process.platform === 'win32'
    ? join(tmpdir(), 'inchwise_m3_3_playwright_results')
    : '/tmp/inchwise_m3_3_playwright_results';

export default defineConfig({
  testDir: './e2e',
  outputDir: playwrightOutputDir,
  preserveOutput: 'failures-only',
  fullyParallel: false,
  workers: 1,
  // The first test pays for Vite's cold dependency optimization (rolldown rewrites
  // the whole dep graph on the first module request), which alone can exceed 30s on
  // Windows. Playwright's webServer `url` poll only proves the HTML is served, not
  // that the module graph is warm, so the old 30s budget failed the first test of
  // every cold run regardless of app behaviour.
  timeout: 60_000,
  expect: {
    timeout: 8_000,
  },
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:1420',
    viewport: { width: 1280, height: 820 },
    trace: 'retain-on-failure',
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? {
          launchOptions: {
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
          },
        }
      : {}),
  },
  webServer: {
    command: 'npm run dev -- --port 1420 --strictPort',
    url: 'http://localhost:1420',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
