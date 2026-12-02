# Stage 3C — Independent, resumable analyst and reviewer stages (Supabase Free plan)

**Status:** implemented offline. **Not deployed. No extension installed, no secret created, no paid request. Spending
OFF.** The USD 0.4407 HELD reservation (analysis v2, PROVIDER_TIMEOUT_ANALYST) is preserved and still awaits billing
reconciliation. Prompts (`rre-7a-bdi-analyst-v9+reviewer-v8`), the database contract, attribution rules and screenshot
intelligence are unchanged.

## 1. Why
On the Free plan an Edge Function invocation lives at most 150 s (wall clock) and must answer within 150 s. The analyst
and reviewer shared one synchronous request (130 s deadline), so the analyst got at most 80 s minus everything before it
(about 72–77 s) — and v9 timed out. Each stage now runs in its own invocation.

## 2. Architecture
```
founder ── analyze-case (Kimi) ── start · reserve (both calls) · terms ── internal_job_enqueue ──► 202 QUEUED
                                                                              │ pg_net kick (after commit, single-use token)
   pg_cron every minute: private.analysis_tick() ─ expire claims · stop queued work while spending is OFF ·
                         queue timeout 30 min · purge checkpoints > 30 days · kick when a stage is due
                                                                              ▼
analysis-worker (JWT check OFF; token gate) ── claim (fenced, one RUNNING stage project-wide) ── provider lease ──
   ANALYST : evidence · fresh · terms · fenced dispatch · analyst call (105 s) · pre-check · immutable checkpoint ─► kick
   REVIEWER: evidence · fresh · terms · fenced checkpoint read · fenced dispatch · reviewer call (75 s) · merge ·
             fenced finish → internal_complete_analysis (the contract decides) · checkpoint deleted on success
```
- **Trigger without a browser:** every state change that makes a stage due sends a pg_net kick after its commit; the
  minute sweep re-kicks anything due, so a lost kick (pg_net's queue is unlogged; delivery is not guaranteed) costs at most
  about a minute. The page only reads the state.
- **Exactly one executor per stage, not exactly-once delivery:** the claim is atomic (`for update skip locked` + a unique
  index allowing one RUNNING stage) and increments a **fence**; dispatch, checkpoint, checkpoint read and finish all
  require the current fence and an unexpired claim. The external API call itself is at-most-once per role: the ledger
  refuses a second dispatch, and nothing re-sends.
- **Scheduling waits do not eat the model window:** the stage takes the provider lease before any dispatch. A wait is
  taken in the worker only if the full call cap still fits the invocation afterwards (analyst ≤ 15 s, reviewer ≤ 45 s
  at the start); otherwise the stage goes back to the queue (`internal_job_defer`, no dispatch) and resumes later. After
  the lease, scheduler waits are capped at the same allowance.
- **Interrupted execution:** a claim expires after 170 s (> 150 s wall clock). No dispatch → queued again (≤ 3 times).
  Dispatched → **INTERRUPTED**, the analysis recorded as ERROR, the reservation settled from the dispatch record:
  unknown usage stays **HELD** for reconciliation. A late answer from the dead worker can still report usage (helps
  reconciliation) but is fenced out of everything else.
- **Reviewer-only recovery (founder-authorised):** after a reviewer-stage failure the checkpoint is kept.
  `founder_retry_review` re-checks evidence freshness (evidence version and transcript head), creates a NEW analysis
  version on the same snapshot with its own **reviewer-only reservation** (same switch, prices, limits and budget;
  ledger column `analyst_reused_from`, analyst priced at 0), and queues only the reviewer stage. The analyst request is
  never repeated; the failed analysis and its reservation stay as they are.
- **Global stop:** `internal_ai_dispatch` refuses every new dispatch while analysis spending is OFF (inline path too);
  the sweep and `admin/emergency_stop.sql` stop queued stages at once. A request already sent finishes and is recorded.

**Reused:** the per-call code (moved unchanged to `modelCall.ts`), prompts, schemas, Stage 3B pre-check, merge, the
database contract, the ledger and its settlement, provider lease and scheduler, evidence freshness, the extraction
claim/expiry pattern, `EdgeRuntime.waitUntil`, 30-day retention.

## 3. Files
- DB: `supabase/migrations/20261205120000_stage3c_staged_analysis.sql`; `deploy/stage3c_deploy.sql` (one transaction,
  preflight, self-check, audit), `stage3c_verify.sql`, `stage3c_schedule.sql` (separate approval), `stage3c_rollback.sql`.
- Edge: `analysis-worker/index.ts`, `_shared/edge/workerHandler.ts`, `_shared/analysis-pipeline/stages.ts`,
  `modelCall.ts` (extracted), `pipeline.ts` (enqueue hook), `handler.ts` (Kimi → 202 QUEUED), `supabaseRest.ts`.
- Deploy tooling: `scripts/deploy-analysis-worker.sh`; workflow step in `paid-function-deploy`; `paid-staging.mjs`
  function-verify proves the worker (ACTIVE, JWT OFF, this commit's code, refuses a request without a token); a HELD
  reservation no longer blocks a deploy (it is not in progress). `paid-pipeline-e2e.mjs` refuses Kimi (its one-call
  window cannot hold staged runs).
- Founder UI: `FounderAnalysisJobs` (queued, analysing, reviewing, completed, interrupted, failed; "Retry the review only").
- Tests: SQL `30_staged_analysis` (79), `test-deploy-3c.sh` (24), pipeline `staged-db.spec.ts` (10, real DB),
  unit `stagedExecution.spec.ts` (9), live (3), paid-staging (+1).

## 4. Security assessment
| Risk | Control | Residual |
|---|---|---|
| Worker endpoint has the platform JWT check OFF | Fresh single-use token per kick (~244 random bits from two `gen_random_uuid`), only SHA-256 stored, 3-minute expiry, redeemed once; malformed tokens refused before any database call; the request carries no input (the database decides the work) | Anyone may call it (cheap 401). A stolen unused token lets one caller trigger "process what is due" once — no choice of work, no extra spend beyond what is reserved |
| Token visible while pg_net's request waits | Single-use, short-lived; never a service key or Vault secret | A database login role could read a pending token for seconds |
| Checkpoints hold founder-only psychological analysis | Private schema, RLS on, no grants to anon/authenticated/service_role; read only through the fenced service function; immutable; deleted on completion; purged at 30 days by the sweep | Service-role compromise reads them (as it already reads analyses) |
| Stale or duplicate workers | Fence on every write; one RUNNING stage (unique index); ledger once-per-role dispatch | — |
| Sweep runs as the database owner | Its functions are owner-only (no API grant); service-role claim set for one call only to reuse `internal_complete_analysis` | — |
| New founder RPCs | `require_founder`; `founder_retry_review` repeats every spending check; business users get FORBIDDEN | — |

## 5. Costs
Supabase: USD 0 extra (pg_cron, pg_net and Vault are available on Free; the sweep is SQL and kicks only when work is due).
Kimi: unchanged per successful run (~USD 0.10). A reviewer-only recovery costs the reviewer call only (~40% of a run).
Founder wait: analyst + reviewer (~1–3 min) + up to ~1 min if a kick is lost or the lease asks the stage to wait.

## 6. Deployment (each step a separate approval; spending stays OFF throughout)
1. **Database** (SQL Editor): `stage3c_deploy.sql` → "Self-check passed"; `stage3c_verify.sql` → 6 PASS, 2 WAITING.
   Refuses while anything is in flight; the HELD reservation does not block it.
2. **Functions** (`paid-function-deploy`, temporary deploy token as before): snapshot → analyze-case → analysis-worker →
   function-verify (+ worker checks). Remove and revoke the token afterwards.
3. **Schedule** (SQL Editor): `stage3c_schedule.sql` → "Schedule applied"; `stage3c_verify.sql` → 8 PASS.
4. **Frontend** (`frontend` target).
5. **Before any paid run:** reconcile the HELD reservation (activation refuses while one is HELD), then the guarded
   enable SQL (it must now also expect two earlier analyses on HOSTED-P1-P4-001).

## 7. Rollback
`stage3c_rollback.sql` (refuses while a stage is queued or running): unschedules the sweep, removes the kick, restores the
2A-5d-3a dispatch function, drops the staged-analysis functions, deletes checkpoints, archives the job history
(`private.analysis_jobs_3c_archive`), and removes the ledger column if no reviewer-only reservation exists. Then
`paid-function-deploy` at the previous commit (the reviewed prompt transition works both ways). pg_net/pg_cron may stay.

## 8. Remaining limitations
1. **A single Kimi request longer than ~105 s (analyst) / ~75 s (reviewer) cannot complete on Free**; it ends
   INTERRUPTED or timed out, HELD, never re-sent. The v2 duration is still unknown (Kimi console figures pending).
2. pg_net delivery is not guaranteed; the minute sweep recovers (≤ ~1 min).
3. A warm worker's age is unknown; an early kill is handled by claim expiry (conservatively HELD if dispatched).
4. An in-flight provider request cannot be cancelled by the stop; it finishes and is recorded.
5. Free projects pause after inactivity; nothing runs while paused.
6. pg_cron/pg_net are emulated locally (not installed); their real behaviour is verified only after the schedule step.
7. Reviewer-only recovery is not offered after a contract rejection or on changed evidence (by design).
