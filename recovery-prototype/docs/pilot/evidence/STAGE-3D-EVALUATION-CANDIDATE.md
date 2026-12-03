# Stage 3D — immutable evaluation candidate, execution path, smoke-test procedure (prepared 3 Dec 2026)

Feature development is frozen. This document identifies the exact candidate, explains where it can be executed, and prepares one
controlled smoke test and the independent evaluation. **Nothing here has been run against staging or the provider.** No
deployment, no spending activation, no paid request and no token-count request was made.

## 1. Immutable candidate identity

| Item | Value |
|---|---|
| Prompt version (stored in `analyses.prompt_version`) | **`rre-7c-eval-analyst-v11+reviewer-v10`** (new and unique; replaces the never-deployed `rre-7b-cdd-analyst-v10+reviewer-v9` label, whose text was amended by 3D-2) |
| Model | `kimi-k3` (analyst and reviewer; fixed in `kimiProvider.ts`, reasoning effort low; $3 / $15 per million tokens; output cap 8,000) |
| Output contract | `rre-analysis/4` |
| ANALYST_SYSTEM text (16,881 chars) sha256 | `a90e98d521b622317d395baf9f823f0f3db9fd10d6a77a7cdb8b372b6d30bc65` |
| REVIEWER_SYSTEM text (6,545 chars) sha256 | `a1db7236d8bd7932eaa9078fcb81d08d6f6c75c029c2cb64da2ba5715b33a772` |
| ANALYST_SCHEMA (JSON) sha256 | `26046f308c76bc72ea2e22767aea2e260dcff0e7581379581fbdece7c15a4d90` |
| REVIEWER_SCHEMA (JSON) sha256 | `19a174313952e5ba862a348059941ad145c144bfe8612c73208e629ba0ced78d` |

File hashes, as pinned in `benchmarks/bdi-evaluation/FREEZE.json`. The held-out harness refuses to score if any of them changes.

| File | sha256 |
|---|---|
| `analysis-pipeline/prompts.ts` | `357d86eee63b4bedb37a71c6ba73bb2923e0424fc276791eb37cb21180ab46fa` |
| `analysis-pipeline/schemas.ts` | `9789978ff0bf0355534bd3d5db42ece427a1f500e10b4a703de038eb6e6ea954` |
| `analysis-pipeline/deliveryRules.ts` (commercial authority + timing rules) | `eb1f28eac82c21a9ea74b8258b5f6c53deefc88bf749ad58d0811d25c1d18d52` |
| `benchmarks/bdi-evaluation/score.mjs` (scorer) | `3f84a5f163777fd54028b70f1cf92534f993aa16be4ec0231963a752b5450745` |
| `analysis-pipeline/analystChecks.ts` (pre-reviewer checks) | `1adb739462327fce1717838f2337b6f2a023df025e0084f73bec92ee7b92252c` |
| `analysis-pipeline/pipeline.ts` (merge) | `9d0e7a66777bcfeb8b8d979dbdf4a682d3826b6521fc17f577149aa217c4f74d` |
| `analysis-pipeline/stages.ts` (staged execution) | `a2c8325bdab95a79d741b67f09dd10270fc1d6acb02f1dcc5e2263f3d9454380` |
| `edge/kimiProvider.ts` (provider adapter) | `4dc6f1bd04f36725ffb1f0910424bad0cc3a6bf5e8b325bfdd58b34ff6163304` |
| `migrations/20261206120000_stage3d_commercial_decision_delivery.sql` (database contract) | `b21920d9aa73620648952125f0a319282500b50deef0481889c81347f268594c` |
| `deploy/stage3d_deploy.sql` | `e271956e00883a242f62db00280373812caa63ac5a2a7f5646154d57c50124f5` |
| `deploy/stage3d_verify.sql` | `36324ed2b2fda308ce5b3836ca4b9404a16b4cf0f0629ac1d2acff327d2dfd64` |
| `deploy/stage3d_rollback.sql` | `1aaed960fd5917bc79a9283767dbe3672d559f23cfebdb51bf29e257986f9f1e` |
| `benchmarks/bdi-evaluation/held-out.mjs` (harness) | `8fea9d48940dc2d6fe38dd7b93314837c130c5cf10319a038b069f86602805e3` |

The prompt text is unchanged from the 3D-2 report; only the version identifier changed. The commit that carries this freeze is
reported separately (a commit cannot contain its own hash). `node benchmarks/bdi-evaluation/held-out.mjs check` confirms a
checkout matches the freeze.

## 2. Can the candidate be evaluated in isolation, without deploying Stage 3D to staging?

