import { defineConfig, devices } from '@playwright/test';
/** Isolated rendered UI regression: fictional data, no auth cookies, no live API or QA writes.
 * Real-backend E2E remains in playwright.config.ts. */
export default defineConfig({
  testDir: './ui-regression', workers: 1, fullyParallel: false, retries: 0,
  timeout: 60_000, expect: { timeout: 15_000 }, reporter: 'list',
  use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:3137', viewport:{width:1440,height:1000}, screenshot:'only-on-failure' },
  webServer: { command: 'npm run dev -- --hostname 127.0.0.1 --port 3137', url:'http://127.0.0.1:3137', timeout:120_000, reuseExistingServer:false, env:{NEXT_PUBLIC_API_BASE_URL:'http://127.0.0.1:3138/api/v1'} },
});
