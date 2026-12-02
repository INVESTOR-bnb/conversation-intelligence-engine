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
  // architect decision 2026-12-01: Synthetic Autos A rejected; a fresh, isolated, EMPTY sandbox with a fixed id
  expect(cfg.synthetic_business_id).toBe('092aa6fe-bcf5-4947-91bd-ab0a4cc08557');
  expect(cfg.synthetic_business_name).toBe('RRE Stage 3A Sandbox');
  expect(cfg.synthetic_business_id).not.toBe('86220887-85e6-44cf-857e-e2fcd5cee525');
  expect(cfg.provision_sql_sha256).toBe(sha(cfg.provision_sql));
  const env = { SUPABASE_ACCESS_TOKEN: `sbp_${'a'.repeat(30)}`, SUPABASE_DEPLOY_TOKEN: `sbp_${'b'.repeat(30)}`, GITHUB_SHA: 'x', EXPECTED_SHA: 'x', SANDBOX_MEMBER_USER_ID: '00000000-0000-4000-8000-0000000005a5' };
  const N = 'RRE Stage 3A Sandbox';
  expect(staticGates(cfg, env).join('; ')).toContain('has not confirmed the approved synthetic business'); // the founder's typed confirmation is required
  expect(staticGates(cfg, { ...env, CONFIRM_SYNTHETIC_BUSINESS: 'rre stage 3a sandbox' }).join('; ')).toContain('has not confirmed'); // exact name only
  expect(staticGates(cfg, { ...env, CONFIRM_SYNTHETIC_BUSINESS: N, SANDBOX_MEMBER_USER_ID: '' }).join('; ')).toContain('sandbox member account is not given');
  expect(staticGates({ ...cfg, synthetic_business_id: null }, { ...env, CONFIRM_SYNTHETIC_BUSINESS: N }).join('; ')).toContain('no approved synthetic test business');
  expect(staticGates(cfg, { ...env, CONFIRM_SYNTHETIC_BUSINESS: N, SUPABASE_DEPLOY_TOKEN: env.SUPABASE_ACCESS_TOKEN }).join('; ')).toContain('SEPARATE token');
});

