# V4 baseline — the reference result before Stage 3D (archived 3 Dec 2026; verified figures added 3 Dec 2026)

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
| V4 reviewer actual cost | **USD 0.0335** (settled by REPORTED_USAGE; reserved USD 0.2444) | BLOCK V4, founder report |
| Checkpoint reuse | **confirmed**: V4 reuses the analyst of version 3; V4 analyst tokens null (analyst not paid twice) | BLOCK V4 |
| Checkpoint deletion | **confirmed**: 0 checkpoints left; 0 jobs open | BLOCK V4 |
| Ledger settlement | **confirmed**: V4 `SETTLED` by `REPORTED_USAGE` | BLOCK V4 |
| V4 output fingerprint | `output_sha256_16` = **`0433342c2ff3db1e`** | BLOCK V4 |

## Verified BLOCK V4 results (archived exactly as reported; V4 is not to be repeated)

| Version | Status | Error | Ledger | Settled / basis | Reserved USD | Actual / recorded USD | Tokens | Notes |
|---|---|---|---|---|---|---|---|---|
| V1 | ERROR | — | SETTLED | actual | — | **0.0960** | — | |
| V2 | ERROR | `PROVIDER_TIMEOUT_ANALYST` | RECONCILED | recorded | — | **0.4407** | — | **UNVERIFIED UPPER BOUND**: the provider never reported usage; the full reservation was recorded. The true cost is at most this and is not known. |
| V3 | ERROR | `SPENDING_DISABLED` | SETTLED | actual | — | **0.0643** | analyst in 5415 / out 3201 | analyst checkpoint kept for V4 |
| V4 | COMPLETE | — | SETTLED | REPORTED_USAGE | **0.2444** | **0.0335** | analyst null (reused) · reviewer in 5042 / out 1221 | prompt `rre-7a-bdi-analyst-v9+reviewer-v8`, contract `rre-analysis/3`, move `WAIT`, verdict `UPHOLD_WITH_CONCERNS`, reuses analyst of version 3, 0 checkpoints left, 0 jobs open, output `0433342c2ff3db1e` |

| Case and project totals | USD |
|---|---|
| Historical reservations (case, V1–V4) | **1.5665** |
| Recorded actual and reconciled (case, V1–V4) | **0.6345** |
| Project-wide committed (under the USD 3 stop) | **1.6851** |
| Remaining internal allowance (3 − 1.6851) | **1.3149** |
| Combined V3 analyst + V4 reviewer (one full analysis, split across a recovery) | **0.0978** |

Arithmetic check (independent of the database):
- V3 analyst: 5415 × $3/M + 3201 × $15/M = 0.016245 + 0.048015 = **0.064260 → 0.0643**.
- V4 reviewer: 5042 × $3/M + 1221 × $15/M = 0.015126 + 0.018315 = **0.033441 → 0.0335**.
- Case actuals: 0.0960 + 0.4407 + 0.0643 + 0.0335 = **0.6345** ✓. Committed: 1.6516 (before V4) + 0.0335 = **1.6851** ✓; 3 − 1.6851 = **1.3149** ✓.
- V3 + V4: 0.0643 + 0.0335 = **0.0978** ✓ — the first measured cost of one complete analyst + reviewer pass on this case.
- The case's committed share includes V2's 0.4407, an upper bound; the measured cost of a full pass (0.0978) is about 22% of it.

## Why V4 is the baseline for Stage 3D

V4 decided `WAIT` and, under the Stage 3B contract, carried **no message**: the prospect would hear nothing unless the founder wrote
one. That is the behaviour the founder's strategic correction removes. Under Stage 3D the same decision must carry a prepared
message and an evidence-grounded sending date or condition (or a founder-confirmed timing), checked by the reviewer and approved
by the founder. A future 3D run on the same case is compared against V4 on: the move, the verdict, the prepared message, the timing
and its grounding, and cost.

V4 itself stays approvable after 3D, but **not without a time** (correction 3D-2): a `/3` WAIT carries no prepared timing, and
releasing its message with none would tell the business "send now" while the decision says wait. `founder_approve` therefore asks
the founder for a date or condition for every WAIT (unless the review rejected the recommendation), and any earlier WAIT that was
already approved with a message and no time is held from the business (shown as under review, sending refused) until the founder
approves it again with a time. V4's stored rows are not changed.

## BLOCK V4 (read-only; changes nothing) — already run; kept for the record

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
