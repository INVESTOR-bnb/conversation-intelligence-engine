# Stage 3A — controlled deployment automation (prepared and rehearsed offline; NOT run)

**Approved:** preparation and offline verification. **Not approved:** live deployment, live migration, paid authorisations, allowance increases, provider requests.

## Implementation

| File | Role |
|---|---|
| `supabase/scripts/stage3a-deploy.mjs` | The orchestrator: `run`, `resume`, `on-failure` |
| `supabase/deploy/stage3a-deploy.json` | Reviewed inputs: staging project, sha256 of the deploy and verify files, the 4 functions, the ONE approved synthetic business (still `null`: see the end) |
| `supabase/deploy/stage3a_spending_off.sql` | Analysis spending (and extraction, once installed) OFF; nothing else; idempotent; audited |
| `supabase/deploy/stage3a_classify.sql` | Exactly the approved business → SYNTHETIC (id **and** name must match; never a REAL business); audited |

**Workflow targets** (Deploy recovery prototype):
- `paid-stage3a-deploy`
- `paid-stage3a-deploy-resume`: after a stop past the migration only.

**Credentials:**
- the **temporary** `SUPABASE_DEPLOY_TOKEN` reaches **only** the deploy step and the failure step (pinned by a test);
- the existing read-only `SUPABASE_ACCESS_TOKEN` does every check;
- no provider key is given to either step.

## Deployment sequence (each step is a gate; the run stops at the first failure)

| # | Step | Token | What must hold |
|---|---|---|---|
| 0 | `paid-gate` job | none | Manual dispatch, the development branch, `expected_sha` = the commit run, `staging-paid` protection, offline tests on that commit |
| 1 | `gates` | read-only, plus read-only probes with the deploy token | Clean checkout = approved commit. Deploy and verify files equal the reviewed sha256. Exactly the 4 functions. Approved business id **and** name present on staging. Two different tokens. Stage 3A **not** installed. The deploy token can query this project and list its functions (nothing changed). |
| 2 | `quiet-start` | read-only | No PENDING analysis, no ANALYZING case, no RESERVED or HELD reservation |
| 3 | `spending-off` | deploy (write), confirmed read-only | Analysis spending OFF (run 75 showed it **ON**) |
| 4 | `quiet-before-migration` | read-only | Still quiet |
| 5 | `fingerprint-before` | read-only | Fingerprint of cases, messages, analyses, spending records, screenshots, businesses and VER-C-COMPLEX |
| 6 | `migrate` | deploy | `stage3a_deploy.sql`: one transaction with its own preflight and postcheck; all or nothing |
| 7 | `verify` | read-only | `stage3a_verify.sql` OVERALL PASS (10 checks); analysis and extraction OFF |
| 8–11 | `fn:analyze-case` → `fn:extract-screenshots` → `fn:screenshot-view` → `fn:rebuild-transcript` | deploy (CLI) | One at a time, each after a quiet check: deployed with the JWT check on, listed ACTIVE, and an unauthenticated request refused with 401 (no provider call) |
| 12 | `classify` | deploy, confirmed read-only | Only the approved business SYNTHETIC; every other business UNCLASSIFIED |
| 13 | `fingerprint-after` | read-only | Existing data identical to step 5 |
| 14 | `final-state` | read-only | Stage 3A installed; analysis spending OFF; extraction OFF (USD 0). Prints `STAGE3A_BACKEND_VERIFIED` |
| 15 | `deploy` job (frontend, Cloudflare) | Cloudflare only | Runs **only** if the backend job succeeded in the same run (`needs: [paid-staging]`) |

**After the run:** delete `SUPABASE_DEPLOY_TOKEN` from GitHub and revoke the token in Supabase. Later runs warn while the secret still exists.

## Failure-recovery matrix

**Spending can't come back on during a partial deployment.**
- Spending is switched off at step 3, and **no deployment SQL ever switches it on again** (pinned by a test).
- So every partial state is safe **even if no failure handling runs at all**. The rehearsal proves this with failure handling disabled ("runner death") at every boundary after step 3.
- A terminated GitHub runner cannot be relied on to run its failure step. That step is best effort only (`failure() || cancelled()`).
- **The independent stop is the Supabase SQL Editor snippet** (section "Emergency stop" below).

On **any** failure, if the runner is alive, the run:
- stops at once;
- switches spending off again, if the stop came after step 3 (idempotent);
- prints the recovery procedure for that step and exits non-zero.

