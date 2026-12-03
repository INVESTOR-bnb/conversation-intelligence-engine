# Stage 3C deployment evidence (runs #108, #109 and the hosted checks) and the controlled-analysis procedure

Commit `438002758384a90605b4ecf2042d5c23f17fe7bc`. Logs inspected independently on 2 Dec 2026; no credential in any log.

## Database (SQL Editor)
`stage3c_deploy.sql` → self-check passed; `stage3c_verify.sql` → 6 PASS + 3 WAITING; ledger: HELD USD 0.4407, committed
USD 1.5873, unchanged.

## Run #108 — `paid-function-deploy` (success)
https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46934765556
- Snapshot PASSED (12): analyze-case v39 ACTIVE, JWT ON, prompt text = this commit; Kimi settings present (digests);
  no analysis in progress `{"pending_analyses":0,"analyzing_cases":0,"unsettled":0,"staged_jobs":0,"held_awaiting_reconciliation":1}`
  (the HELD reservation reported, not blocking); spending OFF, committed USD 1.5873; 29 tables, 418 rows fingerprinted.
- Deploy: analyze-case (4380027), analysis-worker (4380027); settings untouched.
- Function-verify PASSED (21): analyze-case 39 → 40; prompts, model, settings, spending and all 418 rows unchanged;
  unauthenticated request refused (401); analyze-case queues Kimi analyses (internal_job_enqueue); analysis-worker v1
  ACTIVE with JWT OFF, this commit's token-gated code; a request without a token refused (401).

## Schedule (SQL Editor) and hosted checks (zero cost)
`stage3c_schedule.sql` applied; verify 9 PASS. pg_cron sweep `succeeded` every minute; a database kick reached the worker
(HTTP 202, one token redeemed); a forged token was refused (401 UNAUTHORIZED); 0 jobs created; spending OFF; HELD USD
0.4407; committed USD 1.5873 (remaining allowance USD 1.4127). Missed-trigger recovery is proven offline only (a stage must
be due); it becomes observable during the first controlled run.

## Run #109 — `frontend` (success)
https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46945382349
Built from 4380027 (unit 473, e2e 18, live 108). The founder workspace handles the 202 QUEUED answer and shows the staged
states (queued, analysing, reviewing, completed, interrupted, failed) by polling `founder_analysis_jobs`.

## Controlled analysis — SQL blocks (rehearsed on a local database built from the real deploy files 2A-1 … 3C)
Rehearsed: A refuses before reconciliation and when the scheduler is off; R1 refuses an amount above the reservation;
A after R1 or R2 → ON; A twice → refused; B → all OFF, no stage queued; C/T/O read a staged run; v1 and v2 preserved.

### R0
```sql
-- R0 (read-only): the HELD reservation to reconcile, and what to look up in the Kimi console
select a.id as analysis_id, a.version, l.status, l.reserved_usd,
  to_char(l.analyst_dispatched_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as analyst_sent_utc,
  l.reviewer_dispatched_at is not null as reviewer_sent, private.ai_committed_usd() as committed_usd
from public.analyses a join public.cases c on c.id = a.case_id join private.ai_spend_ledger l on l.analysis_id = a.id
where c.reference = 'HOSTED-P1-P4-001' and l.status = 'HELD';
```

### R1
```sql
-- R1: reconcile at the amount Kimi BILLED (replace both 0.0000 below with the console figure, same value)
do $r$
declare
  v_amount numeric := 0.0000;   -- <<< the billed amount in USD
  v_id uuid;
  v_reserved numeric;
begin
  select l.analysis_id, l.reserved_usd into v_id, v_reserved
  from private.ai_spend_ledger l join public.analyses a on a.id = l.analysis_id join public.cases c on c.id = a.case_id
  where c.reference = 'HOSTED-P1-P4-001' and a.version = 2 and l.status = 'HELD';
  if v_id is null then raise exception 'RECONCILE REFUSED: no HELD reservation for HOSTED-P1-P4-001 v2'; end if;
  if v_amount < 0 or v_amount > v_reserved then raise exception 'RECONCILE REFUSED: amount % is outside 0..% (the reservation)', v_amount, v_reserved; end if;
  perform private.ai_reconcile(v_id, v_amount,
    format('Kimi console billing for the HOSTED-P1-P4-001 v2 analyst request (PROVIDER_TIMEOUT_ANALYST; reviewer never sent): USD %s; screenshot kept', v_amount));
end $r$;
select l.status, l.settled_by, l.actual_usd, private.ai_committed_usd() as committed_usd
from private.ai_spend_ledger l join public.analyses a on a.id = l.analysis_id join public.cases c on c.id = a.case_id
where c.reference = 'HOSTED-P1-P4-001' and a.version = 2;
```

