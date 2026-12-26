import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

// Chromium already visits these cases in the regular desktop and mobile suites.
// Use separate owner fixtures for each engine. In a static build WebKit bypasses
// Playwright's provider and cursor mocks when the app shell owns the request.
export default defineConfig({
  ...base,
  timeout: 65000,
  testMatch: [
    'personal-studio.spec.ts',
    'knowledge-studio.spec.ts',
    'planner-studio.spec.ts',
    'studio-routing.spec.ts',
    'studio-layout.spec.ts',
    'mini-apps.spec.ts',
    'offline-notes.spec.ts',
    'to-doo-reminders.spec.ts',
    'to-doo-mobile-lists.spec.ts',
    'to-doo-list-menu-lifecycle.spec.ts',
  ],
  outputDir: 'test-results/studio',
  projects: [
    { name: 'firefox', use: { ...devices['Desktop Firefox'], browserName: 'firefox' } },
    {
      name: 'webkit',
      use: { ...devices['iPhone 13'], browserName: 'webkit', serviceWorkers: 'block' },
    },
  ],
});
