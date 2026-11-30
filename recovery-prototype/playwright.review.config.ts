import { defineConfig } from '@playwright/test';

// Stage 3A final hardening — the REAL built app on a phone-sized viewport, against the REAL local database:
// every Supabase request of the page is routed (Playwright interception) to tests/pipeline/fakeSupabase.ts, which runs
// it in PostgreSQL as the signed-in user (RLS, grants and the transcript rules decide), and Edge Function calls are
// served by the real handlers. Run through supabase/scripts/test-pipeline-db.sh (it starts the local database).
// No network, no provider, synthetic data only.
export const REVIEW_SUPABASE_URL = 'https://review-local.supabase.co';
const PORT = 4183;

export default defineConfig({
  testDir: './tests/review',
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  timeout: 120_000,
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npx vite build --outDir dist-review --emptyOutDir && npx vite preview --outDir dist-review --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
    timeout: 180_000,
    // the fake Supabase's publishable key (tests/pipeline/fakeSupabase.ts PUBLISHABLE); synthetic, test only
    env: { VITE_SUPABASE_URL: REVIEW_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_TESTONLY_local_fake_key_1234' },
  },
});