### R2
```sql
-- R2 (separate approval): conservative UPPER BOUND when no request-level figure is available. Records the full reservation:
-- releases no budget (committed stays the same), flagged UNVERIFIED in the note and the audit trail. Cannot be changed later.
do $r$
declare v_id uuid; v_reserved numeric;
begin
  select l.analysis_id, l.reserved_usd into v_id, v_reserved
  from private.ai_spend_ledger l join public.analyses a on a.id = l.analysis_id join public.cases c on c.id = a.case_id
  where c.reference = 'HOSTED-P1-P4-001' and a.version = 2 and l.status = 'HELD';
  if v_id is null then raise exception 'RECONCILE REFUSED: no HELD reservation for HOSTED-P1-P4-001 v2'; end if;
  perform private.ai_reconcile(v_id, v_reserved,
    'UNVERIFIED UPPER BOUND - Kimi showed no request-level usage for the HOSTED-P1-P4-001 v2 analyst request (PROVIDER_TIMEOUT_ANALYST; reviewer never sent). Recorded at the full reservation so no budget is released.');
end $r$;
select l.status, l.settled_by, l.actual_usd, private.ai_committed_usd() as committed_usd
from private.ai_spend_ledger l join public.analyses a on a.id = l.analysis_id join public.cases c on c.id = a.case_id
where c.reference = 'HOSTED-P1-P4-001' and a.version = 2;
```

### A
```sql
-- BLOCK A (Stage 3C): enable ONE controlled staged analysis of HOSTED-P1-P4-001 (kimi-k3, USD 1 cap, USD 3 stop).
-- Refuses and changes nothing unless every check holds. Requires the v2 reservation to be reconciled first.
do $rre$
declare
  v_cfg private.ai_spend_config;
  v_price private.ai_model_prices;
  v_case public.cases;
  v_v2 public.analyses;
  v_v2_actual numeric;
  v_n integer;
  v_committed numeric;
  v_stop numeric;
  v_budget numeric;
begin
  if to_regprocedure('private.bdi_output_problems(public.analyses, public.analysis_status, jsonb)') is null then
    raise exception 'RRE_ACTIVATE: Stage 3B is not installed';
  end if;
  if to_regclass('private.analysis_jobs') is null then raise exception 'RRE_ACTIVATE: Stage 3C is not installed'; end if;
  if not exists (select 1 from private.analysis_worker_config where id and kick_enabled
                   and worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker')
     or not exists (select 1 from cron.job where jobname = 'rre-analysis-tick' and active) then
    raise exception 'RRE_ACTIVATE: the staged-analysis scheduler is not active';
  end if;
  -- the evaluation case: confirmed transcript, unchanged evidence, exactly the two preserved failed analyses
  select * into v_case from public.cases where reference = 'HOSTED-P1-P4-001';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: expected exactly one case HOSTED-P1-P4-001 (found %)', v_n; end if;
  if v_case.workflow_state <> 'SUBMITTED' then raise exception 'RRE_ACTIVATE: the case is %, not SUBMITTED', v_case.workflow_state; end if;
  if not exists (select 1 from public.case_transcript_heads where case_id = v_case.id) then
    raise exception 'RRE_ACTIVATE: HOSTED-P1-P4-001 has no confirmed transcript';
  end if;
  if (select count(*) from public.analyses where case_id = v_case.id) <> 2
     or not exists (select 1 from public.analyses where case_id = v_case.id and version = 1 and status = 'ERROR' and error like 'REJECTED by analysis contract%') then
    raise exception 'RRE_ACTIVATE: HOSTED-P1-P4-001 does not hold exactly the two preserved failed analyses';
  end if;
  select * into v_v2 from public.analyses where case_id = v_case.id and version = 2;
  if v_v2.status <> 'ERROR' or v_v2.error <> 'PIPELINE_ERROR: PROVIDER_TIMEOUT_ANALYST' then
    raise exception 'RRE_ACTIVATE: analysis v2 is not the preserved analyst timeout';
  end if;
  if v_case.evidence_version <> v_v2.evidence_version then raise exception 'RRE_ACTIVATE: the evidence changed since v2'; end if;
  select actual_usd into v_v2_actual from private.ai_spend_ledger where analysis_id = v_v2.id and status = 'RECONCILED';
  if v_v2_actual is null then raise exception 'RRE_ACTIVATE: reconcile the v2 reservation first (R1, or R2 if approved)'; end if;
  -- nothing in flight
  if exists (select 1 from public.analyses where status = 'PENDING') or exists (select 1 from public.cases where workflow_state = 'ANALYZING')
     or exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) then
    raise exception 'RRE_ACTIVATE: an analysis is in progress';
  end if;
  if exists (select 1 from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) then
    raise exception 'RRE_ACTIVATE: a spending reservation is RESERVED or HELD; reconcile it first';
  end if;
  if (select enabled from private.extraction_spend_config where id = 1) is distinct from false then
    raise exception 'RRE_ACTIVATE: screenshot extraction spending is not OFF';
  end if;
  -- spending configuration: one row, USD 1 cap, currently OFF
  if (select count(*) from private.ai_spend_config) <> 1 then raise exception 'RRE_ACTIVATE: expected exactly one spending configuration row'; end if;
  select * into v_cfg from private.ai_spend_config where id = true for update;
  if not found then raise exception 'RRE_ACTIVATE: no spending configuration row'; end if;
  if v_cfg.enabled then raise exception 'RRE_ACTIVATE: analysis spending is already ON'; end if;
  if v_cfg.max_reservation_usd <> 1 then raise exception 'RRE_ACTIVATE: the per-analysis cap is not USD 1 (found %)', v_cfg.max_reservation_usd; end if;
  -- prices: kimi-k3 as reviewed; the zero-cost fake row may stay active; nothing else active
  select * into v_price from private.ai_model_prices where model = 'kimi-k3' for update;
  if not found or v_price.input_usd_per_mtok <> 3 or v_price.output_usd_per_mtok <> 15 or v_price.max_output_tokens <> 8000 then
    raise exception 'RRE_ACTIVATE: the kimi-k3 price row is not the reviewed USD 3 / 15 per million tokens with an output cap of 8000';
  end if;
  if exists (select 1 from private.ai_model_prices where model = 'FAKE-PROVIDER-NOT-AI' and (input_usd_per_mtok <> 0 or output_usd_per_mtok <> 0)) then
    raise exception 'RRE_ACTIVATE: the FAKE-PROVIDER-NOT-AI row is not zero-priced';
  end if;
  if exists (select 1 from private.ai_model_prices where active and model not in ('kimi-k3', 'FAKE-PROVIDER-NOT-AI')) then
    raise exception 'RRE_ACTIVATE: another paid model is active';
  end if;
  -- allowance: committed must be exactly USD 1.1466 + the reconciled v2 amount; the stop is lowered to USD 3, never raised
  v_committed := private.ai_committed_usd();
  if v_committed <> 1.1466 + v_v2_actual then
    raise exception 'RRE_ACTIVATE: committed is USD %, expected USD % (1.1466 + v2 %)', v_committed, 1.1466 + v_v2_actual, v_v2_actual;
  end if;
  v_stop := least(v_cfg.stop_at_usd, 3);
  v_budget := least(v_cfg.budget_usd, 3);
  if v_committed + v_cfg.max_reservation_usd > v_stop then
    raise exception 'RRE_ACTIVATE: committed USD % leaves no room for a USD 1 analysis under the USD % stop', v_committed, v_stop;
  end if;
  update private.ai_model_prices set active = true where model = 'kimi-k3';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: activating kimi-k3 changed % rows', v_n; end if;
  update private.ai_spend_config set budget_usd = v_budget, stop_at_usd = v_stop, enabled = true, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: the configuration update changed % rows', v_n; end if;
  raise notice 'RRE_ACTIVATE: ON — start ONE analysis now (cap USD 1, stop USD %, committed USD %)', v_stop, v_committed;
end $rre$;
select enabled as analysis_spending_on, stop_at_usd as stop, private.ai_committed_usd() as committed,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on
from private.ai_spend_config where id = true;
```