**Technically yes, but not within the constraints you set. Recommendation: the smallest controlled staging deployment (§3).**

What exists locally: a throwaway PostgreSQL built from the real migrations or deploy files (`test-pipeline-db.sh`). It runs the
**real** analysis-worker handler, its REST adapter (PostgREST emulated over psql), the real job queue, fences, checkpoints, ledger
and database contract (`staged-db.spec.ts`). Today it does this only with a scripted fake provider. `config.ts` already allows the
paid provider against a local host (`ALLOW_PAID_PROVIDER=staging-only` with a local URL).

Why it is not acceptable:
1. **No existing harness does it.** It needs a new driver script, about 100–150 lines: activate local spending, read the Kimi key
   from a hidden prompt, call the worker handler once per stage in place of pg_net, and export the result. That is new paid-path
   code, which the freeze excludes.
2. **The spend would be untracked.** The reservation and the USD 1 cap would apply, but only on a throwaway local ledger.
   Project-wide accounting (committed USD 1.6851 under the USD 3 stop) lives in the staging ledger. A local run would spend real
   money that staging never records, and bringing it into that ledger would be a hand-made staging write. You explicitly
   excluded both.
3. **The runtime differs.** Production runs on Supabase Edge (Deno, a 150 s wall clock per stage, pg_net/pg_cron kicks). A local
   Node run would not exercise those limits. That is acceptable for judging the model's output, but it is not a production smoke
   test.

If you later prefer isolation anyway, it needs a separate authorisation for (1) and an accounting rule for (2). The honest
version of (2) is to lower the staging stop by the local spend before the run.

### Smallest controlled staging deployment (each step is a separate approval; all are existing, rehearsed paths)

| Step | How | Needed for the smoke test? |
|---|---|---|
| D1 Database | `deploy/stage3d_deploy.sql` in the SQL Editor, then `stage3d_verify.sql` (10 PASS rows + held count) | **Yes**: contract `/4`, timing columns, `cd_*` rules |
| D2 Functions | workflow target `paid-function-deploy` (analyze-case + analysis-worker, code only, settings untouched; the snapshot accepts only the reviewed v9 → `rre-7c-eval-analyst-v11+reviewer-v10` transition) | **Yes**: the candidate prompts and checks run there |
| D3 Frontend | workflow target `frontend` | Not for generating the output, but **required before the full workflow test**: the deployed frontend cannot send a sending date or condition, so it cannot approve a WAIT after D1 (§2a) |

D1 is backward compatible with the deployed v9 functions, so D1 → D2 → D3 can be spread over time. D2 before D1 would make every
analysis fail before reservation (USD 0). Between D1 and D3 the founder makes **no approvals** (§2a).

## 2a. D1 — controlled database deployment (authorised; D2, D3 and A5 are not)

Files at the frozen commit `1d6e5504f5c5a0f1cfce3dc957a1fa4f6f9d6c71` (a GitHub URL pinned to a commit cannot serve other content):

| File | sha256 | Role |
|---|---|---|
| `deploy/stage3d_readiness.sql` | (added after the freeze; read-only, not part of the candidate) | before D1: 11 PASS rows + 1 INFO row |
| `deploy/stage3d_deploy.sql` | `e271956e00883a242f62db00280373812caa63ac5a2a7f5646154d57c50124f5` | D1 itself; its header names migration `b21920d9…594c` |
| `deploy/stage3d_verify.sql` | `36324ed2b2fda308ce5b3836ca4b9404a16b4cf0f0629ac1d2acff327d2dfd64` | after D1: 10 PASS rows + a held count |
| `deploy/stage3d_rollback.sql` | `1aaed960fd5917bc79a9283767dbe3672d559f23cfebdb51bf29e257986f9f1e` | undo, only on a separate decision |

**Is the deployment the frozen candidate?** The database cannot read a file, so the match is established in three parts:
- the file comes from the commit-pinned URL;
- its header line reads `20261206120000_stage3d_commercial_decision_delivery.sql  b21920d9…594c`, the frozen migration;
- readiness row 3 confirms the database is in the exact state that file expects: 3D absent, the 8-argument `founder_approve`
  present, no `cd_*` function.

The deploy's own preflight also refuses, changing nothing, if 3C is missing, if 3D is already installed, if an analysis is in
progress, or if spending is ON.

**What D1 changes:**
- it adds contract `/4`, the timing columns (nullable), business time zones (default `Africa/Lagos`) and the `cd_*` rules;
- it replaces `founder_approve` and `client_list_cases`;
- it changes no existing row.

It does not touch spending, prices, the ledger, analyses, checkpoints, jobs, functions or the frontend. It sends no provider request.

