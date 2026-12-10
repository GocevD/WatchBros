import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests',
  workers: 1,
  timeout: 110000,
  expect: { timeout: 16000 },
  use: {
    baseURL: 'http://localhost:4173/WatchBros/',
    screenshot: 'only-on-failure',
    launchOptions: {
      args: [
        '--autoplay-policy=no-user-gesture-required',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
      ],
    },
  },
  webServer: [
    {
      command: 'npm run worker:dev -- --port 8799 --var ORIGIN:http://localhost:4173',
      port: 8799,
      reuseExistingServer: true,
      timeout: 60000,
    },
    {
      command: 'npm run test:serve',
      url: 'http://localhost:4173/WatchBros/',
      env: { VITE_SIGNAL_URL: 'ws://127.0.0.1:8799' },
      timeout: 60000,
    },
  ],
})
