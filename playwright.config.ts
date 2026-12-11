// The Playwright and axe suite (SPEC §5.4). It runs only in compose.test.yaml's e2e service
// (`npm run e2e`), in the official Playwright image, against the test stack's Caddy. Caddy's
// local CA isn't trusted in that container, so certificate errors are ignored; nothing else is.
import { defineConfig } from '@playwright/test';

const SITE_ORIGIN = process.env.SITE_ORIGIN;
if (!SITE_ORIGIN) throw new Error('SITE_ORIGIN: must be set; run the suite with npm run e2e');

export default defineConfig({
  testDir: 'e2e',
  // The checkout is mounted read-only, so anything Playwright writes goes to the container's /tmp.
  outputDir: '/tmp/playwright-results',
  forbidOnly: true,
  retries: 0,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    baseURL: SITE_ORIGIN,
    ignoreHTTPSErrors: true,
  },
  // Every test runs at a phone's viewport and a laptop's.
  projects: [
    { name: 'phone', use: { viewport: { width: 390, height: 844 } } },
    { name: 'laptop', use: { viewport: { width: 1280, height: 800 } } },
  ],
});