The frontend job therefore never runs. **Nothing is rolled back or deleted automatically.** If the job is cancelled while the runner is still alive, the step "Stage 3A deployment stopped" re-confirms spending off from the progress file. If the runner is **lost or terminated**, no step runs at all; spending is still off by construction. Confirm it with the emergency-stop snippet (safe to repeat).

| Stopped at | State of staging | Recovery (each run needs approval) | Rehearsed |
|---|---|---|---|
| gates | Unchanged | Fix the gate (commit, hashes, tokens, business, already installed); new `paid-stage3a-deploy` run | hash, missing business, equal tokens, wrong name, function list, deploy token without functions permission, second run after success |
| quiet-start | Unchanged | Wait for or reconcile the analysis; `paid-diagnose`; new run | running analysis |
| spending-off | Possibly unchanged | **Run the "RRE emergency stop" snippet now**; new run | write refused twice → WARN + snippet instruction |
| quiet-before-migration | Spending OFF only | Wait; new run | (same check as quiet-start) |
| fingerprint-before | Spending OFF only | `paid-diagnose`; new run | — |
| migrate | **Nothing applied** (one transaction); spending OFF | Fix the cause; new `paid-stage3a-deploy` run | conflicting object: nothing applied, data unchanged |
| verify | Stage 3A installed, not verified; spending OFF; no function deployed | Report the failing check; the undo (`stage3a_rollback.sql`) is a separate approved decision | verification failure: not rolled back, no function deployed |
| fn:* | Stage 3A verified; earlier functions deployed, later not; spending OFF | `paid-stage3a-deploy-resume` (never re-runs the migration), or redeploy the previous analyze-case if undoing | each of the 4 deployments failing; not ACTIVE; JWT check off; unauthenticated request accepted; resume completes it |
| classify | Everything deployed; **every business UNCLASSIFIED** (refused: fail closed); spending OFF | Check the approved id and name; `paid-stage3a-deploy-resume` | approved business not found |
| fingerprint-after | Everything deployed; existing data changed during the run | **Stop and report to the architect** | a VER-C-COMPLEX message changed mid-run → `cases, case_messages, ver_c_complex` |
| final-state | Everything deployed; final check failed | Emergency stop snippet; `paid-diagnose`; report | — |
| runner terminated or lost | Whatever step it reached; **spending already OFF** (never switched on again) | **No GitHub step can be relied on.** Run the "RRE emergency stop" snippet in the Supabase SQL Editor (both rows false), then `paid-diagnose`, then `paid-stage3a-deploy-resume` if past the migration | **no failure handling at all** (simulated runner death) at the migration, verification, each of the 4 functions and classification: spending OFF every time |

**Rehearsal.** `supabase/scripts/test-deploy-automation-3a.sh` runs **17 scenarios**. Each uses a fresh copy of a **pre-Stage-3A** database shaped like run 75: analysis spending ON, three businesses, a completed analysis, VER-C-COMPLEX with screenshots.
- The real deploy, verify, spending-off and classify SQL run in that database.
- Reads with the read-only token run in read-only transactions as a read-only role.
- The CLI and gateway are fakes that refuse any token but the deployment token.
- It runs in the free CI (`npm run test:db`).

## The temporary deployment credential (Android)

**Rules:**
- Keep the read-only `SUPABASE_ACCESS_TOKEN` exactly as it is.
- The temporary token is **scoped to project `aqwdwswpmbnzmkvyuqil` only**, with **Database: read and write** and **Edge Functions: read and write**, and nothing else.
- **Never create an account-wide token.**

| Permission | Used for |
|---|---|
| Database: read and write | `POST /v1/projects/aqwdwswpmbnzmkvyuqil/database/query`: `select 1` probe, spending off, the migration, the classification |
| Edge Functions: read and write | CLI `functions list` (probe and verification) and `functions deploy … --use-api` (4 functions, JWT check on) |
| Everything else: **none** | No secrets or provider keys, auth or users, storage, API keys, billing, organisation or project settings, branches |

**Create it (phone browser):**
1. supabase.com → sign in → **avatar** (top right) → **Access Tokens** → **Generate new token**.
2. Name: `RRE Stage 3A deploy (temporary)`.
3. Choose **scoped** access:
   - project **aqwdwswpmbnzmkvyuqil** only;
   - **Database: Read and write**;
   - **Edge Functions: Read and write**;
   - every other permission off.