### B
```sql
-- BLOCK B: everything OFF (paid analysis, screenshot extraction, queued stages). Safe any time, repeatable.
-- Normal use: after the analysis shows Completed, Failed or Interrupted. Emergency: at once (a request already sent
-- finishes and is recorded; no new request is sent).
do $rre$
declare v_n integer;
begin
  update private.ai_spend_config set enabled = false, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_DEACTIVATE: the analysis configuration update changed % rows', v_n; end if;
  update private.ai_model_prices set active = false where model = 'kimi-k3';
  update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1;
  perform private.analysis_queue_cleanup(); -- queued stages stop now (recorded as ERROR; nothing dispatched)
end $rre$;
select (select enabled from private.ai_spend_config where id = true) as analysis_spending_on,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on,
       (select count(*) from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) as stages_queued_or_running;
```

### C
```sql
-- BLOCK C (read-only): the newest analysis of HOSTED-P1-P4-001 — stages, durations, checkpoint, contract, spending.
with a as (select x.* from public.analyses x join public.cases c on c.id = x.case_id
           where c.reference = 'HOSTED-P1-P4-001' order by x.version desc limit 1),
g as (select array_agg(r.started_at order by r.started_at) s from private.provider_request_log r, a
      where r.purpose = 'GENERATE' and r.started_at >= a.created_at and r.started_at <= coalesce(a.completed_at, now()))
select a.version, a.status, a.prompt_version, a.output ->> 'contract_version' as contract, left(a.error, 300) as error,
  j.stage, j.state as job_state, j.last_code,
  substring(a.output -> 'recommendation' ->> 'strategy' from 'MOVE:\s*([A-Z_]+)') as move, a.ai_classification,
  l.status as ledger, l.settled_by, l.reserved_usd, l.actual_usd,
  l.analyst_input_tokens as a_in, l.analyst_output_tokens as a_out, l.reviewer_input_tokens as r_in, l.reviewer_output_tokens as r_out,
  round(extract(epoch from ((select min(al.at) from public.audit_log al where al.action = 'ANALYSIS_STAGE_CHECKPOINTED'
        and al.details ->> 'analysis_id' = a.id::text) - g.s[1]))::numeric, 1) as analyst_s,
  round(extract(epoch from (a.completed_at - g.s[2]))::numeric, 1) as reviewer_s,
  round(extract(epoch from (a.completed_at - a.created_at))::numeric, 1) as total_s,
  (select count(*) from private.analysis_checkpoints k where k.analysis_id = a.id) as checkpoints_kept,
  private.ai_committed_usd() as committed_usd
from a left join private.analysis_jobs j on j.analysis_id = a.id left join private.ai_spend_ledger l on l.analysis_id = a.id, g;
```

