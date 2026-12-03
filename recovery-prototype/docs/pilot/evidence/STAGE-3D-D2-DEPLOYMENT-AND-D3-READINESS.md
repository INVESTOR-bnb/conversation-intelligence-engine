# Stage 3D — D2 function deployment (verified) and D3 frontend-deployment readiness (3 Dec 2026)

## 1. D2 — verified deployment evidence

**Run:** workflow run #114, https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/47148615770

| Item | Value |
|---|---|
| Target | `paid-function-deploy` |
| Commit | `716da594b248a61866053cb01ac0c08e8ef6583e` (function tree `7b61c6e…`, identical to the frozen `1d6e550`) |
| Status | success |
| Duration | 1 min 37 s (founder report) |
| Snapshot | **12/12 PASS** |
| Function-verify | **21/21 PASS** |

From the job log (inspected 3 Dec 2026):

| Check | Result |
|---|---|
| `analyze-case` | v40 → **v41**; ACTIVE, JWT ON |
| Prompt | `rre-7c-eval-analyst-v11+reviewer-v10`; all 17 literal fragments of `prompts.ts` match |
| Model and timeouts | `kimi-k3`; 80/45/35 s; deadline 130 s |
| `analysis-worker` | **version 2** (verify line: "analysis-worker code is this commit's staged worker … — version 2"); ACTIVE, JWT OFF |
| Worker without a token | refused: HTTP 401 |
| `analyze-case` without a credential | refused by the platform: HTTP 401 |
| Settings | unchanged (names and digests) |
| Spending | unchanged: enabled false, cap USD 1, stop/budget USD 3, committed USD 1.6851, limits 10/3/10 |
| Data | **29 tables, 444 rows unchanged** (full-row digests) |
| Credentials in the log | none: a scan for `sbp_`, `sk-` and JWT patterns found 0 matches |

The worker's pre-deploy version is not printed by the workflow. Run #108 deployed v1, so v1 → v2 is consistent, but only
**v2** is verified.

The temporary `SUPABASE_DEPLOY_TOKEN` was deleted from GitHub and revoked in Supabase (founder report).

Final staging integrity results, exactly as reported by the founder:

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

## 2. D3 — readiness assessment (offline; nothing deployed)

1. **Frozen candidate unchanged.** `held-out.mjs check` passes with 9 files unchanged. The function tree is still `7b61c6e…`.
2. **The frontend is the reviewed Stage 3D frontend.**
   - `git diff 1d6e550..HEAD` shows no change to `src/`, `index.html`, `package*.json` or the Vite config.
   - The `frontend-check` of `1d6e550` (run #113) passed unit, e2e and mocked-Supabase browser tests and the build.
   - The deploy job repeats all of them before publishing.
3. **Workflow.** Target `frontend` (job `deploy`). It builds and deploys `GITHUB_SHA`, the branch head at dispatch, to
   Cloudflare Pages `revenue-recovery-v0` (`--commit-hash` = that SHA).
   - No `expected_sha` input is used.
   - The `paid-gate` and `paid-staging` jobs are skipped.
4. **No Supabase deployment credential.** The job uses only `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, plus
   the public `VITE_SUPABASE_URL` and the publishable key. It refuses to build if a secret key would be compiled into the
   bundle.
5. **It cannot activate spending or call a provider.**
   - It does not touch the database or Edge Functions.
   - The browser bundle holds no provider key.
   - Spending changes only through the guarded SQL blocks, and paid analyses need spending ON.
6. **Preserved.** Analyses, screenshot functions, RLS and RPC authorisation (all in the database), and historical evidence.

### Business-facing delivery in the deployed frontend (source and tests)

| Requirement | Where | Test |
|---|---|---|
| Founder approves message **and** timing (date, optional time, or condition) | `workflowUi.tsx` approve call sends `p_send_date`/`p_send_time`/`p_send_condition`; `workflow.ts` requires a time for any WAIT (a /3 WAIT too) | `commercialDelivery.spec.ts` (founder ×3); `live/workflow.spec.ts` "3D WAIT …" ×2 |
| Business sees the approved message, date/time + zone or condition, send-only-if-no-reply | client case view `approved-timing`, `approved-message` | `commercialDelivery.spec.ts` "business: …"; `live/workflow.spec.ts` 3D WAIT |
| Copy message | `CopyButton`, Open in WhatsApp | live workflow tests |
| Submit the prospect's latest reply (also before the scheduled time) | `client_add_response` panel | live 3D WAIT ("a reply first makes …") |
| Stale-recommendation protection | DB: `STALE_RECOMMENDATION`, `STALE_ANALYSIS`; UI message | `live/workflow.spec.ts` "a stale analysis cannot be approved"; `live/analysis.spec.ts` |
| WAIT carries a prepared message and timing | contract `/4` and `founder_approve` | SQL suite `31_commercial_delivery`; live 3D WAIT |
| STOP carries no message | DB: "a RED decision never carries a message", no timing | SQL suite; `commercialDelivery.spec.ts` |
| No reasoning, hypotheses, evidence mapping or review for the business | `client_list_cases`/`client_get_case` projection only | `commercialDelivery.spec.ts`; `live/workflow.spec.ts` access test; `live/auth.spec.ts` "client cannot open founder routes" |

## 3. Post-D3 verification (zero cost; approve nothing)

1. **Run succeeded.** The `deploy` job is green and its "Deploy to Cloudflare Pages" step names the dispatched commit.
2. **Founder sign-in.** The founder signs in at https://revenue-recovery-v0.pages.dev and opens `HOSTED-P1-P4-001`.
   - The V4 WAIT shows the decision form with a sending date, optional time and condition fields.
   - Approving would require a date or condition. **Do not press approve.**
3. **Historical recommendations.** Older cases open and show their recommendations without errors. Earlier contracts
   (/1–/3) are rendered by the same code tested in `commercialDelivery.spec.ts`.
4. **Business isolation (only with a synthetic business test login).** The business sees only its own cases.
   - It sees no analysis, hypotheses or review.
   - The founder URL refuses it.
   - Cases awaiting review show "We are reviewing this conversation".
5. **Database.** Run `deploy/stage3d_post_d3_check.sql` (read-only) in the SQL Editor. All 7 rows must PASS:
   - spending and extraction OFF, no paid model;
   - committed 1.6851, nothing RESERVED or HELD;
   - no analysis, reservation, job or provider request since the start of D2;
   - no approval or extraction since then;
   - the V4 baseline intact;
   - still 12 awaiting review;
   - nothing queued.

   Local rehearsal: it parses and runs. Rows 2, 5 and 6 need staging's real rows.
