// Stage 3A (architect requirement E): the database CI workflow can never reach a paid provider or the live project.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const wf = readFileSync(new URL('../../../.github/workflows/offline-database-tests.yml', import.meta.url), 'utf8');

test('offline database CI: no secrets, no environment, read-only token, nothing deployed', () => {
  expect(wf).not.toMatch(/secrets\./);
  expect(wf).not.toMatch(/^\s*environment:/m);
  expect(wf).toMatch(/permissions:\s*\n\s*contents: read/);
  expect(wf).toContain('persist-credentials: false');
  expect(wf).not.toMatch(/wrangler|supabase functions deploy|paid-staging|db push/i);
  expect(wf).toContain('run: npm run test:db');
});

test('offline database CI: the paid providers and the staging project resolve to 127.0.0.1 on the runner', () => {
  for (const h of ['api.moonshot.ai', 'api.anthropic.com', 'aqwdwswpmbnzmkvyuqil.supabase.co', 'api.supabase.com']) expect(wf).toContain(h);
  expect(wf).toContain('echo "127.0.0.1 $h" | sudo tee -a /etc/hosts');
  expect(wf).toMatch(/refusing"; exit 1/);
});

test('the test:db chain includes the Stage 3A rehearsal and the generated deploy-file check', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  expect(pkg.scripts['test:db']).toContain('bash supabase/scripts/test-deploy-3a.sh');
  expect(pkg.scripts['test:db']).toContain('bash supabase/scripts/build-deploy-3a.sh --check');
  expect(pkg.scripts['test:db']).toContain('test-pipeline-db.sh && INSTALL=deploy bash supabase/scripts/test-pipeline-db.sh');
});
