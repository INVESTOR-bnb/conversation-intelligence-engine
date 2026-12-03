# Stage 3D — Commercial decision delivery (WAIT = a prepared, timed message)

**Status:** implemented offline and tested with free CI only. **Not deployed. No paid request. Spending OFF, extraction OFF.**
V1–V4, the transcript, the evidence version, the stored prompts and the financial history are unchanged. V4 is the baseline
(`docs/pilot/evidence/V4-BASELINE.md`); its exact reviewer cost and settlement are still pending the founder's read-only BLOCK V4.

## 1. The correction
Under Stage 3B a `WAIT` carried no message, so a buyer who set a boundary ("I'm back on Tuesday") heard nothing unless the founder
wrote something. Now **WAIT never withholds the message; it times it**:
- the analyst prepares the follow-up message *and* when to send it, grounded in the conversation, or hands the timing to the
  founder when the conversation does not fix it;
- the reviewer checks the message and the timing separately;
- the founder approves both;
- the business gets only the approved message, the approved date/time or condition, a copy button, and a way to submit the
  prospect's reply. The rule shown with it: *send this only if the prospect has not replied by then; if they have, add the
  reply instead*.

`STOP` still carries no message, now or later. Nothing is sent automatically and nothing is scheduled externally.

## 2. Output contract `rre-analysis/4` (database: `private.cd_output_problems`)
`/4` = `/3` + `recommendation.follow_up`. Every earlier rule still applies: `/4` is judged on its `/3` form, with the follow-up
removed, by the Stage 2A and 3B rules, and then by the 3D rules. `/1`–`/3` are judged exactly as before.

| Rule | Detail |
|---|---|
| WAIT needs a follow-up | required when status COMPLETE, move WAIT and verdict not REJECT; forbidden otherwise (STOP, other moves, INSUFFICIENT_EVIDENCE, a rejected recommendation) |
| Shape | keys `message, send_date, send_time, condition, timing_basis, timing_quote, timing_status`; message 1–1000 characters, at most one question |
| GROUNDED | a `send_date` (a real YYYY-MM-DD date) or an event `condition`; `timing_quote` must appear verbatim in this analysis's evidence; the date may not be before the analysis's local date in the **business time zone** |
| FOUNDER_CONFIRM | used when the timing is vague, the day the words were written is unknown or ambiguous, or a date would be a guess; carries no date or time (a condition is allowed); `timing_basis` says what the founder must decide |
| Time | HH:MM (24 h), only with a date |
| Proposed message | equals `follow_up.message` for a WAIT; a WAIT without a follow-up carries none; a REJECT carries none |
| Commercial authority | discount, refund, guarantee, warranty, waive, free of charge / for free, price reduction, reduce / lower / hold the price, reserve it for you, instalment(s), payment plan, no deposit / without a deposit, cashback: refused in any outgoing message unless the term appears in the evidence |

The pipeline pre-checks the same rules before the paid reviewer call (`analystChecks.ts: followUpProblems`), with the same
wording, so a certain rejection costs one call, not two. The database remains the authority.

## 3. Time
- `businesses.time_zone` (IANA, validated): default `Africa/Lagos`, configurable per business. The analysis context sent to
  both models carries the business's local date, weekday and time zone.
