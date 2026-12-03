# V4 baseline — the reference result before Stage 3D (archived 3 Dec 2026)

V4 is preserved unchanged as the baseline for Stage 3D. Nothing in Stage 3D modifies a stored analysis, ledger row, checkpoint or
audit entry: the 3D migration adds columns and replaces functions only, and judges `rre-analysis/1`–`/3` exactly as before.

## What is known (reported by the founder after the run)

| Item | Value | Source |
|---|---|---|
| Case | `HOSTED-P1-P4-001` (synthetic) | procedure AR / C4 |
| V4 kind | reviewer-only recovery of V3 (`founder_retry_review`): V3's checkpointed analyst answer, a new reviewer call | procedure AR |
| Result | `COMPLETE` | founder report |
| Prompt version | `rre-7a-bdi-analyst-v9+reviewer-v8` | founder report |
| Contract | `rre-analysis/3` (no prepared follow-up existed then) | code at commit 4380027 |
| Internal decision (MOVE) | `WAIT` | founder report |
| Reviewer verdict | `UPHOLD_WITH_CONCERNS` | founder report |
| After V4 (Block B) | spending OFF, founder limit 10, kimi inactive, extraction OFF, 0 stages queued or running | founder report |
| Committed before V4 | USD 1.6516 (V1–V3, incl. the R2 UNVERIFIED UPPER BOUND USD 0.4407) | evidence RUN108-109, V3 |
| V4 reviewer reservation | ≈ USD 0.244 (estimate E) | evidence RUN108-109, E |
| V4 reviewer actual cost | **NOT YET RECEIVED** (projected USD 0.03–0.06) | pending BLOCK V4 |
| Checkpoint reuse | expected: V4 ledger `analyst_reused_from` = V3, V4 analyst tokens 0 or empty — **NOT YET CONFIRMED** | pending BLOCK V4 |
| Checkpoint deletion | expected: 0 checkpoints left for V3 and V4 (deleted on completion) — **NOT YET CONFIRMED** | pending BLOCK V4 |
| Ledger settlement | expected: V4 `SETTLED` by reported usage, no `RESERVED` row — **NOT YET CONFIRMED** | pending BLOCK V4 |

**The exact V4 figures are pending.** They are not inferred here: the founder runs BLOCK V4 (read-only) and pastes the rows.

## Why V4 is the baseline for Stage 3D

V4 decided `WAIT` and, under the Stage 3B contract, carried **no message**: the prospect would hear nothing unless the founder wrote
one. That is the behaviour the founder's strategic correction removes. Under Stage 3D the same decision must carry a prepared
message and an evidence-grounded sending date or condition (or a founder-confirmed timing), checked by the reviewer and approved
by the founder. A future 3D run on the same case is compared against V4 on: the move, the verdict, the prepared message, the timing
and its grounding, and cost.

V4 itself stays approvable after 3D: `founder_approve` requires a sending time only for an analysis whose output has a
`follow_up` (only `/4` outputs can), so a `/3` WAIT is released exactly as before.

## BLOCK V4 (read-only; changes nothing)

Paste into the Supabase SQL Editor (staging) and send back all rows. Checked to parse and run on a database built from the real
deploy files 2A-1 … 3C (staging today) and after 3D; not run against staging by Claude.

```sql
-- BLOCK V4 (read-only; changes nothing): the V4 baseline and the financial reconciliation of V1-V4 for HOSTED-P1-P4-001.
-- Row 1 per analysis version: status, prompt, contract, move, verdict, ledger settlement, tokens, reuse, checkpoint, output digest.
with c as (select id from public.cases where reference = 'HOSTED-P1-P4-001'),
v as (select a.* from public.analyses a, c where a.case_id = c.id)
select v.version, v.status::text, v.prompt_version, v.output ->> 'contract_version' as contract,
  substring(v.output -> 'recommendation' ->> 'strategy' from 'MOVE:\s*([A-Z_]+)') as move,
  v.output -> 'adversarial_review' ->> 'verdict' as verdict, left(v.error, 120) as error,
  l.status::text as ledger, l.settled_by::text, l.reserved_usd, l.actual_usd,
  l.analyst_input_tokens as a_in, l.analyst_output_tokens as a_out, l.reviewer_input_tokens as r_in, l.reviewer_output_tokens as r_out,
  (select x.version from public.analyses x where x.id = l.analyst_reused_from) as reuses_analyst_of_version,
  (select count(*) from private.analysis_checkpoints k where k.analysis_id = v.id) as checkpoints_left,
  (select count(*) from private.analysis_jobs j where j.analysis_id = v.id and j.state in ('QUEUED', 'RUNNING')) as jobs_open,
  case when v.output is not null then left(encode(sha256(convert_to(v.output::text, 'UTF8')), 'hex'), 16) end as output_sha256_16
from v left join private.ai_spend_ledger l on l.analysis_id = v.id
union all
-- Final row: totals for the case and the project-wide committed amount under the USD 3 stop (version = null).
select null, 'TOTAL', null, null, null, null, null,
  string_agg(distinct l.status::text, ','), null, sum(l.reserved_usd), sum(l.actual_usd),
  sum(l.analyst_input_tokens), sum(l.analyst_output_tokens), sum(l.reviewer_input_tokens), sum(l.reviewer_output_tokens),
  null, (select count(*) from private.analysis_checkpoints k where k.analysis_id in (select id from v)),
  (select count(*) from private.ai_spend_ledger where status = 'RESERVED'),
  'committed ' || private.ai_committed_usd()::text
from v join private.ai_spend_ledger l on l.analysis_id = v.id
order by 1 nulls last;
```

Reading it:
- the V4 row: `status COMPLETE`, `contract rre-analysis/3`, `move WAIT`, `verdict UPHOLD_WITH_CONCERNS`, `ledger SETTLED`,
  `a_in`/`a_out` 0 or empty and `reuses_analyst_of_version 3` (checkpoint reused, analyst not paid twice), `r_in`/`r_out` and `actual_usd`
  = the reviewer's measured usage and cost, `checkpoints_left 0`, `jobs_open 0`;
- the V3 row: `actual_usd` 0.0643 (analyst only), `checkpoints_left 0`;
- the TOTAL row: the case's reserved and actual sums, `jobs_open` here = RESERVED ledger rows project-wide (must be 0), and the
  committed amount under the USD 3 stop (expected 1.6516 + V4 actual).
- Record `output_sha256_16` of V4: it fingerprints the baseline output.
