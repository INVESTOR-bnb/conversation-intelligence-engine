// The daily health check: scheduled and manual only, read-only, no secret, no environment, no deploy.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const F = readFileSync(fileURLToPath(new URL('../../../.github/workflows/health-check.yml', import.meta.url)), 'utf8');

test('daily health check: schedule + manual only, read-only, no secret, no environment, runs only the auth probe', () => {
  expect(F).toMatch(/^on:\n {2}schedule:\n {4}- cron: '17 6 \* \* \*'.*\n {2}workflow_dispatch:\n/m);
  expect(F).not.toMatch(/^\s+(push|pull_request|pull_request_target|workflow_run|workflow_call|repository_dispatch|issue_comment):/m);
  expect(F).toMatch(/^permissions:\n {2}contents: read$/m);
  expect(F).not.toMatch(/secrets\.|environment:|:\s*write\b|uses:|wrangler|supabase functions|paid-staging|GITHUB_TOKEN/);
  expect(F).toContain("if: github.repository == 'INVESTOR-bnb/conversation-intelligence-engine'");
  expect([...F.matchAll(/^\s+run: (?!\|)(.*)$/gm)].map((m) => m[1])).toEqual(['node supabase/scripts/auth-probe.mjs']);
});
