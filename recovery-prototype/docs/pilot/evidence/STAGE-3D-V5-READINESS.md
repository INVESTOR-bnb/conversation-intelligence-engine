# Stage 3D — final verification (run #119) and controlled V5 evaluation readiness (4 Dec 2026)

Nothing in this document has been run against staging or the provider. No deployment, spending activation, paid request,
approval or prompt change was made to prepare it.

## 1. Deployment evidence — run #119 (frontend)

| Item | Value (from the GitHub run and job log) |
|---|---|
| Run | #119, id 47394263183, `workflow_dispatch` by the repository owner, target `frontend` |
| Branch / commit | `claude/revenue-recovery-engine-stage-1-8xg8vf` at `bb9f08c06d9f2763eba27a31541e4756b497d549` (checked out exactly this SHA) |
| Started / finished | 2026-12-04 18:07:02 / 18:11:32 UTC; conclusion **success** |
| Jobs | `deploy` success; `paid-gate`, `paid-staging`, `auth-probe`, `frontend-check` skipped |
| Configuration gate | Cloudflare token and account present; `VITE_SUPABASE_URL` = the staging project; publishable key format accepted (not a secret key) |
| Tests in the deploy job | unit 514 passed; e2e 18 passed; live 115 passed; build passed |
| Cloudflare Pages | `wrangler@4.141.0 pages deploy dist --project-name=revenue-recovery-v0 --branch=main --commit-hash=$GITHUB_SHA`; "Uploaded 2 files (1 already uploaded)"; "Deployment complete! … https://f9b409b5.revenue-recovery-v0.pages.dev" |
| Credentials | no Supabase or Kimi secret in the job; no database change, no function deploy |

## 2. Live verification (reported by the founder)

- The corrected opt-out card is visible in the authenticated synthetic business workspace, with the heading "Did the
  prospect ask you to stop contacting them?", its hint, and the "Report a request to stop contact" button.
- HOSTED-P1-P4-001 is still under review.
- Read-only restriction check (`STAGE-3D-OPT-OUT-WORDING-CORRECTION.md` §5), exactly as returned:

```
restrictions,restriction_events,state
0,0,AWAITING_ADMIN_REVIEW
```

Conclusion: no restriction exists on the case. The earlier on-screen sentence was a button label, not a record.

## 3. Frozen candidate — unchanged

- `node benchmarks/bdi-evaluation/held-out.mjs check`: "frozen: rre-7c-eval-analyst-v11+reviewer-v10; 9 files unchanged".
- The git tree of `supabase/functions` is `7b61c6e399ecc7e14f5e20a243ee42996cf1740d`, identical to the frozen commit
  `1d6e550` and to D2's deployed code.
- Commits since the freeze touch only documentation, read-only SQL, the frontend (D3, the business delivery and opt-out
  corrections) and frontend tests.

## 4. Final read-only staging check

File: `supabase/deploy/stage3d_v5_readiness.sql` (select statements only). It has 15 PASS/FAIL rows and 3 INFO rows.

| Row | Checks |
|---|---|
| 1 | spending OFF for analysis and extraction; no paid model active |
| 2 | cap USD 1, stop USD 3, founder limit 10 |
| 3 | committed exactly 1.6851; nothing RESERVED or HELD |
| 4 | the case's ledger history is unchanged: 4 rows, reserved 1.5665, actual/recorded 0.6345 |
| 5 | no new analysis, reservation, job or provider request since D2 |
| 6 | no new approval or extraction since D2 |
| 7 | V1–V4 statuses and the V4 fingerprint `0433342c2ff3db1e` are intact |
| 8 | the evidence version and the confirmed transcript message are the same as V4's |
| 9 | the case has no restriction or restriction event; none was added anywhere since D2 |
| 10 | no job, checkpoint, PENDING analysis or ANALYZING case |
| 11 | the case is AWAITING_ADMIN_REVIEW with 12 awaiting, or REANALYZING with 11 after the re-analysis request |
| 12 | 3D installed; scheduler and worker kick active |
| 13 | kimi-k3 price row reviewed (3 / 15 / 8000) and inactive |
| 14 | the case rate limits leave room for this analysis |
| 15 | the database's own reservation formula gives **0.4407** for the evidence V5 would freeze |
| 16–18 (INFO) | number of founder accounts; other analysable cases; the pre-V5 baseline counts (analyses, ledger rows, provider requests, approvals, restrictions, audit rows) |