test('every step has an exact recovery procedure; nothing in it rolls back or deletes automatically', () => {
  expect(STEPS).toEqual(['gates', 'quiet-start', 'spending-off', 'quiet-before-migration', 'fingerprint-before', 'migrate', 'verify',
    'fn:analyze-case', 'fn:extract-screenshots', 'fn:screenshot-view', 'fn:rebuild-transcript', 'provision', 'classify', 'fingerprint-after', 'final-state']);
  for (const s of STEPS) expect(RECOVERY[s], s).toBeTruthy();
  const src = readFileSync(app('supabase/scripts/stage3a-deploy.mjs'), 'utf8');
  expect(src).not.toMatch(/stage3a_rollback\.sql['"`]\s*\)/); // the rollback file is named in the recovery text only, never executed
  expect(src).not.toMatch(/\b(drop|truncate)\s+(table|schema|function)/i);
  for (const f of ['stage3a_spending_off.sql', 'stage3a_classify.sql', 'stage3a_provision.sql']) {
    const sql = readFileSync(app(`supabase/deploy/${f}`), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(sql, f).not.toMatch(/\b(delete|drop|truncate|grant|revoke)\b/i);
    expect(sql, f).not.toMatch(/enabled\s*=\s*true/i);
  }
});

test('workflow: the temporary deployment token reaches only the two deployment steps and the read-only diagnostic; no provider key is given to them', () => {
  const withDeployToken = steps.filter((x) => x.includes('SUPABASE_DEPLOY_TOKEN: ${{ secrets.SUPABASE_DEPLOY_TOKEN }}')); // as the deploy credential itself
  // Stage 3B: the code-only analyze-case deploy may use it (the standing token is read-only); no other step does
  // run #103: the snapshot and the verification read the function and the settings list with it, as
  // SUPABASE_FUNCTIONS_TOKEN only (the tool uses it for GET of /functions/… and /secrets, never a write or a database query)
  expect(steps.filter((x) => x.includes('secrets.SUPABASE_DEPLOY_TOKEN') && !x.includes("secrets.SUPABASE_DEPLOY_TOKEN != ''")).map((x) => x.split('\n')[0])).toEqual([
    'Snapshot before the code-only deploy (read-only)', 'Deploy analyze-case code (provider settings untouched)',
    'Deploy analysis-worker code (Stage 3C; token-gated, settings untouched)',
    'Stage 3A controlled deployment (stops at the first failed gate)', 'Stage 3A deployment token diagnostic (read-only)',
    'Stage 3A deployment stopped — keep spending off and show the recovery procedure', 'Run the chosen paid-staging action']);
  for (const name of ['Snapshot before the code-only deploy', 'Run the chosen paid-staging action']) {
    const step = steps.find((x) => x.startsWith(name))!;
    expect(step.split('\n').filter((l) => l.includes('secrets.SUPABASE_DEPLOY_TOKEN')).map((l) => l.trim().split(':')[0])).toEqual(['SUPABASE_FUNCTIONS_TOKEN']);
  }
  expect(steps.find((x) => x.startsWith('Run the chosen paid-staging action'))).toContain("SUPABASE_FUNCTIONS_TOKEN: ${{ inputs.target == 'paid-function-deploy' && secrets.SUPABASE_DEPLOY_TOKEN || '' }}");
  expect(steps.find((x) => x.startsWith('Deploy analyze-case code'))).not.toContain('KIMI_API_KEY');
  expect(withDeployToken.map((x) => x.split('\n')[0])).toEqual(['Stage 3A controlled deployment (stops at the first failed gate)',
    'Stage 3A deployment token diagnostic (read-only)', 'Stage 3A deployment stopped — keep spending off and show the recovery procedure']);
  const diag = withDeployToken[1];
  expect(diag).toContain("if: inputs.target == 'paid-stage3a-token-diagnose'");
  expect(diag).toContain('run: node supabase/scripts/stage3a-deploy.mjs diagnose-token');
  for (const x of withDeployToken) expect(x).not.toContain('KIMI_API_KEY');
  const run = withDeployToken[0];
  expect(run).toContain("if: inputs.target == 'paid-stage3a-deploy' || inputs.target == 'paid-stage3a-deploy-resume'");
  expect(run).toContain('EXPECTED_SHA: ${{ inputs.expected_sha }}');
  expect(run).toContain('CONFIRM_SYNTHETIC_BUSINESS: ${{ inputs.confirm_synthetic_business }}');
  expect(run).toContain('SANDBOX_MEMBER_USER_ID: ${{ inputs.sandbox_member_user_id }}');
  expect(run).toContain('node supabase/scripts/stage3a-deploy.mjs resume; else node supabase/scripts/stage3a-deploy.mjs run; fi');
  expect(withDeployToken[2]).toContain("if: (failure() || cancelled()) && (inputs.target == 'paid-stage3a-deploy' || inputs.target == 'paid-stage3a-deploy-resume')");
  const chosen = steps.find((x) => x.startsWith('Run the chosen paid-staging action'))!;
  expect(chosen).toContain("!startsWith(inputs.target, 'paid-stage3a-deploy')");
  const smoke = steps.find((x) => x.startsWith('Stage 3A smoke tests'))!;
  // also right after a verified deployment in the same job (success() only); the frontend needs the whole job's success
  expect(smoke).toContain("if: success() && (inputs.target == 'paid-stage3a-smoke' || startsWith(inputs.target, 'paid-stage3a-deploy'))");
  expect(smoke).not.toMatch(/SUPABASE_ACCESS_TOKEN|SUPABASE_DEPLOY_TOKEN|KIMI_API_KEY|SERVICE_ROLE|SECRET_KEY/); // public key + synthetic accounts only
  expect(steps.filter((x) => x.includes('secrets.SMOKE_FOUNDER_PASSWORD }}')).map((x) => x.split('\n')[0])).toEqual(['Stage 3A smoke tests (authenticated, zero provider cost)']);
});

test('workflow: the frontend is released for the Stage 3A target only after the backend job succeeded in the same run', () => {
  const deploy = WF.slice(WF.indexOf('\n  deploy:\n'), WF.indexOf('\n  frontend-check:\n'));
  expect(deploy).toContain('needs: [paid-staging]');
  expect(deploy).toContain("(startsWith(inputs.target, 'paid-stage3a-deploy') && needs.paid-staging.result == 'success')");
  expect(deploy).toContain('!cancelled()');
  expect(deploy).toContain("inputs.target == 'frontend' || inputs.target == ''"); // ordinary frontend deploys are unchanged
});

test('no deployment SQL can switch spending on: a partial deployment is safe even if no failure handling runs', () => {
  for (const f of ['supabase/deploy/stage3a_deploy.sql', 'supabase/deploy/stage3a_spending_off.sql', 'supabase/deploy/stage3a_classify.sql', 'supabase/deploy/stage3a_provision.sql']) {
    const code = readFileSync(app(f), 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(code, f).not.toMatch(/enabled\s*=\s*true/i);
    expect(code, f).not.toMatch(/set\s+enabled\s*=(?!\s*false)/i);
  }
  // the migration creates extraction OFF with a USD 0 allowance
  const mig = readFileSync(app('supabase/deploy/stage3a_deploy.sql'), 'utf8');
  expect(mig).toContain('enabled boolean not null default false');
  expect(mig).toContain('monthly_allowance_usd numeric(10, 4) not null default 0');
});

test('Stage 3A-1 deployment file: contains the founder-only review migration verbatim, its sha256, a preflight and a self-check; changes no spending', () => {
  const mig = readFileSync(app('supabase/migrations/20261203120000_stage3a1_founder_review.sql'), 'utf8');
  const dep = readFileSync(app('supabase/deploy/stage3a1_deploy.sql'), 'utf8');
  expect(dep).toContain(mig);
  expect(dep).toContain(createHash('sha256').update(mig).digest('hex'));
  expect(dep).toContain('DEPLOYMENT REFUSED (nothing changed): Stage 3A is not installed');
  expect(dep).toContain('DEPLOYMENT ROLLED BACK (nothing changed)');
  expect(dep.trimEnd().endsWith('-- END OF DEPLOYMENT FILE — if this line is missing, the copy is incomplete: do not run.')).toBe(true);
  const code = dep.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  expect(code).not.toMatch(/spend_config|enabled\s*=|\b(delete|truncate|drop table)\b/i);
  expect(mig).not.toMatch(/is_member\(/); // nothing in the review path is open to business members any more
});

test('Stage 3B deployment file: contains the migration verbatim with its sha256, a preflight, a self-check and the end marker; no spending change', () => {
  const mig = readFileSync(app('supabase/migrations/20261204120000_stage3b_buyer_decision_intelligence.sql'), 'utf8');
  const dep = readFileSync(app('supabase/deploy/stage3b_deploy.sql'), 'utf8');
  expect(dep).toContain(mig); // regenerated whenever the migration changes
  expect(dep.split(createHash('sha256').update(mig).digest('hex')).length - 1).toBe(2);
  for (const s of ['DEPLOYMENT REFUSED (nothing changed): Stage 3A-1 is not installed', 'DEPLOYMENT REFUSED (nothing changed): Stage 3B is already installed',
    'DEPLOYMENT REFUSED (nothing changed): an analysis is in progress (PENDING analysis, ANALYZING case, or a RESERVED/HELD reservation)',
    'DEPLOYMENT REFUSED (nothing changed): analysis spending is ON; switch it off first',
    'DEPLOYMENT REFUSED (nothing changed): screenshot extraction spending is ON; switch it off first',
    'DEPLOYMENT ROLLED BACK (nothing changed)', "v_problems := v_problems || 'existing data changed'::text"]) expect(dep).toContain(s);
  expect(dep.trimEnd().endsWith('-- END OF DEPLOYMENT FILE — if this line is missing, the copy is incomplete: do not run.')).toBe(true);
  const code = dep.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  expect(code).not.toMatch(/spend_config\s+set|enabled\s*=\s*true|\b(delete from|truncate|drop table)\b/i);
});
