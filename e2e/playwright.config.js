import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.E2E_PORT || '4000';
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './tests',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    // the service worker would answer some requests itself, so keep it out of the way
    serviceWorkers: 'block',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // the real server with an in-memory database, bowling a ball about every 0.4 s
  webServer: {
    command: 'node server/src/index.js',
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    env: { PORT, PGLITE_DIR: 'memory', BALL_INTERVAL_MS: '400', DATABASE_URL: '', REDIS_URL: '', LLM_BASE_URL: '' },
  },
});