4. Expiry: the shortest offered.
5. Generate → **Copy**. Paste it nowhere except step 9: not in chat, notes or messages.

**Install it (GitHub app or mobile browser):**
6. Repository **INVESTOR-bnb/conversation-intelligence-engine** → **Settings** → **Environments** → **staging-paid**.
7. **Add environment secret**.
8. Name: `SUPABASE_DEPLOY_TOKEN` (exactly).
9. Paste the value → **Add secret**. Do not edit `SUPABASE_ACCESS_TOKEN`.

**What the run checks first:** that the two tokens differ, and that the deployment token can query this project and list its functions. Nothing is changed before that.

**Revoke it right after the run, whatever the outcome:**
10. GitHub → staging-paid → `SUPABASE_DEPLOY_TOKEN` → **Remove**.
11. Supabase → Access Tokens → `RRE Stage 3A deploy (temporary)` → **Revoke**.
12. Later runs warn while the secret exists.

## Founder confirmation of the synthetic test business

**Approved business:** **Synthetic Autos A** `86220887-85e6-44cf-857e-e2fcd5cee525` (in `stage3a-deploy.json`), subject to the founder confirming that **all its cases are synthetic**:
1. Run `paid-stage3a-preflight` at the final commit. It lists every case of Synthetic Autos A: date, reference, source, state and counts, **no conversation text**.
2. If all are synthetic, start the deployment with input **`confirm_synthetic_business` = `Synthetic Autos A`**, typed exactly.
3. Otherwise the deployment stops at the gates.

## Emergency stop — independent of GitHub and of both tokens (phone browser)

**Prepare once:**
1. supabase.com → project **aqwdwswpmbnzmkvyuqil** → **SQL Editor** → **New query**.
2. Paste `supabase/admin/emergency_stop.sql` → **Save** as `RRE emergency stop`.

**Use any time** (repeatable):
1. Open `RRE emergency stop` → **Run**.
2. Both rows (`analysis`, `extraction`) must read **false**.

**Effect:**
- New analysis reservations are refused (`SPENDING_DISABLED`).
- New extraction jobs are refused, and running jobs stop at their next image (`EXTRACTION_DISABLED`).
- Audited; nothing deleted.
- Verified offline by `supabase/tests/25_emergency_stop.test.sql`, and on a deployed database in the rehearsal.

**Second switch:** Edge Functions → **Secrets** → delete `KIMI_API_KEY`. Every paid function then refuses before any provider call.

**Last resort:** revoke the Kimi key in the Kimi console.

## Zero-cost smoke tests after the deployment (`paid-stage3a-smoke`)

**What it does:** `supabase/scripts/stage3a-smoke.mjs` signs in three **synthetic** accounts with the public key and checks:

| Area | Checks |
|---|---|
| Existing access | The founder sees all cases and can read analyses; Synthetic Autos A lists its own cases; VER-C-COMPLEX present and SUBMITTED |
| Tenant isolation | B cannot open or read A's case, and the reverse |
| Screenshots | Founder may view; A only for transcript review (refused before a reading exists); B and unauthenticated refused |
| Extraction | Spending confirmed OFF **first**; the founder's request refused `EXTRACTION_DISABLED`; a business account cannot run the extraction function |
| Transcripts | B cannot read A's transcript state; the founder cannot confirm on A's behalf; A cannot confirm a nonexistent version; B cannot reorder or rebuild |
| Unclassified | A submitted case of an UNCLASSIFIED business is refused `PROCESSOR_NOT_APPROVED` before anything is created; no analysis is created by the run |

**What it never does:** start an analysis or extraction of the approved business, or call a provider. It signs every session out.

Rehearsed offline against the real database (`tests/pipeline/stage3aSmoke.spec.ts`), including "spending ON → that check fails and no extraction request is attempted".

**Temporary secrets** (staging-paid; remove after the run):
- `SMOKE_CLIENT_A_EMAIL` / `_PASSWORD`: a member of Synthetic Autos A.
- `SMOKE_CLIENT_B_EMAIL` / `_PASSWORD`: a member of another business.
- `SMOKE_FOUNDER_EMAIL` / `_PASSWORD`. The most sensitive: add it only for the run, remove it immediately, optionally change the password afterwards.

## First hosted extraction test — P1–P4 only (prepared, NOT approved)