### T
```sql
-- BLOCK T (read-only): the timeline of the newest analysis (every stage event, from the audit trail)
select al.at, al.action, al.details - 'analysis_id' as details
from public.audit_log al
where al.details ->> 'analysis_id' = (select x.id::text from public.analyses x join public.cases c on c.id = x.case_id
                                      where c.reference = 'HOSTED-P1-P4-001' order by x.version desc limit 1)
order by al.at;
```

### O
```sql
-- BLOCK O (read-only): the final output for scoring (founder-only content)
select a.version, a.status, a.ai_classification, a.ai_proposed_message, a.output
from public.analyses a join public.cases c on c.id = a.case_id
where c.reference = 'HOSTED-P1-P4-001' order by a.version desc limit 1;
```

## V3 controlled analysis (3 Dec 2026): R2 applied (UNVERIFIED UPPER BOUND, USD 0.4407; committed USD 1.5873)
Block A (V3) limits the founder to ONE new paid reservation in 24 h (existing limit column); Block B restores 10.
Rehearsed: a second paid analysis of another case is refused (RATE_LIMITED).

### N
```sql
-- N (read-only): the v2 reconciliation is recorded as an UNVERIFIED UPPER BOUND, in the ledger and the audit trail
select l.status, l.settled_by, l.actual_usd, l.reconciliation_note,
  (select al.details ->> 'note' from public.audit_log al where al.action = 'AI_SPEND_RECONCILED'
     and al.details ->> 'analysis_id' = l.analysis_id::text order by al.at desc limit 1) as audit_note
from private.ai_spend_ledger l join public.analyses a on a.id = l.analysis_id join public.cases c on c.id = a.case_id
where c.reference = 'HOSTED-P1-P4-001' and a.version = 2;
```

