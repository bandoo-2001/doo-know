import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

// Opt in to the additional engines without changing the default Chromium suite.
export default defineConfig({
  ...base,
  testMatch: [
    'to-doo-form-compatibility.spec.ts',
    'to-doo-forms.spec.ts',
    'to-doo-responsive-date-panels.spec.ts',
    'to-doo-common-control-details.spec.ts',
    'to-doo-list-multi-select.spec.ts',
    'to-doo-capture-selector-surfaces.spec.ts',
    'to-doo-capture-task-footer.spec.ts',
    'to-doo-create-task-details.spec.ts',
  ],
  outputDir: 'test-results/to-doo-forms',
  projects: [
    ...(base.projects ?? []),
    { name: 'webkit', use: { ...devices['iPhone 13'], browserName: 'webkit' } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], browserName: 'firefox' } },
  ],
});
