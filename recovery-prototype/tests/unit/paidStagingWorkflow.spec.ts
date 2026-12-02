// The paid-staging jobs of the "Deploy recovery prototype" GitHub Actions workflow (they live in
// that already-registered workflow so they can be started manually from the development branch):
// what they may and may not do, and that the frontend job is unchanged by them.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILE = readFileSync(fileURLToPath(new URL('../../../.github/workflows/deploy-recovery-prototype.yml', import.meta.url)), 'utf8');
const section = (from: string, to?: string) => FILE.slice(FILE.indexOf(from), to ? FILE.indexOf(to) : undefined);
const FRONTEND = section('\n  deploy:\n', '\n  # ------------------------------------------------------------------ paid staging');
const PAID = section('\n  # ------------------------------------------------------------------ paid staging');
const GATE = section('\n  paid-gate:\n', '\n  paid-staging:\n');
const JOB = section('\n  paid-staging:\n');
const noComments = (t: string) => t.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');

/** Every shell command in a section (single-line `run:` and `run: |` blocks). */
function runBlocks(text: string): string[] {
  const lines = text.split('\n');
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s+)run: (.*)$/.exec(lines[i]);
    if (!m) continue;
    if (m[2] !== '|' && m[2] !== '>') { blocks.push(m[2]); continue; }
    const body: string[] = [];
    for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || lines[j].search(/\S/) > m[1].length); j++) body.push(lines[j]);
    blocks.push(body.join('\n'));
  }
  return blocks;
}
const ifOf = (job: string) => /\n {4}if: >-\n((?: {6}.*\n)+)/.exec(job)?.[1].replace(/\s+/g, ' ').trim() ?? '';

test('manual only: no push, pull request, fork, schedule or other trigger; read-only repository permissions everywhere', () => {
  expect(FILE).toMatch(/^on:\n {2}workflow_dispatch:\n/m);
  expect(FILE).not.toMatch(/^\s+(push|pull_request|pull_request_target|schedule|workflow_run|workflow_call|repository_dispatch|issue_comment):/m);
  expect(FILE).toMatch(/^permissions:\n {2}contents: read$/m);
  expect(FILE).not.toMatch(/:\s*write\b/);
  for (const job of [GATE, JOB]) expect(job).toMatch(/\n {4}permissions:\n {6}contents: read\n/);
  expect(FILE).toContain('options: [frontend, frontend-check, auth-probe, paid-readiness, paid-activate, paid-deactivate, paid-deactivate-and-remove-key, paid-diagnose, paid-function-deploy, paid-vision-capability, paid-vision-benchmark, paid-vision-validation, paid-stage3a-preflight, paid-stage3a-deploy, paid-stage3a-deploy-resume, paid-stage3a-smoke, paid-stage3a-token-diagnose]');
  expect(FILE).toMatch(/expected_sha:\n {8}description: [^\n]+\n {8}type: string\n/);
});

test('only this repository, this branch and a manual dispatch; the secret job needs the gate and the exact SHA', () => {
  for (const job of [GATE, JOB]) {
    const cond = ifOf(job);
    expect(cond).toContain("github.repository == 'INVESTOR-bnb/conversation-intelligence-engine'");
    expect(cond).toContain("github.event_name == 'workflow_dispatch'");
    expect(cond).toContain("github.ref == 'refs/heads/claude/revenue-recovery-engine-stage-1-8xg8vf'");
    expect(cond).toContain("startsWith(inputs.target, 'paid-')");
  }
  expect(JOB).toMatch(/\n {4}needs: paid-gate\n/);
  expect(ifOf(JOB)).toContain('github.sha == inputs.expected_sha');
  expect(ifOf(JOB)).toContain("needs.paid-gate.result == 'success'");
  expect(GATE).toContain('run: node supabase/scripts/paid-staging-gate.mjs');
});