### A2
```sql
-- BLOCK A (Stage 3C, V3): enable exactly ONE new paid reservation for the controlled analysis of HOSTED-P1-P4-001
-- (kimi-k3, USD 1 per-analysis cap, USD 3 cumulative stop). The existing founder rate limit is set to "one more reservation
-- in 24 hours", so a second paid analysis — of any case, including a reviewer-only retry — is refused by the database.
-- Refuses and changes nothing unless every check holds. Block B restores the limit to 10.
do $rre$
declare
  v_cfg private.ai_spend_config;
  v_price private.ai_model_prices;
  v_case public.cases;
  v_v2 public.analyses;
  v_v2_actual numeric;
  v_n integer;
  v_committed numeric;
  v_stop numeric;
  v_budget numeric;
  v_used integer;
  v_other integer;
begin
  if to_regprocedure('private.bdi_output_problems(public.analyses, public.analysis_status, jsonb)') is null then
    raise exception 'RRE_ACTIVATE: Stage 3B is not installed';
  end if;
  if to_regclass('private.analysis_jobs') is null then raise exception 'RRE_ACTIVATE: Stage 3C is not installed'; end if;
  if not exists (select 1 from private.analysis_worker_config where id and kick_enabled
                   and worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker')
     or not exists (select 1 from cron.job where jobname = 'rre-analysis-tick' and active) then
    raise exception 'RRE_ACTIVATE: the staged-analysis scheduler is not active';
  end if;
  -- the evaluation case: confirmed transcript, unchanged evidence, exactly the two preserved failed analyses
  select * into v_case from public.cases where reference = 'HOSTED-P1-P4-001';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: expected exactly one case HOSTED-P1-P4-001 (found %)', v_n; end if;
  if v_case.workflow_state <> 'SUBMITTED' then raise exception 'RRE_ACTIVATE: the case is %, not SUBMITTED', v_case.workflow_state; end if;
  if not exists (select 1 from public.case_transcript_heads where case_id = v_case.id) then
    raise exception 'RRE_ACTIVATE: HOSTED-P1-P4-001 has no confirmed transcript';
  end if;
  if (select count(*) from public.analyses where case_id = v_case.id) <> 2
     or not exists (select 1 from public.analyses where case_id = v_case.id and version = 1 and status = 'ERROR' and error like 'REJECTED by analysis contract%') then
    raise exception 'RRE_ACTIVATE: HOSTED-P1-P4-001 does not hold exactly the two preserved failed analyses';
  end if;
  select * into v_v2 from public.analyses where case_id = v_case.id and version = 2;
  if v_v2.status <> 'ERROR' or v_v2.error <> 'PIPELINE_ERROR: PROVIDER_TIMEOUT_ANALYST' then
    raise exception 'RRE_ACTIVATE: analysis v2 is not the preserved analyst timeout';
  end if;
  if v_case.evidence_version <> v_v2.evidence_version then raise exception 'RRE_ACTIVATE: the evidence changed since v2'; end if;
  select actual_usd into v_v2_actual from private.ai_spend_ledger where analysis_id = v_v2.id and status = 'RECONCILED';
  if v_v2_actual is null then raise exception 'RRE_ACTIVATE: reconcile the v2 reservation first (R1, or R2 if approved)'; end if;
  -- nothing in flight
  if exists (select 1 from public.analyses where status = 'PENDING') or exists (select 1 from public.cases where workflow_state = 'ANALYZING')
     or exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) then
    raise exception 'RRE_ACTIVATE: an analysis is in progress';
  end if;
  if exists (select 1 from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) then
    raise exception 'RRE_ACTIVATE: a spending reservation is RESERVED or HELD; reconcile it first';
  end if;
  if (select enabled from private.extraction_spend_config where id = 1) is distinct from false then
    raise exception 'RRE_ACTIVATE: screenshot extraction spending is not OFF';
  end if;
  -- spending configuration: one row, USD 1 cap, currently OFF
  if (select count(*) from private.ai_spend_config) <> 1 then raise exception 'RRE_ACTIVATE: expected exactly one spending configuration row'; end if;
  select * into v_cfg from private.ai_spend_config where id = true for update;
  if not found then raise exception 'RRE_ACTIVATE: no spending configuration row'; end if;
  if v_cfg.enabled then raise exception 'RRE_ACTIVATE: analysis spending is already ON'; end if;
  if v_cfg.max_reservation_usd <> 1 then raise exception 'RRE_ACTIVATE: the per-analysis cap is not USD 1 (found %)', v_cfg.max_reservation_usd; end if;
  if v_cfg.founder_attempts_24h <> 10 then raise exception 'RRE_ACTIVATE: the founder limit is % (expected the standing 10)', v_cfg.founder_attempts_24h; end if;
  -- reservations already made by this founder in the last 24 hours: the limit becomes that number + 1
  select count(*) into v_used from private.ai_spend_ledger where founder_id = v_v2.requested_by and created_at > now() - interval '24 hours';
  -- prices: kimi-k3 as reviewed; the zero-cost fake row may stay active; nothing else active
  select * into v_price from private.ai_model_prices where model = 'kimi-k3' for update;
  if not found or v_price.input_usd_per_mtok <> 3 or v_price.output_usd_per_mtok <> 15 or v_price.max_output_tokens <> 8000 then
    raise exception 'RRE_ACTIVATE: the kimi-k3 price row is not the reviewed USD 3 / 15 per million tokens with an output cap of 8000';
  end if;
  if exists (select 1 from private.ai_model_prices where model = 'FAKE-PROVIDER-NOT-AI' and (input_usd_per_mtok <> 0 or output_usd_per_mtok <> 0)) then
    raise exception 'RRE_ACTIVATE: the FAKE-PROVIDER-NOT-AI row is not zero-priced';
  end if;
  if exists (select 1 from private.ai_model_prices where active and model not in ('kimi-k3', 'FAKE-PROVIDER-NOT-AI')) then
    raise exception 'RRE_ACTIVATE: another paid model is active';
  end if;
  -- allowance: committed must be exactly USD 1.1466 + the reconciled v2 amount; the stop is lowered to USD 3, never raised
  v_committed := private.ai_committed_usd();
  if v_committed <> 1.1466 + v_v2_actual then
    raise exception 'RRE_ACTIVATE: committed is USD %, expected USD % (1.1466 + v2 %)', v_committed, 1.1466 + v_v2_actual, v_v2_actual;
  end if;
  v_stop := least(v_cfg.stop_at_usd, 3);
  v_budget := least(v_cfg.budget_usd, 3);
  if v_committed + v_cfg.max_reservation_usd > v_stop then
    raise exception 'RRE_ACTIVATE: committed USD % leaves no room for a USD 1 analysis under the USD % stop', v_committed, v_stop;
  end if;
  update private.ai_model_prices set active = true where model = 'kimi-k3';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: activating kimi-k3 changed % rows', v_n; end if;
  update private.ai_spend_config set budget_usd = v_budget, stop_at_usd = v_stop, founder_attempts_24h = v_used + 1, enabled = true, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: the configuration update changed % rows', v_n; end if;
  select count(*) into v_other from public.cases where workflow_state in ('SUBMITTED', 'PROSPECT_REPLIED', 'REANALYZING') and id <> v_case.id;
  raise notice 'RRE_ACTIVATE: ON for ONE reservation (founder limit % in 24 h, % already used; cap USD 1, stop USD %, committed USD %). % other case(s) are analysable: start only HOSTED-P1-P4-001.',
    v_used + 1, v_used, v_stop, v_committed, v_other;
end $rre$;
select enabled as analysis_spending_on, stop_at_usd as stop, private.ai_committed_usd() as committed,
       founder_attempts_24h as founder_limit_24h,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on
from private.ai_spend_config where id = true;
```