- Every evidence message now carries `captured_at`: when RRE stored it (the frozen snapshot's `created_at`), never a guessed chat
  time. A missing or unreadable value is passed as null.
- Relative dates ("Friday", "next week", "after payday") are counted from the day the words were **written** (a chat date
  header or timestamp, or bounded by `captured_at`), never from the analysis date. When that day is unknown or ambiguous (a
  pasted chat without timestamps, 03/04), the timing is `FOUNDER_CONFIRM`. Generic intervals ("in 3 days") are forbidden.

## 4. Founder approval (`founder_approve`, 11 arguments; the 8-argument form is dropped)
New optional `p_send_date`, `p_send_time`, `p_send_condition`. A recommendation whose analysis has a follow-up can be released
only with a date or a condition. A time needs a date. A date may not be in the past in the business time zone. A RED decision
carries no timing. The approval and the business recommendation record the timing together with the business time zone. A RED
stop (`founder_stop_contact`) clears the timing. Earlier analyses (`/3`, e.g. V4) need no timing: they are released as before.

The founder UI pre-fills the proposed date, time or condition and shows the basis (founder only). For FOUNDER_CONFIRM nothing is
pre-filled and the UI says "you decide". The confirmation preview shows exactly what the business will see, including the
send-only-if-no-reply rule.

## 5. Business view and staleness
- `client_list_cases` / `client_get_case` add `send_date`, `send_time`, `send_condition` and `send_time_zone`. The timing basis,
  quote, hypotheses, evidence mapping and review never reach the business: the function has no path to them.
- A recommendation is **actionable** only while the case is `CLIENT_ACTION_REQUIRED` *and* the approval's evidence version equals
  the case's. Otherwise it shows as UNDER_REVIEW with every recommendation field hidden. `client_record_sent` refuses a stale
  recommendation (`STALE_RECOMMENDATION`).
- `client_add_response` now also works in `CLIENT_ACTION_REQUIRED`. A reply before the scheduled time is submitted instead of
  sending; the case goes back to the founder (PROSPECT_REPLIED, evidence version + 1), and the old message is no longer actionable.

## 6. Prompts `rre-7b-cdd-analyst-v10+reviewer-v9`
Analyst: WAIT prepares the message and its timing (GROUNDED or FOUNDER_CONFIRM, with the rules above); STOP has no message now or
later; commercial authority stays with the seller; the five-book framework is used only where the conversation calls for it.
Reviewer: the follow-up is checked separately for timing accuracy, evidence grounding, unauthorised commitments, psychological and
commercial fit (pressure-free advance), and message quality. An invented or miscounted date, an invented fact or concession is
HIGH. The prompts grow by about 4,700 characters (about 1,200 input tokens per call, about USD 0.007 per analysis at kimi-k3 prices).
The analyst schema gains `recommendation.follow_up`: optional and nullable, within the provider-accepted subset.

## 7. Evaluation (`benchmarks/bdi-evaluation`, schema `rre-bdi-evaluation/2`)
The scorer treats a WAIT as a timed message:
- CRITICAL: a missing follow-up; an invented date (the conversation does not fix one); a miscounted date; a date in the past; a
  timing quote not in the chat; a STOP carrying a message; an unauthorised concession.
- Quality findings: a generic interval; more than one question; a generic check-in.

Every WAIT scenario now states its timing expectation. New scenarios:

| Scenario | What it tests |
|---|---|
| T1 | a dated "back on Friday" |
| T2 | after the loan is approved (event) |
| T3 | "next week" with no date |
| T4 | the ambiguous date 03/04 |
| T5 | the prospect replies before the scheduled time (an ADVANCE is now right) |
| T6 | a budget concern answered without a concession |

T1–T6 and the timing fields are development-set material: they were written alongside the v10 prompt. The independent held-out
set is still required before any deployment decision.

## 8. Files
- **Database:** `supabase/migrations/20261206120000_stage3d_commercial_decision_delivery.sql` (sha256 `cc60e33a…`).
  - `deploy/stage3d_deploy.sql`: one transaction. The preflight refuses unless 3C is installed, 3D is not, nothing is in flight and
    spending is off. A fingerprint shows every existing row in 14 tables is unchanged; the deploy also runs a self-check and writes
    an audit entry.
  - `deploy/stage3d_verify.sql`: 8 PASS rows.
  - `deploy/stage3d_rollback.sql`: restores the 3B/2A-1 function bodies and drops the timing columns and `time_zone`. It refuses
    while a timed recommendation is open.
- **Engine:** `schemas.ts`, `prompts.ts`, `evidence.ts` (captured_at), `types.ts` (`timeZone`), `supabaseRest.ts` (reads the
  business time zone; a failed read fails the run before any reservation), `pipeline.ts` (merge `/4`), `stages.ts`,
  `analystChecks.ts`.
- **Tooling:** `paid-staging.mjs` `PROMPT_TRANSITIONS` v9 ↔ v10.
- **Frontend:** `analysis.ts` (parses `/4`), `workflow.ts` (timing helpers and validation), `workflowUi.tsx` (founder timing,
  business timing, a reply before sending), `analysisUi.tsx` (founder sees the follow-up).
- **Tests:**
  - SQL: `31_commercial_delivery` (41 assertions) and the updated `08` pin; `scripts/test-deploy-3d.sh` (16 checks);
  - unit: `commercialDelivery.spec.ts`, plus additions in `analystPrecheck` and `bdiEvaluation`;
  - pipeline-db: 4 new tests through the real contract;
  - live: 3 new browser tests.

## 9. Deployment order (each step needs separate approval)
1. **Database:** `stage3d_deploy.sql` in the SQL Editor, then `stage3d_verify.sql`. This is backward compatible with the deployed
   v9 functions and frontend: `/3` outputs are judged as before; named-argument calls to `founder_approve` without timing still
   resolve, through the defaults.
2. **Functions:** `paid-function-deploy`. The snapshot accepts the reviewed v9 → v10 transition only.
3. **Frontend:** `frontend` target.

The new functions read `businesses.time_zone`. Deployed before step 1, every analysis would fail before reservation (no cost).
That is why the database comes first.

## 10. Remaining risks
- **Untested on the real model.** Whether kimi-k3 follows the timing rules (counting from the written day, choosing
  FOUNDER_CONFIRM over a guess) is unmeasured. The contract and the reviewer catch an invented, past or unquoted date. They do
  **not** catch a plausible but miscounted future date that quotes real words (for example "Friday" counted from the wrong week).
  The reviewer and the founder are the only defence there.
- **The commitment-term list is lexical.** A concession phrased differently ("I'll knock 10% off", "pay half now") passes the
  contract; the reviewer prompt and the founder are the backstop. A term counts as "stated" if it appears anywhere in the
  evidence, including the prospect's own words (the evaluation scorer is stricter: seller turns only).
- **The input bound may be tight.** The prompt grows by about 1,200 tokens per call. If the configured `prompt_overhead_tokens`
  does not cover it, the free token-count pre-check refuses with INPUT_EXCEEDS_RESERVATION before any generation (USD 0).
  Compare V4's measured reviewer input with the bound before the first v10 run.
- **No reminder at the sending time.** Nothing notifies the business when the date arrives (no external scheduling, by design).
- **The analysis date of a reviewer-only recovery.** It is the new analysis row's creation date. A follow-up date grounded at
  the original analysis can be refused as "in the past" if the recovery runs days later. This fails closed.