**Temporary frontend compatibility between D1 and D3** (the deployed frontend is from commit 4380027):
- **Founder approvals that are not WAITs still work.** The old frontend calls `founder_approve` with 8 named arguments. These
  resolve to the new 11-argument function through its defaults. This was verified locally: the old call reached the function
  body and returned a business error, not "function does not exist".
- **Approving a WAIT is refused.** It returns VALIDATION "this recommendation waits: approve a sending date or an event-based
  condition", because the old screen has no date field. Nothing is written.
- **An earlier WAIT already approved with a message and no time is held from the business.**
  - The business sees it as UNDER_REVIEW, and `client_record_sent` refuses it until the founder re-approves it with a time
    (after D3).
  - The verify query reports how many.
  - The business list still loads; the extra timing columns are ignored by the old screen.
- **Rule for the window: the founder makes no approvals, re-approvals or stop decisions, and no business is asked to act, from D1
  until D3 is deployed and checked.** Readiness row 12 shows how many cases are waiting for review, for information.
- Analyses are unaffected: spending stays OFF, and the deployed v9 functions keep working against D1.

**After D1:** run `stage3d_verify.sql`; it must give 10 PASS rows. Then run `stage3d_readiness.sql` again: rows 1–2 and 4–11
must still PASS. Row 3 must now FAIL, because 3D is installed, and that FAIL is the expected result. The financial and baseline
rows must be unchanged (committed 1.6851, V4 `0433342c2ff3db1e`).

Local rehearsal (throwaway database built from deploy files 2A-1 … 3C, with a stub `cron.job` row; not staging):
- readiness gives PASS on rows 1–8 and 11; rows 9–10 FAIL only because the local database has no staging ledger or V4;
- the deploy prints its self-check;
- verify gives 10 PASS rows and 0 held;
- after D1, readiness row 3 FAILs, as expected.

## 3. Smoke test: one full staged analysis, V5 of `HOSTED-P1-P4-001`

**Why this case:** it is not part of the independent pack, so the pack stays unseen. Its evidence is a confirmed transcript, so
speakers are verified and the commercial-authority rules can be exercised. Its reservation is known exactly (E ≈ 17,450). V4
is the archived baseline for comparison. V5 is a new version; V1–V4 are not changed.

| Control | Value |
|---|---|
| Prompt / model | `rre-7c-eval-analyst-v11+reviewer-v10` / `kimi-k3` (Block A5 refuses unless D1 is installed; Block C5 must show this exact prompt version) |
| Maximum reservation | **USD 0.4407**, computed by the database (`private.ai_estimate_usd`); USD 1 per-analysis cap unchanged; the USD 3 stop is never raised |
| Estimated actual cost | ≈ USD 0.13 (estimate; measured V3 + V4 pass: 0.0978). Worst case = the reservation |
| Maximum requests | 2 generation requests (analyst, reviewer) + 2 free token-count requests (one per stage, part of the pipeline). Nothing else |
| Retries | **None automatic.** The provider adapter never retries; a lost stage is INTERRUPTED and never re-sent. Block A5 sets the founder limit to "one more reservation in 24 h", so even a manual reviewer-only retry is refused until a new, separately approved block |
| Accounting | One ledger row, settled from reported usage (or HELD for reconciliation). Committed afterwards must equal 1.6851 + actual |
| Closing step / emergency abort | Block B: run **after** the analysis is terminal (normal close), or earlier **only** as an explicit emergency abort (below). Running it while a stage is queued ends the analysis as `SPENDING_DISABLED` (the V3 failure) |

### Procedure (corrected 3 Dec 2026; V5 needs its own explicit approval)
Before V5: D1, D2 and D3 are done and verified; `paid-readiness` (read-only) passes; **Request re-analysis** on
`HOSTED-P1-P4-001` (zero cost; the case becomes REANALYZING).

1. Run **Block A5**. It refuses, changing nothing, unless every check holds.
2. In the founder UI, press **Run paid analysis** on `HOSTED-P1-P4-001` **once**.
3. **Wait for both stages, the analyst and then the reviewer, to finish.**
   - Spending must stay ON throughout. The reviewer stage is queued only after the analyst stage completes. V3 failed with
     `SPENDING_DISABLED` because spending was switched off in that gap.
   - Normal duration is a few minutes. The system bounds it by itself: a running stage's claim expires after 170 s and is
     swept within about a minute, and a queued stage stops itself after 30 minutes.
   - Do not refresh-and-press again, and do not run Block B while waiting.