### B2
```sql
-- BLOCK B: everything OFF (paid analysis, screenshot extraction, queued stages). Safe any time, repeatable.
-- Normal use: after the analysis shows Completed, Failed or Interrupted. Emergency: at once (a request already sent
-- finishes and is recorded; no new request is sent).
do $rre$
declare v_n integer;
begin
  update private.ai_spend_config set enabled = false, founder_attempts_24h = 10, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_DEACTIVATE: the analysis configuration update changed % rows', v_n; end if;
  update private.ai_model_prices set active = false where model = 'kimi-k3';
  update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1;
  perform private.analysis_queue_cleanup(); -- queued stages stop now (recorded as ERROR; nothing dispatched)
end $rre$;
select (select enabled from private.ai_spend_config where id = true) as analysis_spending_on,
       (select founder_attempts_24h from private.ai_spend_config where id = true) as founder_limit_24h,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on,
       (select count(*) from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) as stages_queued_or_running;
```

### X
```sql
-- X (read-only): the confirmed transcript the analysis read (for checking every quote and its speaker)
select m.created_at, m.body
from public.case_transcript_heads h join public.case_messages m on m.id = h.message_id join public.cases c on c.id = h.case_id
where c.reference = 'HOSTED-P1-P4-001';
```

## V3 result and V4 reviewer-only recovery (3 Dec 2026)
V3: analyst completed and checkpointed (USD 0.0643, settled); Block B ran before the reviewer stage, so the queued reviewer was stopped
(SPENDING_DISABLED, nothing dispatched); checkpoint kept; committed USD 1.6516. Recovery blocks, rehearsed locally on this exact state:

### K
```sql
-- K (read-only): the V3 checkpoint — intact, valid, unexpired, compatible; V3 analyst duration and usage; recovery eligibility
with a as (select x.* from public.analyses x join public.cases c on c.id = x.case_id where c.reference = 'HOSTED-P1-P4-001' and x.version = 3)
select a.status as v3_status, j.stage, j.state as job_state, j.last_code,
  k.prompt_version, k.model, k.input_tokens as analyst_in, k.output_tokens as analyst_out,
  encode(sha256(convert_to(k.analyst_output::text, 'UTF8')), 'hex') = k.output_sha256 as digest_ok,
  k.analyst_output ->> 'analysis_status' as analyst_status, jsonb_typeof(k.analyst_output -> 'recommendation') = 'object' as has_recommendation,
  k.expires_at > now() as unexpired, to_char(k.expires_at, 'YYYY-MM-DD') as expires,
  (select evidence_version from public.cases where id = a.case_id) = a.evidence_version as evidence_unchanged,
  private.job_review_retry_problem(a.id) as recovery_problem,
  round(extract(epoch from ((select min(al.at) from public.audit_log al where al.action = 'ANALYSIS_STAGE_CHECKPOINTED' and al.details ->> 'analysis_id' = a.id::text)
    - (select min(r.started_at) from private.provider_request_log r where r.purpose = 'GENERATE' and r.started_at >= a.created_at)))::numeric, 1) as analyst_s,
  l.actual_usd as v3_actual_usd, private.ai_committed_usd() as committed_usd
from a left join private.analysis_jobs j on j.analysis_id = a.id left join private.analysis_checkpoints k on k.analysis_id = a.id
  left join private.ai_spend_ledger l on l.analysis_id = a.id;
```

### E
```sql
-- E (read-only): the reviewer-only reservation exactly as founder_retry_review computes it, and room under the USD 3 stop
with a as (select x.* from public.analyses x join public.cases c on c.id = x.case_id where c.reference = 'HOSTED-P1-P4-001' and x.version = 3),
m as (select coalesce(sum(octet_length(cm.body)), 0) as bytes, count(*) as n from a, public.case_messages cm
      where cm.case_id = a.case_id and cm.id::text in (select e ->> 'id' from jsonb_array_elements(a.evidence_manifest -> 'messages') e)),
est as (select private.ai_estimate_usd(m.bytes, m.n::int, jsonb_array_length(a.evidence_manifest -> 'screenshots'),
          (select p from private.ai_model_prices p where model = 'kimi-k3'), (select p from private.ai_model_prices p where model = 'kimi-k3'),
          (select cfg from private.ai_spend_config cfg where id)) as e from a, m)
select (e ->> 'reviewer_input_bound')::int as reviewer_input_bound,
  ceil(((e ->> 'reviewer_input_bound')::numeric * 3 + 8000 * 15) / 1000000 * 10000) / 10000 as reviewer_reservation_usd,
  private.ai_committed_usd() as committed_usd,
  private.ai_committed_usd() + ceil(((e ->> 'reviewer_input_bound')::numeric * 3 + 8000 * 15) / 1000000 * 10000) / 10000 <= 3 as fits_under_3
from est;
```

