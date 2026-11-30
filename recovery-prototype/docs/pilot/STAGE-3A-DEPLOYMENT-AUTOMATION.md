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

On **any** failure the run:
- stops at once;
- switches spending off again, if the stop came after step 3 (idempotent);
- prints the recovery procedure for that step and exits non-zero.

The frontend job therefore never runs. **Nothing is rolled back or deleted automatically.** If the runner itself dies (timeout), the workflow step "Stage 3A deployment stopped" does the same from the progress file.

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
| runner died | Whatever the progress file says | The failure step re-confirms spending OFF and prints that step's recovery | spending switched on after a mid-run death → switched off again |

**Rehearsal.** `supabase/scripts/test-deploy-automation-3a.sh` runs **17 scenarios**. Each uses a fresh copy of a **pre-Stage-3A** database shaped like run 75: analysis spending ON, three businesses, a completed analysis, VER-C-COMPLEX with screenshots.
- The real deploy, verify, spending-off and classify SQL run in that database.
- Reads with the read-only token run in read-only transactions as a read-only role.
- The CLI and gateway are fakes that refuse any token but the deployment token.
- It runs in the free CI (`npm run test:db`).

## The temporary deployment credential (Android)

**Minimum capabilities.** This is the complete list of what the run does with it:

| Needed | Used for |
|---|---|
| **Database: read and write**, on project `aqwdwswpmbnzmkvyuqil` | Management API `POST /v1/projects/aqwdwswpmbnzmkvyuqil/database/query`: spending off, the migration, the classification (plus one `select 1` probe) |
| **Edge Functions: read and write**, on the same project | Supabase CLI `functions list` and `functions deploy … --use-api` for the 4 functions |
| **Nothing else** | No secrets (provider keys are never read or written), no auth or users, no storage, no API keys, no billing, no organisation or project settings, no branches, no project creation or deletion |

**Not verified.** I have not seen Supabase's token screen, so I can't promise its exact labels. Choose the options that match the table, and the **shortest expiry offered**. If the screen offers no project restriction, the token covers the whole account: then the one-day expiry and immediate revocation are the protection (risk 2).

The run checks the token before changing anything. Step 1 requires it to query this project and list its functions, so a token missing the functions permission stops there with nothing changed. It is a different token from the read-only one.

**Create it (Android browser):**
1. supabase.com → sign in → your avatar (top right) → **Access Tokens** → **Generate new token**.
2. Name **"RRE Stage 3A deploy (temporary)"**. Permissions as above. Expiry: shortest available.
3. Copy the value. **Never paste it into a chat, note or message.**

**Install it (GitHub app or mobile browser):**
4. Repository → **Settings** → **Environments** → **staging-paid** → **Add environment secret**.
5. Name `SUPABASE_DEPLOY_TOKEN` → paste → **Add secret**.
6. Do not touch `SUPABASE_ACCESS_TOKEN` (the read-only token stays as it is).

**Revoke it immediately after the run, whatever its outcome:**
7. GitHub → staging-paid → `SUPABASE_DEPLOY_TOKEN` → **Remove**.
8. Supabase → Access Tokens → "RRE Stage 3A deploy (temporary)" → **Delete / Revoke**.
9. Afterwards, `paid-diagnose` (read-only) confirms the state. Any later paid-staging run warns if the secret is still there.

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

1. **Token scope is unverified.** I don't know whether Supabase offers project-scoped, function-scoped write tokens. If it doesn't, the temporary token covers the account: one-day expiry plus immediate revocation are the mitigation.
2. **The CLI may need a permission I didn't anticipate.** For example, `functions deploy --use-api` might read project settings. Then the run stops at `fn:analyze-case`, with the database migrated and verified and spending off. Recovery: a new token with the missing permission, then `paid-stage3a-deploy-resume`.
3. **Management API size limit is untested.** The migration (about 100 KB in one request) has not been sent to the real API. A size limit would stop at `migrate` with nothing applied.
4. **The rehearsal uses fakes** for the Management API, CLI and gateway. The real services' error shapes may differ. The gates fail closed on anything unexpected.
5. **Between `fingerprint-before` and the migration,** another writer (an app user) could change data. The after-fingerprint would then stop the run as "data changed", which is safe but noisy. Spending is off and nobody should use the app during the window.
6. **Not undone automatically.** A stop after `migrate` leaves Stage 3A installed. That is deliberate: the undo is a separate, approved decision (`stage3a_rollback.sql`, rehearsed in `test-deploy-3a.sh`).

## Before any live run

The founder and the architect name the **one** synthetic test business. Run 75 lists:
- Synthetic Autos A `86220887-…` (31 cases);
- Synthetic Business B `72752014-…` (3 cases);
- Tester `c4a537d7-…` (1 case).

That id and name go into `stage3a-deploy.json` in a reviewed commit, and the deployment runs at that commit.