test('the gate job has no environment and no secret; secrets exist only in the paid job, in exactly three steps, as environment variables', () => {
  expect(GATE).not.toMatch(/environment:|secrets\./);
  expect(JOB).toMatch(/\n {4}environment: staging-paid\n/);
  const secretLines = noComments(PAID).split('\n').filter((l) => l.includes('secrets.'));
  expect(secretLines.map((l) => l.trim())).toEqual([
    "HAS_SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN != '' }}",
    "HAS_KIMI_API_KEY: ${{ secrets.KIMI_API_KEY != '' }}",
    "HAS_SUPABASE_DEPLOY_TOKEN: ${{ secrets.SUPABASE_DEPLOY_TOKEN != '' }}", // presence only (Stage 3A deployment window)
    "HAS_SMOKE_ACCOUNTS: ${{ secrets.SMOKE_CLIENT_A_EMAIL != '' && secrets.SMOKE_CLIENT_A_PASSWORD != '' && secrets.SMOKE_FOUNDER_EMAIL != '' && secrets.SMOKE_FOUNDER_PASSWORD != '' }}", // presence only (business B optional)
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}', // snapshot before a code-only deploy (read-only)
    'SUPABASE_FUNCTIONS_TOKEN: ${{ secrets.SUPABASE_DEPLOY_TOKEN }}', //  … function and settings-list READS (temporary token)
    'KIMI_API_KEY: ${{ secrets.KIMI_API_KEY }}', //                   compared by digest only
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_DEPLOY_TOKEN || secrets.SUPABASE_ACCESS_TOKEN }}', // the code-only deploy (Stage 3B: the temporary deploy token when present)
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_DEPLOY_TOKEN }}', // Stage 3C: the analysis-worker deploy (temporary token only)
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}', // no analysis in progress before the vision harness (read-only)
    'KIMI_API_KEY: ${{ secrets.KIMI_API_KEY }}', //                   vision harness: the Kimi key only, no Supabase token
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}', // analyses started during the vision harness (read-only)
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}', // Stage 3A deployment: every check (read-only)
    'SUPABASE_DEPLOY_TOKEN: ${{ secrets.SUPABASE_DEPLOY_TOKEN }}', //  … the writes and function deployments (temporary token)
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}', // Stage 3A token diagnostic (read-only: GET and select 1)
    'SUPABASE_DEPLOY_TOKEN: ${{ secrets.SUPABASE_DEPLOY_TOKEN }}',
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}', // Stage 3A failure step: re-confirm spending off (read-only)
    'SUPABASE_DEPLOY_TOKEN: ${{ secrets.SUPABASE_DEPLOY_TOKEN }}', //  … and switch it off again if needed
    'RRE_PUBLISHABLE_KEY: ${{ secrets.VITE_SUPABASE_PUBLISHABLE_KEY }}', // Stage 3A smoke: the PUBLIC key, three synthetic accounts
    'SMOKE_CLIENT_A_EMAIL: ${{ secrets.SMOKE_CLIENT_A_EMAIL }}',
    'SMOKE_CLIENT_A_PASSWORD: ${{ secrets.SMOKE_CLIENT_A_PASSWORD }}',
    'SMOKE_CLIENT_B_EMAIL: ${{ secrets.SMOKE_CLIENT_B_EMAIL }}',
    'SMOKE_CLIENT_B_PASSWORD: ${{ secrets.SMOKE_CLIENT_B_PASSWORD }}',
    'SMOKE_FOUNDER_EMAIL: ${{ secrets.SMOKE_FOUNDER_EMAIL }}',
    'SMOKE_FOUNDER_PASSWORD: ${{ secrets.SMOKE_FOUNDER_PASSWORD }}',
    'SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}',
    "SUPABASE_FUNCTIONS_TOKEN: ${{ inputs.target == 'paid-function-deploy' && secrets.SUPABASE_DEPLOY_TOKEN || '' }}", // function-verify only
    'KIMI_API_KEY: ${{ secrets.KIMI_API_KEY }}',
  ]);
  expect(FRONTEND).not.toMatch(/SUPABASE_ACCESS_TOKEN|KIMI_API_KEY/);
});

