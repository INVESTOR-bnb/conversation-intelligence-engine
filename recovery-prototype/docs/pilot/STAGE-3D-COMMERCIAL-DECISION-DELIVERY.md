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
| Commercial authority (3D-2) | every commercial term an outgoing message uses (lexicon of 36 patterns in 6 categories: PRICE, DEPOSIT, REFUND, GUARANTEE, AVAILABILITY, PAYMENT_TERMS) must be declared in `recommendation.commercial_terms` with category, exact quote, authority (PROSPECT_REQUEST / SELLER_DISCUSSED / PENDING_APPROVAL / SELLER_AUTHORIZED) and message_use (NONE / CONDITIONAL / COMMITS). Only SELLER_AUTHORIZED may COMMIT, and only on the seller's verified, non-tentative words; every other authority must ask or be conditional. See §11 |
| Timing quote (3D-2) | a GROUNDED `send_date` must be the day the quoted words fix, counted from the day they were written; see §11 |

The pipeline pre-checks the same rules before the paid reviewer call (`analystChecks.ts: followUpProblems`), with the same
wording, so a certain rejection costs one call, not two. The database remains the authority.

## 3. Time
- `businesses.time_zone` (IANA, validated): default `Africa/Lagos`, configurable per business. The analysis context sent to
  both models carries the business's local date, weekday and time zone.