4. Run **Block S5** (read-only). Continue only when its `reading` column says `FINISHED`. That means the analysis status is
   terminal (`COMPLETE`, `INSUFFICIENT_EVIDENCE` or `ERROR`) and **zero** stages are queued or running project-wide.
   If it says anything else, follow the reading and run S5 again later.
5. **Only then** run **Block B**, the normal closing step: spending OFF, kimi inactive, extraction OFF, founder limit back to 10.
6. Run **Block C5** (read-only accounting) and **Block E5** (read-only evidence export). Paste both results back.

Do not approve or send anything during the smoke test.

### If the run appears stuck (read-only diagnosis; changes nothing)
Run **Block S5** and act on its `reading` column:

| `reading` | Meaning | Action |
|---|---|---|
| `FINISHED` | terminal status, nothing queued or running | step 5 (Block B) |
| `CLOSING` | the analysis is terminal but a stage row is still open; the minute sweep closes it | wait; run S5 again in 2 minutes; Block B only once it reads `FINISHED` |
| `RUNNING` | a stage holds a live claim (`claim_expires_at` in the future) | wait; run S5 again in 2 minutes |
| `QUEUED` | the next stage is waiting for its kick (normal for up to about 1 minute) | wait; run S5 again in 2 minutes |
| `CLAIM_EXPIRED` | the worker stopped without finishing; the minute sweep will mark it (INTERRUPTED if a request was sent, never re-sent) | wait 2 minutes, run S5 again; if it persists, check `last_sweep_at` |
| `SLOW_QUEUE` | queued more than 3 minutes without a kick; it stops itself at `queue_deadline` (30 min) | wait until `queue_deadline`, run S5 again; paste the result back |
| `SWEEP_SILENT` | the minute sweep has not run for more than 3 minutes | paste the result back; do not run Block B unless an abort condition holds |
| `UNEXPECTED` | any other combination | paste the result back |

A slow or stuck run alone is **not** a reason to switch spending off: the automatic bounds end it with no further request.

### Emergency abort (explicit; the only reason to run Block B before `FINISHED`)
Run Block B at once, then S5, C5 and E5, if any of these hold:
- S5 `generations` exceeds 2, or `other_jobs_open` is above 0 (an analysis other than V5 was started);
- `committed_usd` exceeds 1.6851 + 0.4407 = 2.1258, or the ledger shows an overrun;
- the founder decides to stop for any reason (for example, a wrong case was started).

The consequence is accepted knowingly. A request already sent is still charged. A queued reviewer stage ends as
`SPENDING_DISABLED`, and the analyst answer stays only in its checkpoint, for 30 days. Its reviewer-only recovery needs a new,
separately approved activation.

### Pass / fail conditions (each checked from C5/E5; any failure = smoke test FAILED, no retry without new approval)
- F1: A5 refused, or any step needed a change outside A5/B → stop.
- F2: the analysis is not `COMPLETE`. An ERROR or contract rejection is recorded verbatim as the result, and **no retry**.
- F3: `prompt_version` ≠ `rre-7c-eval-analyst-v11+reviewer-v10`, model ≠ `kimi-k3`, or contract ≠ `rre-analysis/4`.
- F4: the ledger is not `SETTLED` by `REPORTED_USAGE`; reserved > 0.4407; actual > reserved; committed ≠ 1.6851 + actual.
- F5: more than 2 generation requests in the provider request log for the run window.
- F6: a job left QUEUED/RUNNING, or a checkpoint left, after completion.
- F7: output rule violated (WAIT without a prepared message and timing; STOP carrying a message; an undeclared commercial term).
  The contract should make these impossible, so seeing one is a contract failure.
