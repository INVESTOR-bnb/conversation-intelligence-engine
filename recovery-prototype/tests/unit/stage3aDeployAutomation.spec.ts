// Stage 3A controlled deployment: static safety properties of the workflow, the reviewed configuration and the
// orchestrator. The behaviour (gates, every failure boundary, data preservation) is rehearsed against a real database
// in tests/pipeline/stage3aDeploy.spec.ts (supabase/scripts/test-deploy-automation-3a.sh).
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
// @ts-expect-error plain ES module without type declarations
import { FUNCTIONS, loadConfig, RECOVERY, STEPS, staticGates } from '../../supabase/scripts/stage3a-deploy.mjs';

const WF = readFileSync(new URL('../../../.github/workflows/deploy-recovery-prototype.yml', import.meta.url), 'utf8');
const app = (p: string) => new URL(`../../${p}`, import.meta.url);
const sha = (p: string) => createHash('sha256').update(readFileSync(app(p))).digest('hex');
const steps = WF.split('\n      - name: ');

test('the committed configuration pins the reviewed files, the four functions and staging; it refuses while no business is approved', () => {
  const cfg = loadConfig();
  expect(cfg.project_ref).toBe('aqwdwswpmbnzmkvyuqil');
  expect(cfg.deploy_sql_sha256).toBe(sha(cfg.deploy_sql)); // update the config when the deploy file changes (a reviewed change)
  expect(cfg.verify_sql_sha256).toBe(sha(cfg.verify_sql));
  expect(cfg.functions).toEqual(['analyze-case', 'extract-screenshots', 'screenshot-view', 'rebuild-transcript']);
  expect(FUNCTIONS).toEqual(cfg.functions);
  expect(cfg.synthetic_business_id).toBeNull(); // named by the founder and the architect in a separate reviewed commit
  const env = { SUPABASE_ACCESS_TOKEN: `sbp_${'a'.repeat(30)}`, SUPABASE_DEPLOY_TOKEN: `sbp_${'b'.repeat(30)}`, GITHUB_SHA: 'x', EXPECTED_SHA: 'x' };
  expect(staticGates(cfg, env).join('; ')).toContain('no approved synthetic test business');
  expect(staticGates({ ...cfg, synthetic_business_id: '86220887-85e6-44cf-857e-e2fcd5cee525', synthetic_business_name: 'Synthetic Autos A' },
    { ...env, SUPABASE_DEPLOY_TOKEN: env.SUPABASE_ACCESS_TOKEN }).join('; ')).toContain('SEPARATE token');
});

test('every step has an exact recovery procedure; nothing in it rolls back or deletes automatically', () => {
  expect(STEPS).toEqual(['gates', 'quiet-start', 'spending-off', 'quiet-before-migration', 'fingerprint-before', 'migrate', 'verify',
    'fn:analyze-case', 'fn:extract-screenshots', 'fn:screenshot-view', 'fn:rebuild-transcript', 'classify', 'fingerprint-after', 'final-state']);
  for (const s of STEPS) expect(RECOVERY[s], s).toBeTruthy();
  const src = readFileSync(app('supabase/scripts/stage3a-deploy.mjs'), 'utf8');
  expect(src).not.toMatch(/stage3a_rollback\.sql['"`]\s*\)/); // the rollback file is named in the recovery text only, never executed
  expect(src).not.toMatch(/\b(drop|truncate)\s+(table|schema|function)/i);
  for (const f of ['stage3a_spending_off.sql', 'stage3a_classify.sql']) {
    const sql = readFileSync(app(`supabase/deploy/${f}`), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(sql, f).not.toMatch(/\b(delete|drop|truncate|grant|revoke)\b/i);
    expect(sql, f).not.toMatch(/enabled\s*=\s*true/i);
  }
});

test('workflow: the temporary deployment token reaches only the two deployment steps; no provider key is given to them', () => {
  const withDeployToken = steps.filter((x) => x.includes('secrets.SUPABASE_DEPLOY_TOKEN }}'));
  expect(withDeployToken.map((x) => x.split('\n')[0])).toEqual(['Stage 3A controlled deployment (stops at the first failed gate)',
    'Stage 3A deployment stopped — keep spending off and show the recovery procedure']);
  for (const x of withDeployToken) expect(x).not.toContain('KIMI_API_KEY');
  const run = withDeployToken[0];
  expect(run).toContain("if: inputs.target == 'paid-stage3a-deploy' || inputs.target == 'paid-stage3a-deploy-resume'");
  expect(run).toContain('EXPECTED_SHA: ${{ inputs.expected_sha }}');
  expect(run).toContain('node supabase/scripts/stage3a-deploy.mjs resume; else node supabase/scripts/stage3a-deploy.mjs run; fi');
  expect(withDeployToken[1]).toContain("if: failure() && (inputs.target == 'paid-stage3a-deploy' || inputs.target == 'paid-stage3a-deploy-resume')");
  const chosen = steps.find((x) => x.startsWith('Run the chosen paid-staging action'))!;
  expect(chosen).toContain("!startsWith(inputs.target, 'paid-stage3a-deploy')");
});

test('workflow: the frontend is released for the Stage 3A target only after the backend job succeeded in the same run', () => {
  const deploy = WF.slice(WF.indexOf('\n  deploy:\n'), WF.indexOf('\n  frontend-check:\n'));
  expect(deploy).toContain('needs: [paid-staging]');
  expect(deploy).toContain("(startsWith(inputs.target, 'paid-stage3a-deploy') && needs.paid-staging.result == 'success')");
  expect(deploy).toContain('!cancelled()');
  expect(deploy).toContain("inputs.target == 'frontend' || inputs.target == ''"); // ordinary frontend deploys are unchanged
});