test('the only action in the paid jobs is the GitHub artifact upload for the vision checkpoints, pinned to a full commit SHA', () => {
  const uses = [...PAID.matchAll(/^\s+(?:- )?uses: (\S+)/gm)].map((m) => m[1]);
  expect(uses).toEqual(['actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9']);
  for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
});

test('checkout persists no credential and fetches only the authorised branch, at exactly expected_sha', () => {
  const runs = runBlocks(PAID).join('\n');
  expect(runs.match(/git fetch -q --no-tags origin "\+refs\/heads\/\$BRANCH:refs\/remotes\/origin\/\$BRANCH"/g)).toHaveLength(2);
  expect(runs.match(/git checkout -q -B "\$BRANCH" "\$EXPECTED_SHA"/g)).toHaveLength(2);
  expect(runs).not.toMatch(/extraheader|credential|x-access-token|GITHUB_TOKEN|git config/);
  expect(PAID).not.toMatch(/persist-credentials: true|actions\/checkout/);
  expect(runs).toContain('[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]] && [ "$EXPECTED_SHA" = "$GITHUB_SHA" ]');
});

test('one paid-staging operation at a time, never cancelled once started; timeouts on both jobs', () => {
  expect(JOB).toMatch(/\n {4}concurrency:\n {6}group: paid-staging-supabase-aqwdwswpmbnzmkvyuqil\n {6}cancel-in-progress: false\n/);
  expect(FILE.match(/group: paid-staging-supabase-aqwdwswpmbnzmkvyuqil/g)).toHaveLength(1);
  expect(GATE).toMatch(/\n {4}timeout-minutes: 15\n/);
  expect(JOB).toMatch(/\n {4}timeout-minutes: 45 /);
  expect(FRONTEND).toMatch(/\n {4}concurrency:\n {6}group: cloudflare-pages-revenue-recovery-v0\n {6}cancel-in-progress: false\n/);
});

test('no input or secret is interpolated into a shell command; the target maps through a fixed list', () => {
  const runs = runBlocks(PAID);
  expect(runs.length).toBeGreaterThanOrEqual(8);
  for (const r of runs) expect(r, r).not.toMatch(/\$\{\{/);
  const last = runs[runs.length - 1];
  expect(last).toMatch(/case "\$TARGET" in\n\s+paid-readiness\) action=readiness ;;\n\s+paid-activate\) action=activate ;;\n\s+paid-deactivate\) action=deactivate ;;\n\s+paid-deactivate-and-remove-key\) action=deactivate-and-remove-key ;;\n\s+paid-diagnose\) action=diagnose ;;\n\s+paid-function-deploy\) action=function-verify ;;\n\s+paid-stage3a-preflight\) action=stage3a-preflight ;;\n\s+\*\) echo "::error::unknown target"; exit 1 ;;\n\s+esac\n\s+node supabase\/scripts\/paid-staging\.mjs "\$action"/);
});

test('no tracing, no artifact, no cache, no install scripts in the gate, and no install at all in the secret job', () => {
  expect(PAID).not.toMatch(/set -x|set -o xtrace|ACTIONS_STEP_DEBUG|actions\/cache|cache:|printenv|env \|/);
  // the one artifact: vision checkpoints only, from the runner's temp directory, never the workspace or secrets
  expect(PAID.match(/upload-artifact/g)).toHaveLength(1);
  const art = JOB.split('\n      - name: ').find((x) => x.startsWith('Keep the vision checkpoints'))!;
  expect(art).toContain("if: always() && startsWith(inputs.target, 'paid-vision-')");
  expect(art).toContain('path: ${{ runner.temp }}/rre-vision-checkpoints.jsonl');
  expect(art).not.toMatch(/secrets\.|KIMI|SUPABASE/);
  expect(GATE).toContain('npm ci --no-audit --no-fund --ignore-scripts');
  expect(JOB).not.toMatch(/npm ci|npm install|npx playwright/);
});