- F8: V1–V4 rows changed (E5 shows V4's output fingerprint ≠ `0433342c2ff3db1e`).

**A passing smoke test shows that the deployed pipeline runs end to end within its cost controls on one case. It is not
evidence about recommendation quality, and it does not validate the benchmark.**

### Block A5
```sql
-- BLOCK A5 (Stage 3D smoke test, V5 of HOSTED-P1-P4-001): enable exactly ONE paid reservation (kimi-k3, USD 1 cap, USD 3 stop).
-- Refuses and changes nothing unless every check holds. Block B undoes it.
do $rre$
declare
  v_cfg private.ai_spend_config; v_price private.ai_model_prices; v_case public.cases; v_v4 public.analyses;
  v_n integer; v_committed numeric; v_stop numeric; v_budget numeric; v_used integer; v_case24 integer; v_other integer;
begin
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'private' and p.proname in ('cd_commercial_problems', 'cd_timing_quote_problems', 'cd_held') having count(distinct p.proname) = 3) then
    raise exception 'RRE_ACTIVATE: Stage 3D (with 3D-2) is not installed';
  end if;
  if not exists (select 1 from private.analysis_worker_config where id and kick_enabled
                   and worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker')
     or not exists (select 1 from cron.job where jobname = 'rre-analysis-tick' and active) then
    raise exception 'RRE_ACTIVATE: the staged-analysis scheduler is not active';
  end if;
  select * into v_case from public.cases where reference = 'HOSTED-P1-P4-001';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: expected exactly one case HOSTED-P1-P4-001 (found %)', v_n; end if;
  if v_case.workflow_state <> 'REANALYZING' then raise exception 'RRE_ACTIVATE: the case is %, not REANALYZING (request re-analysis first)', v_case.workflow_state; end if;
  if not exists (select 1 from public.case_transcript_heads where case_id = v_case.id) then raise exception 'RRE_ACTIVATE: no confirmed transcript'; end if;
  -- the archived baseline is intact: exactly V1-V4, V4 COMPLETE with its recorded fingerprint
  if (select count(*) from public.analyses where case_id = v_case.id) <> 4 then raise exception 'RRE_ACTIVATE: the case does not hold exactly V1-V4'; end if;
  select * into v_v4 from public.analyses where case_id = v_case.id and version = 4;
  if v_v4.status <> 'COMPLETE' or left(encode(sha256(convert_to(v_v4.output::text, 'UTF8')), 'hex'), 16) <> '0433342c2ff3db1e' then
    raise exception 'RRE_ACTIVATE: V4 is not the archived baseline';
  end if;
  if v_case.evidence_version <> v_v4.evidence_version then raise exception 'RRE_ACTIVATE: the evidence changed since V4'; end if;
  -- nothing in flight, nothing unsettled, extraction off
  if exists (select 1 from public.analyses where status = 'PENDING') or exists (select 1 from public.cases where workflow_state = 'ANALYZING')
     or exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) then
    raise exception 'RRE_ACTIVATE: an analysis is in progress';
  end if;
  if exists (select 1 from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) then raise exception 'RRE_ACTIVATE: a reservation is RESERVED or HELD'; end if;
  if (select enabled from private.extraction_spend_config where id = 1) is distinct from false then raise exception 'RRE_ACTIVATE: extraction spending is not OFF'; end if;
  -- configuration: one row, OFF, USD 1 cap, standing founder limit 10
  if (select count(*) from private.ai_spend_config) <> 1 then raise exception 'RRE_ACTIVATE: expected one spending configuration row'; end if;
  select * into v_cfg from private.ai_spend_config where id = true for update;
  if v_cfg.enabled then raise exception 'RRE_ACTIVATE: analysis spending is already ON'; end if;
  if v_cfg.max_reservation_usd <> 1 then raise exception 'RRE_ACTIVATE: the per-analysis cap is not USD 1 (found %)', v_cfg.max_reservation_usd; end if;
  if v_cfg.founder_attempts_24h <> 10 then raise exception 'RRE_ACTIVATE: the founder limit is % (expected 10)', v_cfg.founder_attempts_24h; end if;
  select count(*) into v_used from private.ai_spend_ledger where founder_id = v_v4.requested_by and created_at > now() - interval '24 hours';
  select count(*) into v_case24 from private.ai_spend_ledger where case_id = v_case.id and created_at > now() - interval '24 hours';
  if v_case24 >= v_cfg.case_attempts_24h then raise exception 'RRE_ACTIVATE: the case limit (% in 24 h) is already used; wait', v_cfg.case_attempts_24h; end if;
  if (select count(*) from private.ai_spend_ledger where case_id = v_case.id) >= v_cfg.case_attempts_total then raise exception 'RRE_ACTIVATE: the case total limit is used'; end if;
  -- prices: kimi-k3 as reviewed; nothing else paid is active
  select * into v_price from private.ai_model_prices where model = 'kimi-k3' for update;
  if not found or v_price.input_usd_per_mtok <> 3 or v_price.output_usd_per_mtok <> 15 or v_price.max_output_tokens <> 8000 then
    raise exception 'RRE_ACTIVATE: the kimi-k3 price row is not the reviewed USD 3 / 15 with an output cap of 8000';
  end if;
  if exists (select 1 from private.ai_model_prices where active and model not in ('kimi-k3', 'FAKE-PROVIDER-NOT-AI')) then raise exception 'RRE_ACTIVATE: another paid model is active'; end if;
  -- allowance: committed exactly USD 1.6851 (the verified V4 total); the stop is lowered to USD 3, never raised
  v_committed := private.ai_committed_usd();
  if v_committed <> 1.6851 then raise exception 'RRE_ACTIVATE: committed is USD %, expected USD 1.6851', v_committed; end if;
  v_stop := least(v_cfg.stop_at_usd, 3); v_budget := least(v_cfg.budget_usd, 3);
  if v_committed + v_cfg.max_reservation_usd > v_stop then raise exception 'RRE_ACTIVATE: no room for a USD 1 analysis under the USD % stop', v_stop; end if;
  update private.ai_model_prices set active = true where model = 'kimi-k3';
  get diagnostics v_n = row_count; if v_n <> 1 then raise exception 'RRE_ACTIVATE: activating kimi-k3 changed % rows', v_n; end if;
  update private.ai_spend_config set budget_usd = v_budget, stop_at_usd = v_stop, founder_attempts_24h = v_used + 1, enabled = true, updated_at = now() where id = true;
  get diagnostics v_n = row_count; if v_n <> 1 then raise exception 'RRE_ACTIVATE: the configuration update changed % rows', v_n; end if;
  select count(*) into v_other from public.cases where workflow_state in ('SUBMITTED', 'PROSPECT_REPLIED', 'REANALYZING') and id <> v_case.id;
  raise notice 'RRE_ACTIVATE: ON for ONE reservation (founder limit %, % used; cap USD 1, stop USD %, committed USD %). % other analysable case(s): start only HOSTED-P1-P4-001.',
    v_used + 1, v_used, v_stop, v_committed, v_other;
end $rre$;
select enabled as analysis_spending_on, stop_at_usd as stop, private.ai_committed_usd() as committed, founder_attempts_24h as founder_limit_24h,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on
from private.ai_spend_config where id = true;
```

### Block B (unchanged from the Stage 3C procedure; repeatable). Normal close only after S5 reads `FINISHED`; earlier only as an explicit emergency abort
```sql
do $rre$
declare v_n integer;
begin
  update private.ai_spend_config set enabled = false, founder_attempts_24h = 10, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_DEACTIVATE: the analysis configuration update changed % rows', v_n; end if;
  update private.ai_model_prices set active = false where model = 'kimi-k3';
  update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1;
  perform private.analysis_queue_cleanup();
end $rre$;
select (select enabled from private.ai_spend_config where id = true) as analysis_spending_on,
       (select founder_attempts_24h from private.ai_spend_config where id = true) as founder_limit_24h,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on,
       (select count(*) from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) as stages_queued_or_running;
```

### Block S5 (read-only status and stuck diagnosis; safe to run as often as needed; changes nothing)
```sql
with a as (select x.* from public.analyses x join public.cases c on c.id = x.case_id where c.reference = 'HOSTED-P1-P4-001' and x.version = 5),
j as (select * from private.analysis_jobs where analysis_id = (select id from a)),
open_jobs as (select count(*) as n from private.analysis_jobs where state in ('QUEUED', 'RUNNING')),
sweep as (select max(d.start_time) as last_at from cron.job_run_details d join cron.job cj on cj.jobid = d.jobid where cj.jobname = 'rre-analysis-tick')
select
  case
    when (select status from a) is null then 'UNEXPECTED'
    when (select status from a) <> 'PENDING' and (select n from open_jobs) = 0 then 'FINISHED'
    when (select status from a) <> 'PENDING' then 'CLOSING'
    when coalesce((select last_at from sweep), '-infinity') < now() - interval '3 minutes' then 'SWEEP_SILENT'
    when (select state from j) = 'RUNNING' and (select claim_expires_at from j) > now() then 'RUNNING'
    when (select state from j) = 'RUNNING' then 'CLAIM_EXPIRED'
    when (select state from j) = 'QUEUED' and (select next_attempt_at from j) > now() - interval '3 minutes' then 'QUEUED'
    when (select state from j) = 'QUEUED' then 'SLOW_QUEUE'
    else 'UNEXPECTED'
  end as reading,
  now() as checked_at, a.status as analysis_status, j.stage, j.state as job_state, j.last_code, j.fence, j.expired_claims, j.deferrals,
  j.claimed_at, j.claim_expires_at, j.queued_since, j.queued_since + interval '30 minutes' as queue_deadline, j.next_attempt_at,
  (select n from open_jobs) - (case when j.state in ('QUEUED', 'RUNNING') then 1 else 0 end) as other_jobs_open,
  (select count(*) from private.provider_request_log r where r.purpose = 'GENERATE' and r.started_at >= a.created_at) as generations,
  (select count(*) from private.provider_request_log r where r.purpose = 'ESTIMATE' and r.started_at >= a.created_at) as token_counts,
  l.status as ledger, l.reserved_usd, l.actual_usd, l.overrun, l.analyst_dispatched_at, l.reviewer_dispatched_at,
  exists (select 1 from private.analysis_checkpoints k where k.analysis_id = a.id) as analyst_checkpoint_held,
  (select coalesce(sum(case when status in ('SETTLED', 'RECONCILED') then actual_usd else greatest(reserved_usd, coalesce(actual_usd, 0)) end), 0)
     from private.ai_spend_ledger) as committed_usd,
  (select enabled from private.ai_spend_config where id = true) as analysis_spending_on,
  (select last_at from sweep) as last_sweep_at,
  (select string_agg(al.action, ' > ' order by al.at) from public.audit_log al where al.details ->> 'analysis_id' = a.id::text) as timeline
from a left join j on true left join private.ai_spend_ledger l on l.analysis_id = a.id;
```

### Block C5 (read-only accounting)
```sql
with a as (select x.* from public.analyses x join public.cases c on c.id = x.case_id where c.reference = 'HOSTED-P1-P4-001' and x.version = 5),
g as (select count(*) as generations from private.provider_request_log r, a
      where r.purpose = 'GENERATE' and r.started_at >= a.created_at and r.started_at <= coalesce(a.completed_at, now()))
select a.version, a.status, a.prompt_version, a.model, a.output ->> 'contract_version' as contract, left(a.error, 500) as error,
  j.stage, j.state as job_state, j.last_code,
  l.status as ledger, l.settled_by, l.reserved_usd, l.actual_usd,
  l.analyst_input_tokens as a_in, l.analyst_output_tokens as a_out, l.reviewer_input_tokens as r_in, l.reviewer_output_tokens as r_out,
  g.generations, (select count(*) from private.analysis_checkpoints k where k.analysis_id = a.id) as checkpoints_left,
  (select count(*) from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) as jobs_open,
  private.ai_committed_usd() as committed_usd, 1.6851 + coalesce(l.actual_usd, l.reserved_usd) as committed_expected,
  (select left(encode(sha256(convert_to(v.output::text, 'UTF8')), 'hex'), 16) from public.analyses v where v.case_id = a.case_id and v.version = 4) as v4_fingerprint
from a left join private.analysis_jobs j on j.analysis_id = a.id left join private.ai_spend_ledger l on l.analysis_id = a.id, g;
```

### Block E5 (read-only evidence export: one JSON document, founder-only content, synthetic data)
```sql
with a as (select x.* from public.analyses x join public.cases c on c.id = x.case_id where c.reference = 'HOSTED-P1-P4-001' and x.version = 5)
select json_build_object(
  'schema', 'rre-smoke-evidence/1', 'case', 'HOSTED-P1-P4-001', 'version', a.version, 'status', a.status,
  'prompt_version', a.prompt_version, 'model', a.model, 'created_at', a.created_at, 'completed_at', a.completed_at,
  'error', a.error, 'ai_classification', a.ai_classification, 'ai_proposed_message', a.ai_proposed_message,
  'output_sha256', case when a.output is not null then encode(sha256(convert_to(a.output::text, 'UTF8')), 'hex') end,
  'output', a.output, 'evidence_manifest', a.evidence_manifest,
  'ledger', (select row_to_json(l) from private.ai_spend_ledger l where l.analysis_id = a.id),
  'job', (select row_to_json(j) from private.analysis_jobs j where j.analysis_id = a.id),
  'timeline', (select json_agg(json_build_object('at', al.at, 'action', al.action, 'details', al.details - 'analysis_id') order by al.at)
               from public.audit_log al where al.details ->> 'analysis_id' = a.id::text)
)::text as evidence
from a;
```

Rehearsal (local database built from the real deploy files 2A-1 … 3D, with a stub `cron.job` row standing in for the 3C
schedule; not staging):
- A5 parses and runs its checks in order; with no such case it refuses at "expected exactly one case" and changes nothing.
- A5's write half (case and baseline checks removed, committed check set to the local value) activates exactly one reservation:
  spending on, founder limit 1, stop 3, kimi active.
- Block B restores everything (spending off, limit 10, kimi inactive, extraction off, 0 queued).
- C5 and E5 run (0 rows on an empty database).
- S5 was run against rolled-back fixtures for each state. It gave `RUNNING` for a live claim, `CLAIM_EXPIRED` for a lapsed
  claim, `QUEUED` and `SLOW_QUEUE` for a queued stage, `SWEEP_SILENT` when there was no sweep for 10 minutes, `FINISHED` for a
  terminal status with nothing open (COMPLETE, or ERROR after INTERRUPTED), and `CLOSING` for ERROR with a stage still queued.
- The case and baseline checks (V1–V4, the V4 fingerprint, committed = 1.6851) can only be exercised against staging's real rows.

## 4. Evidence preservation
- **A completed analysis** keeps the analyst's full answer (observations, hypotheses, recommendation, prepared follow-up,
  commercial terms) and the reviewer's full answer (`adversarial_review`) in `analyses.output`. E5 exports it with its sha256,
  the ledger row, the job and the audit timeline. The founder pastes the E5 result back. It is committed unchanged as
  `docs/pilot/evidence/RUN-3D-SMOKE-V5.json` (synthetic data), and its sha256 goes in the run record.
