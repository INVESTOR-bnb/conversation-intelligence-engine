# Stage 3D — D1 database deployment (verified) and D2 function-deployment readiness (3 Dec 2026)

## 1. D1 — verified deployment evidence (reported by the founder from the staging SQL Editor)

Deployed file: `deploy/stage3d_deploy.sql` at the frozen commit `1d6e5504f5c5a0f1cfce3dc957a1fa4f6f9d6c71`
(sha256 `e271956e00883a242f62db00280373812caa63ac5a2a7f5646154d57c50124f5`, migration `b21920d9…594c`).

- Readiness before deployment (`deploy/stage3d_readiness.sql`): **11 of 11 PASS**.
- Verification after deployment (`deploy/stage3d_verify.sql`): **10 of 10 PASS**.

Final staging integrity results, exactly as reported:

| Item | Value |
|---|---|
| analysis_spending_on | false |
| extraction_spending_on | false |
| active_paid_models | 0 |
| committed_usd | 1.6851 |
| reservation_cap | 1.0000 |
| spending_stop | 3.0000 |
| unsettled_reservations | 0 |
| active_jobs | 0 |
| pending_analyses | 0 |
| analyzing_cases | 0 |
| checkpoints | 0 |
| historical_versions | 4 |
| v4_status | COMPLETE |
| v4_fingerprint | 0433342c2ff3db1e |
| evidence_unchanged | true |
| stage3d_installed | true |
| scheduler_active | true |
| worker_enabled | true |
| held_earlier_waits | 0 |
| awaiting_review | 12 |

The 12 cases awaiting review are **not** to be approved until D3 is deployed and checked (§2a of
STAGE-3D-EVALUATION-CANDIDATE.md).

## 2. D2 — readiness assessment (offline; nothing deployed)

**1. Frozen hashes unchanged.**
- `held-out.mjs check`: "frozen: rre-7c-eval-analyst-v11+reviewer-v10; 9 files unchanged".
- The deploy, verify and rollback files are unchanged.

**2. Function code identical to the frozen commit.**
- The git tree of `recovery-prototype/supabase/functions` is `7b61c6e399ecc7e14f5e20a243ee42996cf1740d` both at
  `1d6e550` and at the branch head.
- Since the freeze, commits have added only documentation and `deploy/stage3d_readiness.sql`.

**3. Why the workflow runs at the branch head, not at `1d6e550`.**
- The `paid-staging` job requires `expected_sha == github.sha`, i.e. the head of the branch at dispatch.
- The head therefore has to be named as `expected_sha`.
- What gets deployed is byte-identical to the frozen candidate, by the tree identity in item 2.

**4. Functions to deploy: exactly two.**
- `analyze-case` (platform JWT check ON) and `analysis-worker` (JWT check OFF, single-use database token).
- 3D changed 9 files under `_shared/analysis-pipeline` and `_shared/edge/supabaseRest.ts`.
- `extract-screenshots`, `rebuild-transcript` and `screenshot-view` import `supabaseRest.ts` only for
  `serviceClient`/`userClient`. They do not use the changed `getAnalysis`, the pipeline or the prompts. They are **not**
  redeployed, so screenshot intelligence is unchanged.

**5. Versions.**

| Function | Expected now | After D2 |
|---|---|---|
| `analyze-case` | v40 (run #108) | v41 |
| `analysis-worker` | v1 (run #108) | v2 |

- The snapshot records the actual before-version.
- The verification requires a higher `analyze-case` version.
- It also requires the worker's code to carry the new prompt id, which the v1 worker does not have.

**6. Workflow.** `Deploy recovery prototype (Cloudflare Pages)` with target `paid-function-deploy`. The steps run in
this order:

| Step | What it does |
|---|---|
| gate | no secret available; requires a manual dispatch of the authorised branch at `expected_sha` and a protected environment |
| offline typecheck and tests | — |
| owner approval | of the `staging-paid` environment |
| read-only snapshot | — |
| `deploy-analyze-case-2a6d.sh` | default mode: **code only, settings untouched**; no `--set-fake`, no secret write |
| `deploy-analysis-worker.sh` | code only, `verify_jwt = false` |
| read-only `function-verify` | — |

- It writes no Kimi setting and changes no spending.
- It creates no case or analysis, and makes no provider or token-count request.
- The only outbound requests are:
  - Management API reads;
  - two **unauthenticated** POSTs that must be refused with 401 (`analyze-case` by the platform, the worker by its
    token gate).

**7. Prompt transition.** The snapshot accepts the deployed `rre-7a-bdi-analyst-v9+reviewer-v8` → this commit's
`rre-7c-eval-analyst-v11+reviewer-v10` only because that pair is in the reviewed `PROMPT_TRANSITIONS`.

**8. Credential needed.** The temporary `SUPABASE_DEPLOY_TOKEN` environment secret in `staging-paid`.
- The workflow refuses `paid-function-deploy` without it, before any change.
- The standing read-only `SUPABASE_ACCESS_TOKEN` cannot read or deploy functions. It is kept unchanged and does every
  database check.
- Least privilege:
  - scoped to project `aqwdwswpmbnzmkvyuqil` only;
  - **Edge Functions: read and write**;
  - **Edge Function Secrets: read** (the snapshot compares setting names and digests; no write);
  - nothing else;
  - shortest expiry available.
- Delete it from GitHub and revoke it in Supabase right after the run.
- It is passed only as a step environment variable, never on a command line or printed. The deploy scripts trap and
  clear it.

**9. Preserved safeguards.**
- The worker token gate, single-use kick tokens, the scheduler and the database (D1) are not touched.
- Checkpoint recovery, the ledger and the USD 1 cap / USD 3 stop are not touched.
- Extraction spending and the extraction functions are not touched.

## 3. Post-D2 verification

**(a) The workflow's own `function-verify`, which must PASS.** It checks:
- the version increased;
- ACTIVE with the JWT check ON;
- prompt id `rre-7c-eval-analyst-v11+reviewer-v10`;
- model `kimi-k3`;
- timeouts 80/45/35 s and the 130 s deadline;
- every literal fragment of `prompts.ts`;
- the rejected-recommendation wording;
- settings unchanged (names and digests);
- spending state unchanged (enabled, cap, stop, budget, committed, limits, prices);
- **every row of every public and private table unchanged** (full-row digests, so no new reservation, job, provider-log
  row, analysis or checkpoint);
- `analyze-case` refuses an unauthenticated request (401);
- `analysis-worker` is ACTIVE, JWT OFF, carries this commit's worker markers and the new prompt id, and refuses a
  request without a token (401).

**(b) Afterwards, `deploy/stage3d_readiness.sql` in the SQL Editor (read-only).**
- Rows 1–2 and 4–11 must PASS: spending OFF, no paid model active, nothing queued, nothing unsettled, committed
  1.6851, V4 `0433342c2ff3db1e`, no checkpoint.
- Row 3 FAILs by design, because 3D is installed.

The output contract `rre-analysis/4` is enforced by the database (D1). D2 makes the functions produce it. The first
real `/4` output can be observed only in V5, which needs separate approval.