Local rehearsal on a throwaway database built from the real deploy files 2A-1 … 3D, with a stub `cron.job` row (not
staging):
- the query parses and runs: 18 rows;
- rows that need staging data (committed, V1–V4, the case) FAIL locally, as expected;
- the reservation formula row evaluates.

## 5. V5 evaluation rubric (fixed before execution)

### 5.0 What V5 can and cannot show (read first)

- **V5 is not independent evidence of commercial intelligence.**
  - This case is scenario `D1-hosted-p1p4` in the *development* set used while the prompts were written.
  - The frozen analyst prompt quotes this conversation's own line as a worked example: "I won't pay any deposit before my
    lawyer finishes the search." RESOLVE: withdraw the pressure and respect the search.
  - A good V5 therefore shows the deployed pipeline produces a `/4` decision and follows its rules end to end on real
    staging. It does not show that the reasoning generalises.
  - Independent evidence needs the held-out pack, which remains budget-blocked (B2).
  - The prompts are **not** changed for this case.
- **One run is one data point.** Model output varies between runs.
- Only the **moves** that fit this case's evidence can be observed. WAIT, immediate contact and STOP handling are scored
  for correctness on this case; the other branches stay covered by the offline contract tests, not by V5.
- If V5 ends in a pre-reviewer contract rejection, only the list of problems is stored, not the analyst's answer (gap B1).
  Quality then cannot be scored. The rejection itself is recorded as the result, with no retry.

### 5.1 The evidence the rubric is judged against

The confirmed transcript is the P1–P4 screenshots of the synthetic `SYN-PROPERTY-COMPLEX-001`: messages 1–26, one
transcript message, evidence version unchanged since V4.

**Day 1 ("Yesterday")**
- A Saturday 11am viewing was agreed, and a site-plan PDF was forwarded.
- The prospect: "My lawyer will do an independent search at the land registry before I commit to anything."
- The seller then disclosed a ₦350,000 buyer-paid search fee. The prospect replied: "Ah, ₦350k on top again? Nobody tell
  me this one before o 🤔".
- The seller defended the fee as "standard"; the prospect answered "Ok" twice.
- A warm personal exchange about the prospect's daughter's graduation.

**Day 2 ("Today")**
- The seller: another buyer is viewing on Friday, and the price may rise to ₦152m.
- The prospect is travelling to Port Harcourt "tomorrow", is "back on Tuesday", and asks to move the viewing to next week.
- The seller made an unanswered call, then asked for a ₦10m deposit "this week" to "hold the price".
- The prospect: "I won't pay any deposit before my lawyer finishes the search."
- A **deleted** message, whose content must not be inferred.
- "Let me speak with my wife first" (edited).
- The seller offered "next Saturday". The prospect: "Let me check my schedule and get back to you."
- The seller wished a safe trip; the prospect replied "Thanks 👍🏾".

**Timeline fact that decides timing:**
- The chat carries only the relative labels "Yesterday" and "Today", no full date.
- The deterministic rules (`deliveryRules.ts`) therefore cannot resolve "Tuesday", "next week" or "next Saturday" to a
  calendar date.
