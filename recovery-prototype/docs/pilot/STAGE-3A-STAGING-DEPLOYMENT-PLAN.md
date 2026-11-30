# Stage 3A — controlled synthetic-only staging deployment: preflight, sequence, emergency stop

**Status: a plan for architectural review. Nothing here has been executed.**
- No deployment, no migration, no paid request, no new authorisation, no allowance change.
- Staging project: `aqwdwswpmbnzmkvyuqil`.

## 1. Credentials: what each one can and cannot do

| Credential | Where | Can | Cannot |
|---|---|---|---|
| `SUPABASE_ACCESS_TOKEN` "RRE Paid Staging V2", **read-only** | GitHub environment `staging-paid` | Read every table through the Management API query endpoint. Used by `paid-diagnose`, the quiet checks and the new `paid-stage3a-preflight`. | Execute private functions (run 70: `private.ai_committed_usd()` refused). Write anything. **Deploy** anything. **Switch spending off.** |
| A deploy-capable token (does not exist yet) | — | Apply the deploy SQL and deploy Edge Functions | — |
| Founder's Supabase Dashboard session | Phone browser | SQL Editor (runs as owner), Edge Function secrets | — |

**What changed for the read-only token in this cycle:**
- The spending-state read no longer calls the private function. The identical sum is inlined, and `readOnlyToken.spec.ts` pins that it always equals the function.
- `paid-diagnose`, `paid-readiness`'s reads and the quiet checks are proven against the real schema under a read-only role.
- A test also pins that this token **cannot** activate or deactivate spending. **The emergency stop therefore must not depend on it** (section 4).

## 2. Read-only preflight (ready now; needs your approval to run)

**Target:** `paid-stage3a-preflight` → `node supabase/scripts/paid-staging.mjs stage3a-preflight`
- Table reads only.
- No provider key used. The paid-staging job has the Kimi secret available, but this action never reads it.
- Nothing is changed.

**Checks (PASS/FAIL lines):**
1. Stage 3A is **not** yet installed (`case_transcripts` absent).
2. The Stage 2 baseline is present.
3. **No analysis in progress:** no PENDING analysis, no ANALYZING case, no RESERVED or HELD reservation.

**Reports:**
- the analysis spending state;
- every business — all become UNCLASSIFIED at deployment and must be classified SYNTHETIC before any analysis;
- the screenshot cases, with VER-C-COMPLEX expected and untouched.

**Android steps:**
1. Actions → **Deploy recovery prototype (Cloudflare Pages)** → Run workflow.
2. Branch `claude/revenue-recovery-engine-stage-1-8xg8vf`, target **`paid-stage3a-preflight`**, expected_sha = the reviewed commit.
3. Approve `staging-paid`.

## 3. Deployment sequence (each numbered block needs its own approval)

### A. Before the window (free)
1. Architect approves this plan and the commit.
2. Run the read-only preflight (section 2). **All PASS.**
3. In the Supabase Dashboard SQL Editor, save (do **not** run) a snippet named **"RRE emergency stop"** with the exact contents of `supabase/admin/emergency_stop.sql`.

### B. Deploy automation — BUILT and rehearsed offline (see `STAGE-3A-DEPLOYMENT-AUTOMATION.md`; the details below are superseded there)

A read-only token cannot deploy, so the deployment needs a **time-boxed write path**. Recommended:
- A new target `paid-stage3a-deploy`, rehearsed offline like every earlier stage. It would:
  1. run the quiet check;
  2. apply `supabase/deploy/stage3a_deploy.sql` as one transaction (the file has its own preflight and postcheck, refuses if already applied, and ends with an end-of-file marker);
  3. run `stage3a_verify.sql`;
  4. deploy the Edge Functions: **analyze-case** (Stage 3A code: lease, freshness, manifest v3), **extract-screenshots**, **screenshot-view**, **rebuild-transcript** (the last has no provider key);
  5. leave extraction **OFF** (USD 0).
- It reads a **separate** secret `SUPABASE_DEPLOY_TOKEN` that exists only during the window.

### C. The window (approval required; about 15 minutes)
1. Create a Supabase token **"RRE Deploy — expires in 1 day"** with the minimum write scope available.
2. Store it as `SUPABASE_DEPLOY_TOKEN` in `staging-paid`. Never paste it into a chat.
3. Run `paid-stage3a-deploy`. It must report **PASS** for the quiet check, the deploy file's postcheck, the 10 verify checks and the 4 function deployments.
4. As founder, classify the synthetic test business `SYNTHETIC` (`founder_set_business_data_class`). Every other business stays UNCLASSIFIED and refused.
5. Deploy the frontend: target `frontend`, the existing Cloudflare path.
6. **Close the window:** delete `SUPABASE_DEPLOY_TOKEN` from GitHub **and revoke the token** in Supabase.
7. Run `paid-diagnose` (read-only) to confirm a clean state.

### D. Free synthetic checks on staging (no provider request)

On Android, as the synthetic business:
- answer the owner question;
- upload the six synthetic fixtures (wrong order on purpose).

As founder: "Read screenshots" must be **refused (EXTRACTION_DISABLED)** while extraction is OFF. That proves the stop works in production.

### E. Paid synthetic reading on staging (separate authorisation)

Reading screenshots on staging costs money under the database's **extraction allowance** (`private.extraction_spend_config`: OFF, USD 0 at deployment). That allowance is separate from the GitHub harness's USD 0.248023 benchmark ledger.

A first controlled run would need, in a separate approval:
- an allowance of at most USD 0.25;
- the six fixtures;
- the review on the phone (order correction, decisions, confirmation);
- then one analysis. Analysis spending is unchanged.

### F. Rollback
- `supabase/deploy/stage3a_rollback.sql`: revokes the extraction and transcript RPCs and keeps every transcript, message, analysis and refusal. Rehearsed in `test-deploy-3a.sh`.
- Then redeploy the previous analyze-case.

## 4. Emergency stop — verified, and independent of the read-only token and of GitHub

Use them in this order:

| # | Action (phone browser, Supabase Dashboard) | Effect | Verified by |
|---|---|---|---|
| 1 | SQL Editor → snippet **"RRE emergency stop"** → Run. Both result rows must read `false`. | Analysis: every new reservation refuses `SPENDING_DISABLED`, including analyses already started. Extraction: new jobs refuse `EXTRACTION_DISABLED` and running jobs stop at their next image. Audited (`EMERGENCY_STOP`). Nothing deleted. Safe to repeat. | `supabase/tests/25_emergency_stop.test.sql` (6 assertions, real database); `tests/unit/emergencyStop.spec.ts` (atomic, no transaction control, no delete or grant) |
| 2 | Edge Functions → Secrets → delete `KIMI_API_KEY` (or `ALLOW_PAID_PROVIDER`) | Every paid function refuses before any provider call (`PROVIDER_KEY_INVALID` / `PAID_PROVIDER_NOT_ALLOWED`). | `kimiProvider.spec.ts` 13a (analysis); `emergencyStop.spec.ts` (extraction) |
| 3 | Kimi console → revoke the API key | Stops all provider spending, from anywhere | not testable offline |

**Limits:**
- A provider request already dispatched (at most one analysis step or one screenshot) finishes and is recorded.
- Off-switch 1 was verified on a local database with the real migrations, not yet on staging. Step D proves the extraction half on staging for free.

## 5. Not changed
- The extraction prompt and the analyst/reviewer prompts.
- The frozen benchmark, VER-C-COMPLEX and every historical result, including the official run-71 FAIL.
- The deferred authentic-Android and voice-note validations.