### AR
```sql
-- BLOCK A-R (Stage 3C, V4): enable exactly ONE paid reservation for the reviewer-only recovery of HOSTED-P1-P4-001 v3
-- (reuses the v3 analyst checkpoint; no analyst request). kimi-k3, USD 1 cap, USD 3 cumulative stop. The founder limit is set
-- to "one more reservation in 24 hours". Refuses and changes nothing unless every check holds. Block B restores 10.
do $rre$
declare
  v_cfg private.ai_spend_config;
  v_price private.ai_model_prices;
  v_case public.cases;
  v_v2 public.analyses;
  v_v2_actual numeric;
  v_n integer;
  v_committed numeric;
  v_stop numeric;
  v_budget numeric;
  v_used integer;
  v_other integer;
begin
  if to_regprocedure('private.bdi_output_problems(public.analyses, public.analysis_status, jsonb)') is null then
    raise exception 'RRE_ACTIVATE: Stage 3B is not installed';
  end if;
  if to_regclass('private.analysis_jobs') is null then raise exception 'RRE_ACTIVATE: Stage 3C is not installed'; end if;
  if not exists (select 1 from private.analysis_worker_config where id and kick_enabled
                   and worker_url = 'https://aqwdwswpmbnzmkvyuqil.supabase.co/functions/v1/analysis-worker')
     or not exists (select 1 from cron.job where jobname = 'rre-analysis-tick' and active) then
    raise exception 'RRE_ACTIVATE: the staged-analysis scheduler is not active';
  end if;
  -- the evaluation case: confirmed transcript, unchanged evidence, exactly the two preserved failed analyses
  select * into v_case from public.cases where reference = 'HOSTED-P1-P4-001';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: expected exactly one case HOSTED-P1-P4-001 (found %)', v_n; end if;
  if v_case.workflow_state <> 'SUBMITTED' then raise exception 'RRE_ACTIVATE: the case is %, not SUBMITTED', v_case.workflow_state; end if;
  if not exists (select 1 from public.case_transcript_heads where case_id = v_case.id) then
    raise exception 'RRE_ACTIVATE: HOSTED-P1-P4-001 has no confirmed transcript';
  end if;
  if (select count(*) from public.analyses where case_id = v_case.id) <> 3
     or not exists (select 1 from public.analyses where case_id = v_case.id and version = 1 and status = 'ERROR' and error like 'REJECTED by analysis contract%')
     or not exists (select 1 from public.analyses where case_id = v_case.id and version = 2 and status = 'ERROR' and error = 'PIPELINE_ERROR: PROVIDER_TIMEOUT_ANALYST') then
    raise exception 'RRE_ACTIVATE: HOSTED-P1-P4-001 does not hold exactly v1, v2 and v3 as preserved';
  end if;
  select * into v_v2 from public.analyses where case_id = v_case.id and version = 3;   -- v3 (variable name kept)
  if v_v2.status <> 'ERROR' or v_v2.error <> 'PIPELINE_ERROR: SPENDING_DISABLED'
     or not exists (select 1 from private.analysis_jobs where analysis_id = v_v2.id and stage = 'REVIEWER' and state = 'FAILED' and last_code = 'SPENDING_DISABLED') then
    raise exception 'RRE_ACTIVATE: v3 is not the reviewer stage stopped by SPENDING_DISABLED';
  end if;
  if private.job_review_retry_problem(v_v2.id) is not null then
    raise exception 'RRE_ACTIVATE: a reviewer-only recovery of v3 is not possible: %', private.job_review_retry_problem(v_v2.id);
  end if;
  if not exists (select 1 from private.analysis_checkpoints k where k.analysis_id = v_v2.id and k.expires_at > now()
                   and k.prompt_version = 'rre-7a-bdi-analyst-v9+reviewer-v8' and k.model = 'kimi-k3'
                   and encode(sha256(convert_to(k.analyst_output::text, 'UTF8')), 'hex') = k.output_sha256) then
    raise exception 'RRE_ACTIVATE: the v3 checkpoint is missing, expired, of another prompt or model, or fails its digest';
  end if;
  if v_case.evidence_version <> v_v2.evidence_version then raise exception 'RRE_ACTIVATE: the evidence changed since v3'; end if;
  select sum(actual_usd) into v_v2_actual from private.ai_spend_ledger l join public.analyses x on x.id = l.analysis_id
  where x.case_id = v_case.id and x.version in (2, 3) and l.status in ('RECONCILED', 'SETTLED');
  -- nothing in flight
  if exists (select 1 from public.analyses where status = 'PENDING') or exists (select 1 from public.cases where workflow_state = 'ANALYZING')
     or exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) then
    raise exception 'RRE_ACTIVATE: an analysis is in progress';
  end if;
  if exists (select 1 from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) then
    raise exception 'RRE_ACTIVATE: a spending reservation is RESERVED or HELD; reconcile it first';
  end if;
  if (select enabled from private.extraction_spend_config where id = 1) is distinct from false then
    raise exception 'RRE_ACTIVATE: screenshot extraction spending is not OFF';
  end if;
  -- spending configuration: one row, USD 1 cap, currently OFF
  if (select count(*) from private.ai_spend_config) <> 1 then raise exception 'RRE_ACTIVATE: expected exactly one spending configuration row'; end if;
  select * into v_cfg from private.ai_spend_config where id = true for update;
  if not found then raise exception 'RRE_ACTIVATE: no spending configuration row'; end if;
  if v_cfg.enabled then raise exception 'RRE_ACTIVATE: analysis spending is already ON'; end if;
  if v_cfg.max_reservation_usd <> 1 then raise exception 'RRE_ACTIVATE: the per-analysis cap is not USD 1 (found %)', v_cfg.max_reservation_usd; end if;
  if v_cfg.founder_attempts_24h <> 10 then raise exception 'RRE_ACTIVATE: the founder limit is % (expected the standing 10)', v_cfg.founder_attempts_24h; end if;
  -- reservations already made by this founder in the last 24 hours: the limit becomes that number + 1
  select count(*) into v_used from private.ai_spend_ledger where founder_id = v_v2.requested_by and created_at > now() - interval '24 hours';
  -- prices: kimi-k3 as reviewed; the zero-cost fake row may stay active; nothing else active
  select * into v_price from private.ai_model_prices where model = 'kimi-k3' for update;
  if not found or v_price.input_usd_per_mtok <> 3 or v_price.output_usd_per_mtok <> 15 or v_price.max_output_tokens <> 8000 then
    raise exception 'RRE_ACTIVATE: the kimi-k3 price row is not the reviewed USD 3 / 15 per million tokens with an output cap of 8000';
  end if;
  if exists (select 1 from private.ai_model_prices where model = 'FAKE-PROVIDER-NOT-AI' and (input_usd_per_mtok <> 0 or output_usd_per_mtok <> 0)) then
    raise exception 'RRE_ACTIVATE: the FAKE-PROVIDER-NOT-AI row is not zero-priced';
  end if;
  if exists (select 1 from private.ai_model_prices where active and model not in ('kimi-k3', 'FAKE-PROVIDER-NOT-AI')) then
    raise exception 'RRE_ACTIVATE: another paid model is active';
  end if;
  -- allowance: committed must be exactly USD 1.1466 + the reconciled v2 amount; the stop is lowered to USD 3, never raised
  v_committed := private.ai_committed_usd();
  if v_committed <> 1.1466 + v_v2_actual then
    raise exception 'RRE_ACTIVATE: committed is USD %, expected USD % (1.1466 + v2 + v3 %)', v_committed, 1.1466 + v_v2_actual, v_v2_actual;
  end if;
  v_stop := least(v_cfg.stop_at_usd, 3);
  v_budget := least(v_cfg.budget_usd, 3);
  if v_committed + v_cfg.max_reservation_usd > v_stop then
    raise exception 'RRE_ACTIVATE: committed USD % leaves no room for a USD 1 analysis under the USD % stop', v_committed, v_stop;
  end if;
  update private.ai_model_prices set active = true where model = 'kimi-k3';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: activating kimi-k3 changed % rows', v_n; end if;
  update private.ai_spend_config set budget_usd = v_budget, stop_at_usd = v_stop, founder_attempts_24h = v_used + 1, enabled = true, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: the configuration update changed % rows', v_n; end if;
  select count(*) into v_other from public.cases where workflow_state in ('SUBMITTED', 'PROSPECT_REPLIED', 'REANALYZING') and id <> v_case.id;
  raise notice 'RRE_ACTIVATE: ON for ONE reservation (founder limit % in 24 h, % already used; cap USD 1, stop USD %, committed USD %). Use ONLY "Retry the review only" on HOSTED-P1-P4-001 (% other case(s) are analysable).',
    v_used + 1, v_used, v_stop, v_committed, v_other;
end $rre$;
select enabled as analysis_spending_on, stop_at_usd as stop, private.ai_committed_usd() as committed,
       founder_attempts_24h as founder_limit_24h,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on
from private.ai_spend_config where id = true;
```