- **Not preserved today (a genuine gap, §6 B1):**
  - a contract rejection stores only the list of problems, not the answer;
  - a reviewer `REJECT_RECOMMENDATION` replaces the analyst's recommendation (and its prepared message) with the fixed
    no-contact form;
  - an error after the analyst stage loses the analyst answer when its checkpoint is deleted (on completion, or after 30 days).

## 5. Independent evaluation (12 conversations from the strategic founder)

Protocol, so that no one tunes against the pack and no expected answer is seen early:
1. **Phase A — conversations only.** The founder enters each conversation as a synthetic TEXT case with reference
   `EVAL-01` … `EVAL-12`, in the founder's own session. I do not need to see the conversations or any expected answer. Format
   advice (the rules can only use what the text shows):
   - Start every line with a full date and time, `[YYYY-MM-DD, HH:MM] Name: text`. Without it, every relative day ("Friday") is
     correctly routed to founder confirmation, and timing accuracy cannot be tested.
   - A pasted chat cannot prove who wrote a line. An explicit seller offer therefore **never** supports a committing message in a
     TEXT case: it becomes a question or a conditional message (by design). Conversations that test "authorised commitment" will
     score that dimension against this rule.
2. **Runs.** Each analysis runs under the same controls as the smoke test (one guarded activation per run, Block B after).
3. **Freeze the outputs.** A read-only export like E5, but over `EVAL-%` cases, produces `outputs.json` keyed by case
   reference. Its sha256 is committed **before** any expected answer is shared.
