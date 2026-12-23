import { defineConfig, devices } from '@playwright/test';

// La demo ya compilada (npm run demo), servida como en GitHub Pages: dentro de una subcarpeta.
const channel = process.env.PW_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome');
const base = process.env.BASE ?? '';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: '../test-results',
  fullyParallel: true,
  workers: 4,
  reporter: [['list']],
  use: { baseURL: `http://localhost:4184${base}/`, channel: channel === 'chromium' ? undefined : channel },
  projects: [
    { name: 'escritorio', use: { viewport: { width: 1366, height: 860 } } },
    { name: 'movil', use: { ...devices['Pixel 7'], channel: channel === 'chromium' ? undefined : channel } },
  ],
  webServer: { command: 'node serve.mjs', url: `http://localhost:4184${base}/`, env: { BASE: base }, reuseExistingServer: false },
});