### C4
```sql
-- BLOCK C4 (read-only, reviewer-only run): the newest analysis of HOSTED-P1-P4-001 — stages, durations, checkpoint, contract, spending.
with a as (select x.* from public.analyses x join public.cases c on c.id = x.case_id
           where c.reference = 'HOSTED-P1-P4-001' order by x.version desc limit 1),
g as (select array_agg(r.started_at order by r.started_at) s from private.provider_request_log r, a
      where r.purpose = 'GENERATE' and r.started_at >= a.created_at and r.started_at <= coalesce(a.completed_at, now()))
select a.version, a.status, a.prompt_version, a.output ->> 'contract_version' as contract, left(a.error, 300) as error,
  j.stage, j.state as job_state, j.last_code,
  substring(a.output -> 'recommendation' ->> 'strategy' from 'MOVE:\s*([A-Z_]+)') as move, a.ai_classification,
  l.status as ledger, l.settled_by, l.reserved_usd, l.actual_usd,
  l.analyst_input_tokens as a_in, l.analyst_output_tokens as a_out, l.reviewer_input_tokens as r_in, l.reviewer_output_tokens as r_out,
  (select analyst_reused_from from private.ai_spend_ledger where analysis_id = a.id) as reuses_analyst_of,
  round(extract(epoch from (a.completed_at - g.s[1]))::numeric, 1) as reviewer_s,
  round(extract(epoch from (a.completed_at - a.created_at))::numeric, 1) as total_s,
  (select count(*) from private.analysis_checkpoints k where k.analysis_id in (a.id, (select analyst_reused_from from private.ai_spend_ledger where analysis_id = a.id))) as checkpoints_kept,
  private.ai_committed_usd() as committed_usd
from a left join private.analysis_jobs j on j.analysis_id = a.id left join private.ai_spend_ledger l on l.analysis_id = a.id, g;
```
