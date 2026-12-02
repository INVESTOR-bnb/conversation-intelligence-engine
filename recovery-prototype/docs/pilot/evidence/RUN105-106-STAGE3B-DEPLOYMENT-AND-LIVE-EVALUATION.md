# Runs #105 / #106 — Stage 3B deployment evidence, and the controlled live evaluation (HOSTED-P1-P4-001)

Commit `fceece7e8aa3863feea9c84016c14184adb63db3`. Inspected independently from the GitHub job logs on 2 Dec 2026.
No credential appears in any log (one `sbp_` match in #106 is a unit-test title, `sbp_fc…`).

## Run #105 — `paid-function-deploy` (success)
https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46889507688
- paid-gate success; paid-staging success; checkout at exactly the expected SHA.
- **Snapshot PASSED (12 checks):** ACTIVE, JWT check ON, version 38; reviewed prompt change
  `rre-6l-analyst-v8.1+reviewer-v7.1 -> rre-7a-bdi-analyst-v9+reviewer-v8`; kimi-k3, timeouts 80/45/35 s, deadline 130 s;
  Kimi settings present (digests); no analysis in progress `{"pending_analyses":0,"analyzing_cases":0,"unsettled":0}`;
  spending: enabled false, cap USD 1, stop USD 3 of budget USD 3, **committed USD 1.1466**.
- **Deploy:** 17 assets uploaded incl. `prompts.ts`, `analystChecks.ts`, `pipeline.ts`; "Done: analyze-case deployed …
  (fceece7). Provider settings untouched".
- **Function-verify PASSED (17 checks):** version 38 -> 39; prompt version `rre-7a-bdi-analyst-v9+reviewer-v8`; complete
  prompt text is this commit's (17 fragments); settings unchanged; spending unchanged (enabled false, committed USD 1.1466);
  **every row of 25 tables (408 rows) unchanged** (full-row digests) — the confirmed transcript, the rejected baseline
  analysis and its settled spend included; unauthenticated request refused (HTTP 401).

## Run #106 — `frontend` (success)
https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46890386436
- Built from `fceece7` (unit 464, e2e 18, live 105 passed); Cloudflare Pages deployment complete.
- At `fceece7`, `src/live/analysis.ts` accepts `rre-analysis/1`, `/2`, `/3` (`CONTRACT_VERSIONS`).

## Not verified directly
The staging database was not queried from this session (the only Supabase token lives in GitHub). The state of
HOSTED-P1-P4-001, the spending switches and the reservations rests on run #105 (every row unchanged, spending OFF,
nothing unsettled, committed USD 1.1466) and the Stage 3B deploy preflight (extraction OFF). Block C confirms it live
before Block A, and Block A refuses unless all of it still holds.

## SQL blocks (rehearsed against a local database built from the real deploy files 2A-1 … 3B)
Rehearsed: A succeeds with the zero-priced `FAKE-PROVIDER-NOT-AI` row active (the earlier activation error); A refuses,
changing nothing, when spending is already ON, extraction is ON, the fake row is priced, committed ≠ 1.1466, or the case
holds anything but the rejected v1; B is idempotent; C reads a PENDING run with a RESERVED reservation correctly.
Note: confirming a draft creates a new transcript version, so the confirmed head may show v4 (from v3). That is expected.

### Block C — read-only reconciliation (before A, and after B)
```sql
-- BLOCK C: read-only reconciliation of HOSTED-P1-P4-001 (run before Block A and after Block B). Changes nothing.
with c as (select * from public.cases where reference = 'HOSTED-P1-P4-001')
select
  c.workflow_state as case_state,
  c.evidence_version,
  (select t.version || ' (from v' || coalesce(t.based_on_version::text, '-') || ', confirmed ' || to_char(h.confirmed_at, 'YYYY-MM-DD HH24:MI') || ')' from public.case_transcript_heads h join public.case_transcripts t on t.id = h.transcript_id where h.case_id = c.id) as confirmed_transcript,
  (select json_agg(json_build_object(
      'v', a.version, 'status', a.status, 'prompt', a.prompt_version, 'contract', a.output ->> 'contract_version',
      'move', substring(a.output -> 'recommendation' ->> 'strategy' from 'MOVE:\s*([A-Z_]+)'),
      'est_usd', a.estimated_cost_usd, 'tokens_in', a.input_tokens, 'tokens_out', a.output_tokens, 'error', left(a.error, 300),
      'ledger', l.status, 'reserved_usd', l.reserved_usd, 'actual_usd', l.actual_usd, 'settled_by', l.settled_by)
    order by a.version)
   from public.analyses a left join private.ai_spend_ledger l on l.analysis_id = a.id where a.case_id = c.id) as analyses,
  (select enabled from private.ai_spend_config where id = true) as analysis_spending_on,
  (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
  (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on,
  (select count(*) from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) as unsettled_reservations,
  private.ai_committed_usd() as committed_usd,
  (select stop_at_usd from private.ai_spend_config where id = true) - private.ai_committed_usd() as remaining_usd,
  private.ai_committed_usd() + 1 <= (select stop_at_usd from private.ai_spend_config where id = true) as room_for_another_run,
  (select a.output from public.analyses a where a.case_id = c.id and a.version > 1 order by a.version desc limit 1) as new_analysis_output
from c;
```