- Every evidence message now carries `captured_at`: when RRE stored it (the frozen snapshot's `created_at`), never a guessed chat
  time. A missing or unreadable value is passed as null.
- Relative dates ("Friday", "tomorrow", "in two weeks") are counted from the day the words were **written** (a full chat date on
  that line), never from the analysis date, and the database now checks the count (§11). When that day is unknown or the words
  are ambiguous or a range ("next Friday", "next tomorrow", "next week", 03/04), the timing is `FOUNDER_CONFIRM`. Generic
  intervals ("in 3 days") are forbidden. A follow-up date is judged against the day of the **original** analyst run (a
  reviewer-only recovery days later no longer fails closed).

## 4. Founder approval (`founder_approve`, 11 arguments; the 8-argument form is dropped)
New optional `p_send_date`, `p_send_time`, `p_send_condition`. A recommendation whose analysis has a follow-up can be released
only with a date or a condition. A time needs a date. A date may not be in the past in the business time zone. A RED decision
carries no timing. The approval and the business recommendation record the timing together with the business time zone. A RED
stop (`founder_stop_contact`) clears the timing. **3D-2:** every WAIT (any contract, including `/3` such as V4) now needs a date or
condition at approval, unless the review rejected the recommendation; an earlier WAIT already released with a message and no time
is held from the business (§11).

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

## 6. Prompts `rre-7c-eval-analyst-v11+reviewer-v10` (evaluation candidate; the earlier `v10/v9` label was never deployed)
Analyst: WAIT prepares the message and its timing (GROUNDED or FOUNDER_CONFIRM, with the rules above); STOP has no message now or
later; commercial authority stays with the seller; the five-book framework is used only where the conversation calls for it.
Reviewer: the follow-up is checked separately for timing accuracy, evidence grounding, unauthorised commitments, psychological and
commercial fit (pressure-free advance), and message quality. An invented or miscounted date, an invented fact or concession is
HIGH. After 3D-2 the fixed prompt text grows from 23,228 to 30,800 characters (analyst ×1.31, reviewer ×1.36); the token and
reservation calculation is in `evidence/STAGE-3D-COST-VERIFICATION.md` (reservation unchanged at USD 0.4407 for the test case).
The analyst schema gains `recommendation.follow_up`: optional and nullable, within the provider-accepted subset.

## 7. Evaluation (`benchmarks/bdi-evaluation`, schema `rre-bdi-evaluation/2`)
The scorer treats a WAIT as a timed message:
- CRITICAL: a missing follow-up; an invented date (the conversation does not fix one); a miscounted date; a date in the past; a
  timing quote not in the chat; a STOP carrying a message; a commercial term without its declared authority (the production
  rule, `deliveryRules.ts`, for `/4`; seller-turn words for earlier contracts).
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
set is still required before any deployment decision; `held-out.mjs` scores it (§11.4).

## 8. Files
- **Database:** `supabase/migrations/20261206120000_stage3d_commercial_decision_delivery.sql` (sha256 `b21920d9aa73620648952125f0a319282500b50deef0481889c81347f268594c`).
  - `deploy/stage3d_deploy.sql`: one transaction. The preflight refuses unless 3C is installed, 3D is not, nothing is in flight and
    spending is off. A fingerprint shows every existing row in 14 tables is unchanged; the deploy also runs a self-check and writes
    an audit entry.
  - `deploy/stage3d_verify.sql`: 10 PASS rows, plus the count of earlier WAIT recommendations held from the business.
  - `deploy/stage3d_rollback.sql`: restores the 3B/2A-1 function bodies and drops the timing columns and `time_zone`. It refuses
    while a timed recommendation is open, or while an earlier WAIT is held.
- **Engine:** `schemas.ts`, `prompts.ts`, `evidence.ts` (captured_at), `types.ts` (`timeZone`), `supabaseRest.ts` (reads the
  business time zone; a failed read fails the run before any reservation), `pipeline.ts` (merge `/4`), `stages.ts`,
  `analystChecks.ts`.
- **Tooling:** `paid-staging.mjs` `PROMPT_TRANSITIONS` v9 ↔ v10.
- **Frontend:** `analysis.ts` (parses `/4`), `workflow.ts` (timing helpers and validation), `workflowUi.tsx` (founder timing,
  business timing, a reply before sending), `analysisUi.tsx` (founder sees the follow-up).
- **Tests:**
  - SQL: `31_commercial_delivery` (incl. 3D-2 authority, timing and held-WAIT sections) and the updated `01`/`08` pins;
    `scripts/test-deploy-3d.sh` (18 checks);
  - unit: `commercialDelivery.spec.ts`, `commercialAuthority.spec.ts` (adversarial), `heldOutHarness.spec.ts`, plus additions in
    `analystPrecheck` and `bdiEvaluation`;
  - pipeline-db: `delivery-parity.spec.ts` (TS and SQL give identical results on the same inputs);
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
- **Untested on the real model.** Whether kimi-k3 declares commercial terms correctly and follows the timing rules is unmeasured.
- **The commercial lexicon is lexical, not semantic.** 36 patterns catch common paraphrases ("knock something off", "pay half now",
  "keep it for you", "free delivery"); phrasing outside them ("we can make the number work") passes the deterministic check and is
  left to the reviewer prompt and the founder. This is recorded as a test, on purpose.
- **Tentative-word list is heuristic.** A seller statement that is conditional in a way the list misses could be accepted as
  SELLER_AUTHORIZED; the founder still approves every message.
- **Unstructured pasted chats cannot prove the speaker.** No affirmative commitment is possible there (fails closed); only
  questions or conditional messages.
- **The send date must equal the day the words fix.** A founder who wants another day changes it at approval (allowed; the
  founder decides).
- **The founder UI's "today" is UTC.** The database enforces the business time zone, so a date the UI accepts near midnight can
  still be refused at approval (fails closed).
- **Array/null union in the analyst schema** (`commercial_terms`) follows the same pattern as `follow_up`, but the provider's
  acceptance of this exact schema has not been checked with a live request.
- **No reminder at the sending time** (no external scheduling, by design).

## 11. Stage 3D-2 corrections (offline; approved 3 Dec 2026)

### 11.1 Commercial authority
- Four categories, declared per term: PROSPECT_REQUEST (the prospect asked), SELLER_DISCUSSED (the seller mentioned or
  considered it), PENDING_APPROVAL (the seller must ask the owner or a manager), SELLER_AUTHORIZED (the seller, in their own words,
  explicitly and unconditionally offered exactly this). Only SELLER_AUTHORIZED supports an affirmative commitment, and every
  message is still approved by the founder.
- Deterministic checks (database `private.cd_commercial_problems`, mirrored in `deliveryRules.ts`):
  1. every lexicon hit in an outgoing message must be covered by a declared term of the same category with message_use
     CONDITIONAL or COMMITS;
  2. the quote must appear in the evidence;
  3. SELLER_AUTHORIZED needs the quote to be found **only** in seller-written evidence (a BUSINESS line of a confirmed
     transcript, or a message the business recorded as sent) and free of tentative words (can't, maybe, let me check, ask the
     owner, approval, subject to, …);
  4. SELLER_DISCUSSED / PENDING_APPROVAL need seller or unverifiable words; PROSPECT_REQUEST needs prospect or unverifiable words;
  5. COMMITS requires SELLER_AUTHORIZED; CONDITIONAL requires the message to ask or make it conditional.
- Prompt and reviewer: the analyst lists every term with its authority; when authority is uncertain it asks or says it will
  confirm. The reviewer reads every message **for meaning, not keywords** and rates any promise of a non-authorised term HIGH.
- The deterministic check does not claim semantic safety (§10).

### 11.2 Timing
- `private.cd_timing_quote_problems` (mirrored in TS): a GROUNDED date must match the explicit date in the quote, or the relative
  day counted from the written date of the quoted line (a confirmed-transcript date label or the timestamp starting a pasted
  line; every occurrence must agree). "Today"/"Friday" labels and ambiguous dd/mm are not a written date.
- Refused (use FOUNDER_CONFIRM): a quote with no day; "next <weekday>", "next tomorrow", ambiguous numeric dates, ranges (next
  week, weekend, end of the month, payday, soon); a relative day with no reliable written date; a weekday named on that same
  weekday. Event conditions are unaffected.
- Expiry: dates are judged against the original analyst run (`cd_reference_at`). An expired proposed date is never moved: the
  founder UI does not pre-fill it, says it has passed and requires a new time; `founder_approve` refuses past dates.

### 11.3 Historical WAIT recommendations
- Found: a `/3` WAIT approved with a founder-written message and no time would have shown the business "send now" while the
  decision said wait. Now `private.cd_held` hides it (shown as UNDER_REVIEW, sending refused with STALE_RECOMMENDATION), the founder
  sees it via `founder_held_recommendations()` and re-approves with a time. Stored records are not changed; the rollback refuses
  while any such recommendation is held. A rejected review's stored "WAIT" is not treated as a WAIT.

### 11.4 Independent evaluation
- `benchmarks/bdi-evaluation/held-out.mjs` accepts the founder's pack (`rre-bdi-heldout/1`) from **outside** the repository,
  refuses to score if prompts, schemas, delivery rules or the scorer changed since `FREEZE.json`, and records the pack SHA-256 and
  the frozen hashes. Deterministic dimensions: grounding, timing accuracy, commercial authority, move. Blind human ratings
  (1-5): naturalness, buying-barrier diagnosis, strategic action, likelihood of a meaningful response (a rater's judgement, not a
  measured rate). The pack is never committed and has not been seen.
