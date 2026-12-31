import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  testDir: '.',
  testMatch: 'product-focus.spec.mjs',
  timeout: 240_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: 'list',
  forbidOnly: true,
  use: {
    baseURL: 'http://localhost:3000',
    browserName: 'chromium',
    navigationTimeout: 90_000,
    actionTimeout: 30_000,
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
    screenshot: 'off',
    trace: 'off',
    video: 'off',
  },
  webServer: {
    command: 'pnpm dev --hostname 127.0.0.1',
    cwd: fileURLToPath(new URL('../../../candidate-app/', import.meta.url)),
    url: 'http://localhost:3000/admin/login',
    reuseExistingServer: false,
    timeout: 180_000,
  },
})