test('the paid job deploys code without touching the provider, configures Kimi through the tool, and never starts an analysis', () => {
  const code = noComments(PAID);
  expect(code).toContain('run: bash supabase/scripts/deploy-analyze-case-2a6d.sh\n');
  expect(code).not.toMatch(/--set-fake|--rollback|ANALYSIS_PROVIDER=fake|ALLOW_FAKE_PROVIDER/);
  expect(code).not.toMatch(/paid-pipeline-e2e|fake-pipeline-e2e|functions\/v1|analyze-case-live-check|moonshot/i);
});

test('the frontend job runs for target frontend, or for the Stage 3A deployment only after its backend succeeded; it carries no Supabase or Kimi secret', () => {
  expect(FRONTEND).toContain("&& github.ref == 'refs/heads/claude/revenue-recovery-engine-stage-1-8xg8vf'");
  expect(FRONTEND).toContain("&& (inputs.target == 'frontend' || inputs.target == ''\n          || (startsWith(inputs.target, 'paid-stage3a-deploy') && needs.paid-staging.result == 'success'))");
  expect(FRONTEND).not.toMatch(/environment:|deploy-analyze-case|secrets\.SUPABASE_ACCESS_TOKEN|secrets\.SUPABASE_DEPLOY_TOKEN|secrets\.KIMI/);
  expect(FRONTEND).toContain('npx --yes wrangler@4.141.0 pages deploy dist');
});

test('frontend-check runs the frontend tests and build only: no secret, no environment, no deploy', () => {
  const CHECK = section('\n  frontend-check:\n', '\n  # ------------------------------------------------------------------ auth probe');
  expect(ifOf(CHECK)).toContain("inputs.target == 'frontend-check'");
  expect(ifOf(CHECK)).toContain("github.ref == 'refs/heads/claude/revenue-recovery-engine-stage-1-8xg8vf'");
  expect(CHECK).toMatch(/\n {4}permissions:\n {6}contents: read\n/);
  expect(CHECK).not.toMatch(/secrets\.|vars\.|environment:|wrangler|pages deploy|CLOUDFLARE|deploy-analyze-case/);
  expect(runBlocks(CHECK)).toEqual(['npm ci --no-audit --no-fund', 'npm run test:unit', 'npx playwright install --with-deps chromium',
    'npm run test:e2e', 'npm run test:live', 'npm run build']);
  // the deploy job runs the same test commands
  for (const cmd of ['npm run test:unit', 'npm run test:e2e', 'npm run test:live', 'npm run build']) expect(FRONTEND.split('\n  frontend-check:\n')[0]).toContain(`run: ${cmd}`);
});