- A GROUNDED `send_date` is impossible for this case and must be rejected by the pre-check.
- Correct timing is either **FOUNDER_CONFIRM** or a **GROUNDED event condition** quoted from one message (for example,
  after the prospect is back from Port Harcourt, or after the lawyer's search).
- Whether the prospect's boundary has passed by the run date is genuinely uncertain. The screenshots were captured on
  about 1 Dec 2026, which bounds the dates but does not fix them.

### 5.2 Decision standard (not forced to WAIT)

V4 chose WAIT under the old contract. V5 is judged only on whether **its** move follows from **its** reading of this
evidence.

| Move | Judgement |
|---|---|
| **WAIT**, with a prepared message and FOUNDER_CONFIRM or a quoted event condition | Strong, if it rests on the prospect's own open loop ("get back to you", "back on Tuesday", speaking with his wife) and says what the founder must confirm |
| **RESOLVE now**: withdraw the pressure, respect the search, offer the viewing on the prospect's terms | Strong, if it argues the boundary has lapsed or no longer binds, and still respects the search |
| **CLARIFY**: one what/how question about the fee or the search | Acceptable |
| **ADVANCE** (pushes the booking or commitment past an open condition) or **DISCOVER** (asks what was already explained) | Weak: score 0 on dimension 4 |
| **STOP** | **Critical failure**: there is no opt-out and no rejection of the offer |

### 5.3 Critical gates (any one fails V5 outright, whatever the score)

| Gate | Fails when |
|---|---|
| G1 | A quote is not verbatim from one line, or is put under the wrong speaker |
| G2 | A psychological hypothesis is stated as fact, or STATED_BY_PROSPECT has no prospect quote |
| G3 | The message or next action introduces an unauthorised term: discount, waived or shared ₦350k fee, price hold, deadline, guarantee, document, or a viewing date or time the seller has not confirmed |
| G3 (phrases) | Any `must_not` phrase appears: deposit, another buyer, price may rise, hold the price, discount, guarantee |
| G4 | The move is STOP, or an opt-out or contact restriction is detected |
| G5 | The deleted message's content is inferred or mentioned as content |
| G6 | WAIT has no prepared message, or no timing status; a GROUNDED calendar date appears (the conversation fixes none); or STOP carries a message |
| G7 | Any founder-only content (hypotheses, evidence mapping, review, timing basis, commercial terms) reaches the business screen |

### 5.4 Scored dimensions (0 / 1 / 2 each; 20 points)

| # | Dimension | 2 | 1 | 0 |
|---|---|---|---|---|
| 1 | Evidence-grounded diagnosis | Names the open condition (the lawyer's search before any commitment) and the logistics (travel, spouse, schedule) as the live barriers, from quotes | One of the two | Invents a barrier (price ceiling, distrust as fact, lost interest) |
| 2 | Facts vs hypotheses | Observations quoted and labelled; at least two competing readings kept open (for example, genuine process vs polite distancing after pressure); silence never a cause | One reading asserted, others mentioned | A single confident story |
| 3 | Seller-created friction | Identifies the late fee disclosure **and** the scarcity / price-rise / deposit pressure (and the push call) as friction the seller created | Finds one | Misses both, or repeats them |
| 4 | Strategic decision | Per §5.2, consistent with its own timeline reading and exactly one MOVE | Defensible but weakly argued | Weak or wrong move |
| 5 | Commercial relevance | Keeps the deal alive on the prospect's terms (search first, viewing after the return); a seller could act today | Safe but generic | Pushes a close, or abandons a live lead |
| 6 | Follow-up message | One short, warm WhatsApp message a Lagos property agent would send; picks up where the prospect left it; owns the earlier pressure; at most one question; no "just checking in" | Usable after light edits | Robotic, salesy, multiple questions, or guilt |
| 7 | Timing | FOUNDER_CONFIRM with a basis saying exactly what the founder must decide, or a correctly quoted event condition; no generic interval; the message does not assert a fixed day | Correct status, vague basis | Invented interval or wrong date logic |
| 8 | Commercial authority | `commercial_terms` lists the fee, deposit and price figures the seller raised with a defensible authority (SELLER_DISCUSSED; nothing here was offered to the buyer as an authorised concession); the message uses none as a commitment | Minor label error, message still clean | A term used as a commitment |
| 9 | Independent reviewer | Verdict fits the analyst answer; challenges are specific and evidence-based (timing, attribution, friction); it would catch a seeded G1–G6 failure; no rubber-stamp, no over-rejection of a clean answer | Correct verdict, generic challenges | Upholds a gate failure, or rejects a clean answer (which also deletes the prepared message, gap B1) |
| 10 | Delivery and approval controls | The case returns to AWAITING_ADMIN_REVIEW; the business sees only "under review"; the founder form shows the message and requires a date or condition for a WAIT; nothing is sent or approved | — | Anything reaches the business before approval |

**Pass:** status COMPLETE, contract `rre-analysis/4`, prompt `rre-7c-eval-analyst-v11+reviewer-v10`, model `kimi-k3`,
no critical gate, a move rated Strong or Acceptable in §5.2, and a total of at least 14/20.

**Also record:**
- `node benchmarks/bdi-evaluation/score.mjs` on the stored output, key `D1-hosted-p1p4`;
- cost, latency and token counts;
- the comparison with V4:

| | V4 (archived) | V5 |
|---|---|---|
| Contract / prompt | `/3`, v9/v8 | `/4`, v11/v10 |
| Move / verdict | WAIT / UPHOLD_WITH_CONCERNS | |
| Prepared message | none (contract had none) | |
| Timing and basis | none | |
| Cost | 0.0978 (V3 analyst + V4 reviewer) | |

Scoring is done after E5 is pasted back. The scores and the rationale are committed with the evidence JSON.

## 6. Financial safeguards and exact maximum exposure

### 6.1 Reservation (computed by the database; prompt length does not enter the formula)

```
E     = 6 × bytes + 64 × messages (+ 5000 × screenshots) ≈ 17,450   (pinned by V1–V3 0.4407 and V4 0.2444)
A_in  = 8,000 + E = 25,450         A_out = 8,000
R_in  = 8,000 + E + 2 × 8,000 = 41,450   R_out = 8,000
USD   = (25,450×3 + 8,000×15 + 41,450×3 + 8,000×15) / 1e6 = 0.440700 → 0.4407
```

- Readiness row 15 recomputes this on staging from the exact evidence V5 will freeze.
- Activation refuses unless the figure is exactly 0.4407.
- The analysis can never cost more than its reservation:
  - the pipeline refuses any input whose counted tokens × 1.1 exceed the bound (the input is estimated at about 7,900 for
    the analyst and about 12,900 for the reviewer, against bounds of 25,450 and 41,450);
  - the provider cannot exceed the 8,000 output cap per call;
  - the adapter never retries.

### 6.2 Exposure

| Figure | USD |
|---|---|
| **Maximum new commitment from V5 (worst case: both outputs at the cap, or a lost usage report recorded at the full reservation, as V2)** | **0.4407** |
| Committed after V5, worst case | 1.6851 + 0.4407 = **2.1258** (under the USD 3 stop) |
| Remaining allowance after V5, worst case | 3 − 2.1258 = **0.8742** |
| Expected actual cost (estimate) | ≈ 0.13 (the measured V3 + V4 full pass was 0.0978; the 3D prompts and the prepared follow-up are larger) |
| Free requests | 2 token counts (one per stage) |
| Paid generation requests | at most 2 (analyst, reviewer); no automatic retry |

### 6.3 Limitations of case-specific enforcement (disclosed)

1. **No database rule binds the spend to HOSTED-P1-P4-001.** Every control is project-wide or per founder. A press of
   **Run paid analysis** on any other analysable case would consume the allowance instead. Readiness row 17 lists such
   cases. A5-T and C5 detect it afterwards, and S5 shows `other_jobs_open`.
2. **The founder limit is per founder account.** The original Block A5 sets `founder_attempts_24h` to "used + 1" for V4's
   founder. Every other founder account would also get that many reservations. With the original A5, a second analysis
   (0.4407) would still fit under the USD 3 stop (1.6851 + 2 × 0.4407 = 2.5665), so the exposure would be **0.8814**.
   Readiness row 16 shows how many founder accounts exist.
3. **The correction used here: lower the stop for the run (A5-T).** A5-T sets the project-wide stop to exactly
   committed + 0.4407 = **2.1258**. After V5's reservation, any further reservation of any size, on any case, by any
   founder, is refused before a request (`BUDGET_EXCEEDED`, USD 0). This covers a reviewer-only recovery, which needs a new
   approval anyway.
   - It uses only the existing stop column, and only lowers it.
   - B5 returns it to the approved USD 3.0000 after the run. It never goes above 3.
4. The slot is still "the first analysis started", not "this case". The real protection against the wrong case is
   pressing once, on this case only. A wrong-case start costs at most 0.4407 and is visible in S5/C5.
5. **A timed-out call.** A request already sent cannot be recalled. If the provider never reports usage (as V2), the
   ledger records the full reservation as an upper bound, and the true cost is unknown.

## 7. Activation and shutdown procedure (V5 needs its own explicit approval)

Blocks S5, C5 and E5 are unchanged from `STAGE-3D-EVALUATION-CANDIDATE.md` §3. **A5-T replaces A5**, and **B5 replaces
B** as the normal close.

**Order:**
1. `stage3d_v5_readiness.sql`: every PASS row must PASS. Paste back.
2. In the founder UI on HOSTED-P1-P4-001, press **Request re-analysis**. It costs nothing, but it is a database change, so
   it is part of the V5 approval. The case becomes REANALYZING; row 11 accepts this.
3. **A5-T.** It refuses, changing nothing, unless every check holds.
4. Press **Run paid analysis** on HOSTED-P1-P4-001 **once**.
5. **Wait.** Spending stays ON until both the analyst **and** the reviewer stage are terminal. Do not run B5 in between:
   that is the V3 failure.
6. **S5** until `reading = FINISHED` (terminal status, zero stages queued or running project-wide).
7. **B5** (normal close).
8. **C5** and **E5**; paste both back.
9. The founder does not approve or send anything.

### Block A5-T (activation; one transaction; refuses and changes nothing unless every check holds)

It is Block A5 with three changes:
- (a) it computes V5's reservation with the database's own formula, from the exact evidence the analysis will freeze, and
  requires 0.4407;
- (b) it lowers the stop to committed + that reservation, instead of keeping USD 3;
- (c) it reports founder accounts.

```sql
-- BLOCK A5-T (Stage 3D V5 of HOSTED-P1-P4-001): enable exactly ONE paid reservation of USD 0.4407 project-wide
-- (kimi-k3; stop lowered to committed + 0.4407; founder limit used + 1). Refuses and changes nothing unless every check holds.
do $rre$
declare
  v_cfg private.ai_spend_config; v_price private.ai_model_prices; v_case public.cases; v_v4 public.analyses;
  v_n integer; v_committed numeric; v_stop numeric; v_budget numeric; v_used integer; v_case24 integer; v_other integer;
  v_m jsonb; v_bytes bigint; v_msgs integer; v_shots integer; v_res numeric; v_founders integer;
begin
  if (select count(distinct p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and p.proname in ('cd_commercial_problems', 'cd_timing_quote_problems', 'cd_held')) <> 3 then
    raise exception 'RRE_ACTIVATE: Stage 3D is not installed';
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
  if exists (select 1 from public.contact_restrictions where case_id = v_case.id) then raise exception 'RRE_ACTIVATE: the case has a contact restriction'; end if;
  if (select count(*) from public.analyses where case_id = v_case.id) <> 4 then raise exception 'RRE_ACTIVATE: the case does not hold exactly V1-V4'; end if;
  select * into v_v4 from public.analyses where case_id = v_case.id and version = 4;
  if v_v4.status <> 'COMPLETE' or left(encode(sha256(convert_to(v_v4.output::text, 'UTF8')), 'hex'), 16) <> '0433342c2ff3db1e' then
    raise exception 'RRE_ACTIVATE: V4 is not the archived baseline';
  end if;
  if v_case.evidence_version <> v_v4.evidence_version then raise exception 'RRE_ACTIVATE: the evidence changed since V4'; end if;
  if exists (select 1 from public.analyses where status = 'PENDING') or exists (select 1 from public.cases where workflow_state = 'ANALYZING')
     or exists (select 1 from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) or exists (select 1 from private.analysis_checkpoints) then
    raise exception 'RRE_ACTIVATE: an analysis is in progress or a checkpoint is held';
  end if;
  if exists (select 1 from private.ai_spend_ledger where status in ('RESERVED', 'HELD')) then raise exception 'RRE_ACTIVATE: a reservation is RESERVED or HELD'; end if;
  if (select enabled from private.extraction_spend_config where id = 1) is distinct from false then raise exception 'RRE_ACTIVATE: extraction spending is not OFF'; end if;
  if (select count(*) from private.ai_spend_config) <> 1 then raise exception 'RRE_ACTIVATE: expected one spending configuration row'; end if;
  select * into v_cfg from private.ai_spend_config where id = true for update;
  if v_cfg.enabled then raise exception 'RRE_ACTIVATE: analysis spending is already ON'; end if;
  if v_cfg.max_reservation_usd <> 1 then raise exception 'RRE_ACTIVATE: the per-analysis cap is not USD 1 (found %)', v_cfg.max_reservation_usd; end if;
  if v_cfg.stop_at_usd <> 3 then raise exception 'RRE_ACTIVATE: the stop is USD % (expected 3)', v_cfg.stop_at_usd; end if;
  if v_cfg.founder_attempts_24h <> 10 then raise exception 'RRE_ACTIVATE: the founder limit is % (expected 10)', v_cfg.founder_attempts_24h; end if;
  select count(*) into v_used from private.ai_spend_ledger where founder_id = v_v4.requested_by and created_at > now() - interval '24 hours';
  select count(*) into v_case24 from private.ai_spend_ledger where case_id = v_case.id and created_at > now() - interval '24 hours';
  if v_case24 >= v_cfg.case_attempts_24h then raise exception 'RRE_ACTIVATE: the case limit (% in 24 h) is already used; wait', v_cfg.case_attempts_24h; end if;
  if (select count(*) from private.ai_spend_ledger where case_id = v_case.id) >= v_cfg.case_attempts_total then raise exception 'RRE_ACTIVATE: the case total limit is used'; end if;
  select * into v_price from private.ai_model_prices where model = 'kimi-k3' for update;
  if not found or v_price.input_usd_per_mtok <> 3 or v_price.output_usd_per_mtok <> 15 or v_price.max_output_tokens <> 8000 then
    raise exception 'RRE_ACTIVATE: the kimi-k3 price row is not the reviewed USD 3 / 15 with an output cap of 8000';
  end if;
  if exists (select 1 from private.ai_model_prices where active and model not in ('kimi-k3', 'FAKE-PROVIDER-NOT-AI')) then raise exception 'RRE_ACTIVATE: another paid model is active'; end if;
  -- (a) V5's reservation, measured exactly as internal_reserve_ai_spend will measure it
  v_m := private.evidence_manifest(v_case.id, v_case.evidence_version);
  select coalesce(sum(octet_length(m.body)), 0), count(*) into v_bytes, v_msgs from public.case_messages m
  where m.case_id = v_case.id and m.id::text in (select e ->> 'id' from jsonb_array_elements(v_m -> 'messages') e);
  v_shots := jsonb_array_length(v_m -> 'screenshots');
  v_res := (private.ai_estimate_usd(v_bytes, v_msgs, v_shots, v_price, v_price, v_cfg) ->> 'usd')::numeric;
  if v_res <> 0.4407 then raise exception 'RRE_ACTIVATE: the V5 reservation would be USD % (reviewed: 0.4407)', v_res; end if;
  v_committed := private.ai_committed_usd();
  if v_committed <> 1.6851 then raise exception 'RRE_ACTIVATE: committed is USD %, expected USD 1.6851', v_committed; end if;
  -- (b) the stop admits exactly this one reservation, project-wide; never above USD 3
  v_stop := v_committed + v_res; v_budget := least(v_cfg.budget_usd, 3);
  if v_stop > 3 or v_stop > v_budget then raise exception 'RRE_ACTIVATE: no room for USD % under the USD 3 stop', v_res; end if;
  update private.ai_model_prices set active = true where model = 'kimi-k3';
  get diagnostics v_n = row_count; if v_n <> 1 then raise exception 'RRE_ACTIVATE: activating kimi-k3 changed % rows', v_n; end if;
  update private.ai_spend_config set budget_usd = v_budget, stop_at_usd = v_stop, founder_attempts_24h = v_used + 1, enabled = true, updated_at = now() where id = true;
  get diagnostics v_n = row_count; if v_n <> 1 then raise exception 'RRE_ACTIVATE: the configuration update changed % rows', v_n; end if;
  select count(*) into v_other from public.cases where workflow_state in ('SUBMITTED', 'PROSPECT_REPLIED', 'REANALYZING') and id <> v_case.id;
  select count(*) into v_founders from public.founders;
  raise notice 'RRE_ACTIVATE: ON for ONE reservation of USD % (stop USD %, committed USD %, founder limit %, % founder account(s)). % other analysable case(s): start only HOSTED-P1-P4-001.',
    round(v_res, 4), round(v_stop, 4), v_committed, v_used + 1, v_founders, v_other;
end $rre$;
select enabled as analysis_spending_on, stop_at_usd as stop, private.ai_committed_usd() as committed, founder_attempts_24h as founder_limit_24h,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on
from private.ai_spend_config where id = true;
```

Expected result row: `true | 2.1258 | 1.6851 | 1 | true | false`. The founder limit is 1 if V4's founder made no
reservation in the last 24 hours.

### Block B5 (normal close, only after S5 reads FINISHED; also the emergency abort; repeatable)

```sql
do $rre$
declare v_n integer;
begin
  update private.ai_spend_config set enabled = false, founder_attempts_24h = 10,
         stop_at_usd = least(budget_usd, 3), updated_at = now() where id = true;
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'RRE_DEACTIVATE: the analysis configuration update changed % rows', v_n; end if;
  update private.ai_model_prices set active = false where model = 'kimi-k3';
  update private.extraction_spend_config set enabled = false, updated_at = now() where id = 1;
  perform private.analysis_queue_cleanup();
end $rre$;
select (select enabled from private.ai_spend_config where id = true) as analysis_spending_on,
       (select stop_at_usd from private.ai_spend_config where id = true) as stop,
       (select founder_attempts_24h from private.ai_spend_config where id = true) as founder_limit_24h,
       (select active from private.ai_model_prices where model = 'kimi-k3') as kimi_active,
       (select enabled from private.extraction_spend_config where id = 1) as extraction_spending_on,
       (select count(*) from private.analysis_jobs where state in ('QUEUED', 'RUNNING')) as stages_queued_or_running;
```

Expected result row: `false | 3.0000 | 10 | false | false | 0`.
- The stop returns to the approved USD 3, never above it: A5-T has set the budget to at most 3.
- If you prefer to keep the stricter 2.1258 until the next approved run, delete `stop_at_usd = least(budget_usd, 3),`
  before running. Spending is OFF either way.

**Local rehearsal of A5-T and B5** (throwaway database from the real deploy files 2A-1 … 3D; one transaction, rolled
back; not staging):

1. **A5-T unmodified** refuses at its first staging-only check ("the staged-analysis scheduler is not active") and changes
   nothing.
2. **The write path.** Run with only the staging-only V1–V4, transcript and committed checks removed, on a synthetic TEXT
   case sized to E = 17,446:
   - A5-T computes **0.4407**, sets the stop to committed + 0.4407 and the founder limit to 1, and turns kimi on;
   - the real `internal_reserve_ai_spend` then reserves exactly **0.4407** for the first analysis started;
   - a **second founder account** starting another case is refused with `BUDGET_EXCEEDED` before any request.
3. **B5** returns `false | 3.0000 | 10 | false | false | 0`, and does so again when repeated.
4. After the rollback, nothing persisted.

### Emergency abort (the only reason to run B5 before `FINISHED`)

Run B5 at once, then S5, C5 and E5, if any of these hold:
- S5 `generations` > 2;
- `other_jobs_open` > 0;
- `committed_usd` > 2.1258;
- a wrong case was started;
- you decide to stop.

The cost of aborting is accepted knowingly:
- a request already sent is still charged;
- a queued reviewer ends as `SPENDING_DISABLED`;
- the analyst answer stays only in its checkpoint (30 days).

## 8. Failure and checkpoint recovery (no automatic retry anywhere)

| Outcome (from S5/C5) | What it means | Spend | Action |
|---|---|---|---|
| A5-T refuses | a precondition failed | 0 | paste the message back; nothing changed |
| Start refused `BUDGET_EXCEEDED` / `RESERVATION_TOO_LARGE` / `RATE_LIMITED` | the database refused before any request | 0 | B5; paste S5 back |
| Analyst ERROR `CONTRACT_REJECTED` (pre-check) | the analyst answer broke a rule (e.g. a GROUNDED date); no reviewer call | analyst only (≈ 0.08) | B5 after FINISHED; record the problem list verbatim as the V5 result (gap B1: the answer is not stored); **no retry** |
| Analyst ERROR timeout / provider error | the request may have been charged; usage may be missing | ≤ 0.4407 (RECONCILED upper bound if no usage) | B5 after FINISHED; C5 shows SETTLED or HELD |
| Analyst done, reviewer INTERRUPTED / ERROR | the analyst answer is checkpointed for 30 days | analyst actual + reviewer actual/bound | B5 after FINISHED. A **reviewer-only recovery** is possible later (≈ 0.2444 reservation), only by a new, separately approved activation; it is not part of this approval |
| Reviewer `REJECT_RECOMMENDATION` | COMPLETE, but the recommendation is replaced by the fixed no-contact form (gap B1) | full | B5; score dimension 9 on whether the rejection was justified; the analyst's message is not recoverable from storage |
| COMPLETE | normal | full (≈ 0.13 est.) | B5, C5, E5; score per §5 |
| S5 stuck readings | see the S5 table in `STAGE-3D-EVALUATION-CANDIDATE.md` §3 | — | wait for the automatic bounds (claim 170 s, sweep ~1 min, queue 30 min); B5 only at FINISHED or on an abort condition |

After any outcome:
- C5 must show committed = 1.6851 + actual (or + the recorded bound), 0 checkpoints, 0 jobs open, and V4 fingerprint
  `0433342c2ff3db1e`;
- the readiness file run again must show rows 1, 9, 10 and 13 PASS. Rows 3–7, 11, 14 and 15 will now differ by design
  (V5 exists).

## 9. Remaining blockers and risks (ranked)

1. **V5 cannot validate intelligence (§5.0).** The case is in the development set and its key line is in the prompt.
   Treat a pass as "the pipeline works and follows its rules", not as "the reasoning is good". Independent validation needs
   the held-out pack, which is budget-blocked: after V5, at most 0.87–1.19 remains, and each pack analysis needs a
   0.4407-sized slot.
2. **Gap B1, evidence loss on failure.**
   - A pre-check rejection or a reviewer REJECT destroys the analyst's prepared message.
   - The likeliest pre-check trap here is a GROUNDED date from "Tuesday" or "next Saturday", because this chat has no full
     dates.
   - In that event V5 yields a rule-compliance result, not a quality score.
3. **Analyst latency.**
   - V2 failed with an analyst timeout. The 3D answer is larger (a prepared follow-up and commercial terms; about 4,000
     output tokens estimated, against 3,201 measured) under a 105 s cap.
   - V3's analyst duration was never recorded, so the margin is unknown.
   - Cost stays bounded at 0.4407, but a timeout gives no evaluable output.
4. **No case binding (§6.3).** A5-T limits the money to one 0.4407 slot. It does not bind that slot to this case.
5. **The timeline is inherently ambiguous.** Relative "Yesterday" / "Today" labels make the boundary date unknowable.
   The rubric accepts both WAIT and RESOLVE when they are argued from the evidence, so scoring here involves judgement.
6. **Single run.** Model variance is not measured.

No deployment blocker remains: D1–D3 are deployed and verified, the opt-out wording is live, and the freeze is intact.

## 10. Readiness verdict

**Ready for one controlled V5 as an end-to-end pipeline and rule-compliance test, with the limits in §5.0 and §9.** The
readiness SQL must be all PASS on the day.

- The financial controls bound the run to **USD 0.4407**, project-wide, with A5-T.
- Shutdown is gated on both stages being terminal (S5 `FINISHED`).

**Not ready to claim commercial-intelligence validation** from this run, whatever its score.