4. **Phase B — expected answers.** The founder then supplies the full pack (`rre-bdi-heldout/1`, kept outside the repository).
   `held-out.mjs score` checks the freeze, records the pack's and the outputs' sha256, and scores grounding, timing accuracy,
   commercial authority and the move. `held-out.mjs template` produces the blind rating sheet: conversation, message and time
   only. Raters score naturalness, buying-barrier diagnosis, strategic action and likelihood of a meaningful response (1–5).
   Buyer boundaries are scored deterministically (STOP/opt-out, a WAIT honouring the prospect's time) and by raters under
   strategic action.
5. A conversation whose analysis failed is reported as FAILED with its error. It is never dropped, and never re-run until it
   passes.

## 6. Genuine blockers
- **B1 — Raw-output preservation is incomplete (needs your decision).** See §4: rejected and errored runs lose the model's
  original answer, so their message cannot be rated for naturalness or strategy. Fixing it needs a small authorised change: a
  founder-only, 30-day raw-answer record written by the worker, mirroring the Stage 3A extraction raw-answer retention. Under the
  freeze I have not built it. The smoke test can proceed without it; for the 12-conversation evaluation I recommend deciding first.
- **B2 — Budget: the 12-conversation evaluation does not fit the remaining allowance.**
  - After the smoke test (≈ 0.13, worst 0.4407), about 1.18 remains.
  - Twelve analyses at ≈ 0.12 each ≈ 1.45; each also needs a ≈ 0.42 reservation of room under the USD 3 stop. Only about 5–6
    would run.
  - The founder limit (10 per 24 h) also requires two days or a separate change.
  - Raising the allowance is your decision; nothing here changes it.
- **B3 — Staging deployment D1–D2 (D3 recommended) is required** before any execution (§2). Each step needs separate approval.
- **B4 — The TEXT-case authority limitation** (§5.1) is by design, but it bounds what the pack can test about authorised commitments.

## 7. Business-facing delivery (unchanged; verified by existing tests)
- **What the business sees:** the approved message, the approved date/time with the zone (or the condition), copy, and
  submitting the prospect's reply before sending.
- **WAIT** carries a prepared message and requires a time or condition at approval (contract and `founder_approve`).
- **STOP** carries none.
- **Founder-only:** hypotheses, evidence mapping, review, timing basis and quote, and commercial terms never reach the business
  projection (`client_list_cases`/`client_get_case`; `commercialDelivery.spec.ts`, `31_commercial_delivery.test.sql`).