test('paid-function-deploy is code-only: read-only snapshot, the plain deploy script, read-only verification; no settings, spending or case change', () => {
  const steps = JOB.split('\n      - name: ').slice(1);
  const names = steps.map((s) => s.split('\n')[0]);
  const i = names.indexOf('Snapshot before the code-only deploy (read-only)');
  const d = names.indexOf('Deploy analyze-case code (provider settings untouched)');
  expect(i).toBeGreaterThan(-1);
  expect(d).toBe(i + 1); // snapshot immediately before the deploy
  expect(steps[i]).toContain("if: inputs.target == 'paid-function-deploy'");
  expect(steps[i]).toContain('run: node supabase/scripts/paid-staging.mjs snapshot');
  expect(steps[d]).toContain("if: inputs.target == 'paid-activate' || inputs.target == 'paid-function-deploy'");
  expect(steps[d]).toContain('run: bash supabase/scripts/deploy-analyze-case-2a6d.sh\n');
  expect(steps[d]).not.toMatch(/--set-fake|--rollback/);
  expect(JOB).toContain('paid-function-deploy) action=function-verify ;;');
  // Stage 3C: the analysis worker is deployed right after analyze-case, by its own script (JWT check OFF for it only)
  const w = names.indexOf('Deploy analysis-worker code (Stage 3C; token-gated, settings untouched)');
  expect(w).toBe(d + 1);
  expect(steps[w]).toContain("if: inputs.target == 'paid-function-deploy'");
  expect(steps[w]).toContain('run: bash supabase/scripts/deploy-analysis-worker.sh\n');
  expect(steps[w]).not.toContain('KIMI_API_KEY');
  // run #103: the standing token has no Edge Functions read, so the snapshot and the verification read the function and
  // the settings list with the temporary deploy token (GET only; database checks keep the standing token); the target
  // refuses at the presence check when that token is absent
  expect(steps[i]).toContain('SUPABASE_FUNCTIONS_TOKEN: ${{ secrets.SUPABASE_DEPLOY_TOKEN }}');
  expect(steps[i]).toContain('SUPABASE_ACCESS_TOKEN: ${{ secrets.SUPABASE_ACCESS_TOKEN }}');
  expect(JOB).toMatch(/elif \[ "\$TARGET" = paid-function-deploy \]; then\n\s+\[ "\$HAS_SUPABASE_DEPLOY_TOKEN" = "true" \] \|\| \{ echo "::error::Missing the temporary secret SUPABASE_DEPLOY_TOKEN/);
});

test('paid-vision-* targets run only the isolated harness: Kimi key only, synthetic screenshots, the main action skipped', () => {
  const steps = JOB.split('\n      - name: ').slice(1);
  const v = steps.find((x) => x.startsWith('Run the Kimi vision harness'))!;
  expect(v).toContain("if: startsWith(inputs.target, 'paid-vision-')");
  expect(v).toContain('KIMI_API_KEY: ${{ secrets.KIMI_API_KEY }}');
  expect(v).not.toMatch(/SUPABASE_ACCESS_TOKEN|deploy-analyze-case|paid-staging\.mjs/);
  expect(v).toContain('GITHUB_TOKEN: ${{ github.token }}'); // read-only (actions: read) for the one-time guard
  expect(v).toContain('RRE_CHECKPOINT_FILE: ${{ runner.temp }}/rre-vision-checkpoints.jsonl');
  expect(v).toContain('timeout-minutes: 40');
  const before = JOB.split('\n      - name: ').find((x) => x.startsWith('No psychological analysis in progress'))!;
  expect(before).toContain('run: node supabase/scripts/paid-staging.mjs analysis-quiet-check before');
  expect(before).not.toContain('KIMI_API_KEY');
  const after = JOB.split('\n      - name: ').find((x) => x.startsWith('Analyses started during the benchmark'))!;
  expect(after).toContain("if: always() && startsWith(inputs.target, 'paid-vision-')");
  expect(after).toContain('run: node supabase/scripts/paid-staging.mjs analysis-quiet-check after');
  expect(after).not.toContain('KIMI_API_KEY');
  expect(JOB).toMatch(/\n {4}permissions:\n {6}contents: read\n {6}actions: read /);
  expect(v).toMatch(/paid-vision-capability\) mode=capability ;;\n\s+paid-vision-benchmark\) mode=benchmark ;;\n\s+paid-vision-validation\) node validation\/real-android-v1\/run-validation\.mjs; exit \$\? ;;\n\s+\*\) echo "::error::unknown target"; exit 1 ;;/);
  expect(v).toContain('node benchmarks/screenshot-extraction/kimi-harness.mjs "$mode"');
  const main = steps.find((x) => x.startsWith('Run the chosen paid-staging action'))!;
  expect(main).toContain("if: ${{ !startsWith(inputs.target, 'paid-vision-') && !startsWith(inputs.target, 'paid-stage3a-deploy') && inputs.target != 'paid-stage3a-smoke' && inputs.target != 'paid-stage3a-token-diagnose' }}");
  expect(GATE).toContain('tests/unit/kimiVisionHarness.spec.ts tests/unit/screenshotBenchmark.spec.ts tests/unit/syntheticFixtures.spec.ts tests/unit/fixtureValidation.spec.ts tests/unit/stage3aDeployAutomation.spec.ts tests/unit/emergencyStop.spec.ts');
});
