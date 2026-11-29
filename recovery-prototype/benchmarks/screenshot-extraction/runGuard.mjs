// Durable one-time execution guard for paid harness requests (architect requirement 1).
//
// The repository ledger cannot stop a workflow RE-RUN, a second dispatch, or a run interrupted after paying but
// before the ledger commit. GitHub's own run history can: it is durable, written by GitHub, and not editable by the
// workflow. Before any paid request the harness writes, synchronously, to its log:
//     RRE_PAID_REQUEST mode=<mode> authorization=<id> ...
// and refuses to start if ANY earlier job of this workflow (any run, any attempt, including earlier attempts of the
// current run) either
//   * has the harness step still running (a concurrent dispatch), or
//   * has a log containing "authorization=<id>" (that authorisation was already used, even if the run then crashed),
//   * or ran the harness step but its log cannot be read (fail closed).
// It also refuses on any re-run attempt (GITHUB_RUN_ATTEMPT > 1). Any API failure refuses. A new run therefore needs a
// NEW authorisation id, added to spend-ledger.json by a reviewed commit (a deliberate founder approval).
// Needs GITHUB_TOKEN with actions:read only (read-only).
export const HARNESS_STEP = 'Run the Kimi vision harness (synthetic screenshots only)';
export const WORKFLOW_FILE = 'deploy-recovery-prototype.yml';
export const MAX_PAGES = 3;
export const marker = (mode, authorization) => `RRE_PAID_REQUEST mode=${mode} authorization=${authorization}`;

function api(base, token) {
  return async (path) => {
    const res = await fetch(`${base}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(20_000),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
    return res;
  };
}

/** Returns { ok: true, checkedRuns, checkedJobs } or { ok: false, reason }. Never throws. */
export async function checkOneTime({ mode, authorization, env = process.env, baseUrl = 'https://api.github.com' }) {
  try {
    if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(String(authorization ?? ''))) return { ok: false, reason: 'no valid authorisation id in the ledger' };
    const attempt = Number(env.GITHUB_RUN_ATTEMPT ?? '1');
    if (attempt !== 1) return { ok: false, reason: `this is re-run attempt ${attempt}; paid requests run only in attempt 1 (a re-run could repeat a paid request)` };
    const repo = env.GITHUB_REPOSITORY; const runId = Number(env.GITHUB_RUN_ID); const token = env.GITHUB_TOKEN;
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isSafeInteger(runId) || !token) return { ok: false, reason: 'GitHub run context or token missing' };
    const get = api(baseUrl, token);
    let checkedRuns = 0; let checkedJobs = 0;
    for (let page = 1; page <= MAX_PAGES + 1; page++) {
      if (page > MAX_PAGES) return { ok: false, reason: `more than ${MAX_PAGES * 100} runs to check` };
      const r = await get(`/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?per_page=100&page=${page}`);
      if (r.status !== 200) return { ok: false, reason: `could not list workflow runs (HTTP ${r.status})` };
      const runs = (await r.json())?.workflow_runs;
      if (!Array.isArray(runs)) return { ok: false, reason: 'unexpected run list' };
      for (const run of runs) {
        checkedRuns++;
        const jr = await get(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`);
        if (jr.status !== 200) return { ok: false, reason: `could not list jobs of run ${run.id} (HTTP ${jr.status})` };
        const jobs = (await jr.json())?.jobs;
        if (!Array.isArray(jobs)) return { ok: false, reason: `unexpected job list for run ${run.id}` };
        for (const job of jobs) {
          if (run.id === runId && Number(job.run_attempt ?? 1) >= attempt) continue; // this job itself
          const step = (job.steps ?? []).find((s) => s?.name === HARNESS_STEP);
          if (!step || step.status === 'queued' || step.status === 'pending' || step.conclusion === 'skipped') continue;
          checkedJobs++;
          if (step.status !== 'completed') return { ok: false, reason: `the harness is running in run ${run.id} (concurrent dispatch)` };
          const lr = await get(`/repos/${repo}/actions/jobs/${job.id}/logs`);
          let text = null;
          if (lr.status === 302 && lr.headers.get('location')) {
            const lr2 = await fetch(lr.headers.get('location'), { signal: AbortSignal.timeout(30_000) }); // no token to the log host
            if (lr2.ok) text = await lr2.text();
          } else if (lr.status === 200) text = await lr.text();
          if (text === null) return { ok: false, reason: `the harness ran in run ${run.id} but its log cannot be read (treated as used)` };
          if (text.includes(`authorization=${authorization}`)) return { ok: false, reason: `authorisation ${authorization} was already used in run ${run.id}` };
        }
      }
      if (runs.length < 100) break;
    }
    return { ok: true, checkedRuns, checkedJobs };
  } catch (e) {
    return { ok: false, reason: `guard check failed (${e?.name ?? 'error'})` };
  }
}