**The binding safeguard is the job budget gate in the database:**
1. The token estimate of **all four** screenshots is measured first (free requests).
2. Their **aggregate worst case** must fit what is left of **both** the monthly allowance and the business's daily limit.
3. Otherwise the job is **STOPPED before any paid request** (`JOB_BUDGET_INSUFFICIENT` / `ESTIMATE_TOO_LARGE`, audited).
4. No image can be claimed before the gate passes (`BUDGET_NOT_CHECKED`).

On top of that, every image's reservation is still admitted only if committed + reservation ≤ allowance. So aggregate reservations **cannot exceed the allowance**. The request no longer uses the absolute ceiling, which would refuse P1–P4 outright (0.267984 > 0.248023).

**Budget:**
- The allowance keeps 4 decimals, so USD 0.248023 is set as **USD 0.2480** (below the remaining budget).
- At estimate 4095: **4 × 0.060051 = USD 0.240204** → fits.
- Two estimates of 6,000 → USD 0.252774 → stopped, nothing sent.

Pinned by `supabase/tests/27_job_budget_gate.test.sql` and the step tests.

**Steps** (each a separate approval, after deployment and smoke tests):
1. As Synthetic Autos A, upload P1–P4 in order.
2. Run `supabase/proposed/first_hosted_extraction_p1_p4.sql` (not run yet).
3. Founder → **Read screenshots**.
4. Review and confirm on the phone.
5. Run the emergency-stop snippet.

Expected actual cost: about **USD 0.12**.

## First hosted screenshot extraction test: actual worst case

Pinned by `supabase/tests/26_first_hosted_extraction_budget.test.sql`, which uses the real reservation function with the deployed defaults.

**Per image.** A 1082×2402 fixture has token estimate 4095 (in every benchmark run and in run 71):

  (ceil(4095 × 1.10) + 512) × $3/M + 3000 × $15/M = 5017 × $3/M + $0.045 = **USD 0.060051**

The absolute ceiling, at the largest estimate the database accepts (6200; larger estimates are refused), is **USD 0.066996**.

| Test | Worst case at estimate 4095 | Absolute ceiling (estimate 6200) |
|---|---|---|
| Six fixtures | **USD 0.360306** | USD 0.401976 |
| Four fixtures (P1–P4) | **USD 0.240204** | USD 0.267984 |
| One founder retry, if separately approved | + USD 0.060051 | + USD 0.066996 |

**USD 0.25 does not cover six screenshots.** The database admits a reservation only while committed + reservation ≤ allowance. In the worst case an allowance of USD 0.25 admits **four** images; the fifth would be refused mid-job.

**Options for the founder** (each a separate approval):
- **(a) P1–P4 under an allowance of USD 0.248.** This fits the remaining screenshot budget (USD 0.248023) at estimate 4095. If an estimate came back higher, the database would refuse the fourth image rather than overspend.
- **(b) All six fixtures under an allowance of at least USD 0.37.** This exceeds the remaining USD 0.248023, so it needs a budget decision.

Expected actual cost, from run 71: about USD 0.03 per image.

## Remaining risks

1. **Token scope cannot be checked by the workflow.** You confirm the project scope and permissions on the Supabase screen. The run proves only that the token reaches this project's database and functions.
2. **The CLI may need a permission I didn't anticipate.** For example, `functions deploy --use-api` might read project settings. Then the run stops at `fn:analyze-case`, with the database migrated and verified and spending off. Recovery: a new token with the missing permission, then `paid-stage3a-deploy-resume`.
3. **Management API size limit is untested.** The migration (about 100 KB in one request) has not been sent to the real API. A size limit would stop at `migrate` with nothing applied.
4. **The rehearsal uses fakes** for the Management API, CLI and gateway. The real services' error shapes may differ. The gates fail closed on anything unexpected.
5. **Between `fingerprint-before` and the migration,** another writer (an app user) could change data. The after-fingerprint would then stop the run as "data changed", which is safe but noisy. Spending is off and nobody should use the app during the window.
6. **Not undone automatically.** A stop after `migrate` leaves Stage 3A installed. That is deliberate: the undo is a separate, approved decision (`stage3a_rollback.sql`, rehearsed in `test-deploy-3a.sh`).

## Before any live run

**Synthetic Autos A** (`86220887-85e6-44cf-857e-e2fcd5cee525`) is recorded as the sole approved business. Live deployment still needs the architect's final approval and the founder's confirmation (above).