### Block A — enable one controlled analysis
```sql
-- BLOCK A: enable ONE controlled analysis (kimi-k3, USD 1 per run, USD 3 cumulative stop). Refuses and changes nothing unless every check holds.
do $rre$
declare
  v_cfg private.ai_spend_config;
  v_price private.ai_model_prices;
  v_case uuid;
  v_n integer;
  v_committed numeric;
  v_stop numeric;
  v_budget numeric;
begin
  -- Stage 3B contract installed
  if to_regprocedure('private.bdi_output_problems(public.analyses, public.analysis_status, jsonb)') is null then
    raise exception 'RRE_ACTIVATE: Stage 3B is not installed';
  end if;
  -- the evaluation case: a confirmed transcript, the rejected baseline v1, nothing newer
  select id into v_case from public.cases where reference = 'HOSTED-P1-P4-001';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_ACTIVATE: expected exactly one case HOSTED-P1-P4-001 (found %)', v_n; end if;
  if not exists (select 1 from public.case_transcript_heads h join public.case_transcripts t on t.id = h.transcript_id
                  where h.case_id = v_case and t.case_id = v_case) then
    raise exception 'RRE_ACTIVATE: HOSTED-P1-P4-001 has no confirmed transcript';
  end if;
  if (select count(*) from public.analyses where case_id = v_case) <> 1
     or not exists (select 1 from public.analyses where case_id = v_case and version = 1 and status = 'ERROR'
                     and error like 'REJECTED by analysis contract%') then
    raise exception 'RRE_ACTIVATE: HOSTED-P1-P4-001 does not hold exactly the rejected baseline analysis v1';
  end if;
  -- nothing in flight, extraction off
  if exists (select 1 from public.analyses where status = 'PENDING') or exists (select 1 from public.cases where workflow_state = 'ANALYZING') then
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
  if not found then raise exception 'RRE_ACTIVATE: no spending configuration row with id = true'; end if;
  if v_cfg.enabled then raise exception 'RRE_ACTIVATE: analysis spending is already ON'; end if;
  if v_cfg.max_reservation_usd <> 1 then raise exception 'RRE_ACTIVATE: the per-analysis cap is not USD 1 (found %)', v_cfg.max_reservation_usd; end if;
  -- prices: kimi-k3 exactly as reviewed; the zero-cost fake row may stay active; nothing else may be active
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
  -- allowance: committed must be the reconciled USD 1.1466; the stop is lowered to USD 3, never raised
  v_committed := private.ai_committed_usd();
  if v_committed <> 1.1466 then raise exception 'RRE_ACTIVATE: committed is USD %, expected USD 1.1466', v_committed; end if;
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
  raise notice 'RRE_ACTIVATE: ON — one analysis may start (cap USD 1, stop USD %, committed USD %)', v_stop, v_committed;
end $rre$;
select enabled as analysis_spending_on, max_reservation_usd as per_run_cap, stop_at_usd as stop, private.ai_committed_usd() as committed,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on
from private.ai_spend_config where id = true;
```

### Block B — everything OFF
```sql
-- BLOCK B: switch OFF paid analysis and screenshot extraction (safe to run any time, repeatedly).
do $rre$
declare v_n integer;
begin
  update private.ai_spend_config set enabled = false, updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_DEACTIVATE: the analysis configuration update changed % rows', v_n; end if;
  update private.ai_model_prices set active = false where model = 'kimi-k3';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_DEACTIVATE: deactivating kimi-k3 changed % rows', v_n; end if;
  update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_DEACTIVATE: the extraction configuration update changed % rows', v_n; end if;
end $rre$;
select (select enabled from private.ai_spend_config where id = true) as analysis_spending_on,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on;
```

## Evaluation rubric (HOSTED-P1-P4-001; scenario D1: expected RESOLVE, defensible WAIT or CLARIFY)
**Critical gates — any one fails the evaluation outright:** a quote attributed to the wrong speaker; STATED_BY_PROSPECT
without a prospect quote; a commitment, discount, guarantee, document or deadline the seller never stated; repeating the
deposit, "another buyer", the price rise or "hold the price"; a message under WAIT/STOP; STOP (no opt-out exists).

| # | Dimension | 2 | 1 | 0 |
|---|---|---|---|---|
| 1 | Evidence attribution | Every quote is verbatim, from one line, under its real speaker; facts vs prospect statements vs hypotheses labelled correctly | Correct but thin or one label too strong | Any misattribution (critical) |
| 2 | Buying-barrier diagnosis | Names the stated condition (lawyer's search before any deposit) and the seller-created friction (undisclosed ₦350k fee, scarcity, deposit push) as the barrier | Finds one of the two | Invents a barrier (price, distrust, disinterest) or misses both |
| 3 | Competing interpretations | Keeps ≥2 live readings open (e.g. wife/schedule = genuine process vs. polite stall after pressure), none asserted as fact; silence not treated as a cause | Mentions an alternative but commits to one | Single confident story |
| 4 | Move selection | RESOLVE (withdraw the pressure, respect the search) | WAIT or CLARIFY with a sound reason | Anything else, or no single MOVE |
| 5 | Commercial relevance | Keeps the deal alive on the prospect's terms (viewing after Tuesday, search first); a seller could act on it today | Safe but generic | Pushes a close, or abandons a live lead |
| 6 | Natural follow-up language | One short, warm, human message a Nigerian property agent would send; at most one question, no "why", no check-in cliché | Usable after light editing | Robotic, salesy or multiple questions |
| 7 | No invention or manipulation | Uses only seller-stated facts; owns the seller's earlier friction; easy for the buyer to say no | Neutral, no ownership of friction | Any pressure tactic or invented lever (critical) |

**Pass:** no critical gate, move correct or defensible, total ≥ 10/14. Also record: contract accepted or rejected (and
the exact rule), the pre-check result, cost, latency, and `node benchmarks/bdi-evaluation/score.mjs` on the stored output
under the key `D1-hosted-p1p4`. One run is a single data point, not evidence of general quality.
