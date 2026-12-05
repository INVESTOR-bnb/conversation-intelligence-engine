# Stage 3E — V5 analyst timeout: forensic root-cause investigation and inference reliability assessment (5 Dec 2026)

Investigation only.
- Nothing was deployed, activated or reconciled.
- No paid or provider request was made.
- The frozen candidate, the database and the functions are unchanged.

Every statement below is labelled with how it is known:
- **[VERIFIED]**: read from code or recorded data;
- **[DERIVED]**: computed from verified data;
- **[HYPOTHESIS]**: plausible, not proven;
- **[UNAVAILABLE]**: the evidence does not exist or was not retained.

## 1. Archived V5 incident evidence (exactly as reported by the founder)

S5 after the run:

```
reading,analysis_status,stage,job_state,last_code,active_jobs,ledger,reserved_usd,actual_usd,analyst_dispatched_at,reviewer_dispatched_at,checkpoint_held,generations,committed_usd,analysis_spending_on
FINISHED,ERROR,ANALYST,FAILED,PROVIDER_TIMEOUT_ANALYST,0,HELD,0.4407,0.0000,2026-12-05 14:48:50.138624+00,null,false,1,2.1258,true
```

Block B5 afterwards:

```
analysis_spending_on,stop,founder_limit_24h,kimi_active,extraction_spending_on,stages_queued_or_running
false,3.0000,10,false,false,0
```

**What these figures mean:**
- The V5 reservation is **HELD at USD 0.4407**, and committed is **2.1258**.
- `actual_usd 0.0000` means **no usage was reported**. It is **not** evidence of zero provider expenditure. HELD counts
  the full 0.4407 in committed until a separately approved reconciliation.
- Spending is OFF, the stop is back at 3, kimi is inactive, and no stage is open. The reviewer was never dispatched.

## 2. Verified failure timeline (what can be stated now)

| Step | Evidence | Status |
|---|---|---|
| A5-T activated exactly one 0.4407 slot; Run pressed once | procedure; S5 `generations = 1` | VERIFIED |
| Analyst dispatch recorded and committed before any request | `analyst_dispatched_at` 14:48:50.138 UTC; `modelCall.ts` records the dispatch first | VERIFIED |
| Exactly **one** generation request was admitted by the scheduler since V5 was created | S5 `generations = 1` (from `provider_request_log`, GENERATE rows) | VERIFIED |
| No retry, duplicate or hidden generation | adapter `maxRetries = 0` (the stage refuses to run otherwise); one fetch per call; the job ended `FAILED`, and the sweep never re-claims a failed job; generations = 1 | VERIFIED |
| The request ended when **our own timer** fired, not with a provider response | `PROVIDER_TIMEOUT_ANALYST` is created in exactly one place: the `setTimeout` race in `modelCall.ts` (line 158) | VERIFIED |
| The worker was still alive after the timeout and recorded the failure itself | job `FAILED` with `last_code PROVIDER_TIMEOUT_ANALYST` (a wall-clock kill leaves the job RUNNING until the sweep marks it INTERRUPTED) | VERIFIED |
| No answer, no usage, no request id was received | usage is reported only from a completed response; HELD | VERIFIED |
| Reviewer not called; no checkpoint | `reviewer_dispatched_at null`, `checkpoint_held false` | VERIFIED |
| Exact timer length, start of generation, end time | blocks F2/F3 below (`last_generate_to_end_s`) | to be read from staging |

**Ruled out as the direct cause, from code and data:**
- **Supabase killing the worker:** the worker wrote the error code itself.
- **An HTTP error from Kimi:** that maps to `PROVIDER_ERROR_ANALYST` with an HTTP status.
- **The adapter's 120 s backstop:** it would also map to `PROVIDER_ERROR_ANALYST`.
- **A connection failure:** it maps to `PROVIDER_ERROR_ANALYST`.

What is not ruled out is *why* the response took longer than our timer: provider queueing, slow first token, slow decode,
or a long answer. §4 ranks these.

## 3. The actual deadline chain [VERIFIED from the deployed code; functions tree `7b61c6e…`]

| Layer | Value | Source |
|---|---|---|
| Supabase Free plan wall clock per worker | **150 s**, not configurable on the hosted platform; Pro: 400 s | [Supabase Edge Functions limits](https://supabase.com/docs/guides/functions/limits) |
| Worker invocation budget | 140 s from worker start | `stages.ts` `STAGE_TIMING.invocationBudgetMs` |
| Completion reserve | 10 s | `completionReserveMs` |
| Token count timeout | ≤ 10 s | `COUNT_TIMEOUT_MS` |
| **Analyst call timer** | **min(105 s, 140 − elapsed − 10)**; elapsed covers kick, claim, evidence load, freshness, terms, dispatch, count and scheduler wait | `modelCall.ts`, `analystCallCapMs 105 000` |
| Adapter backstop | 120 s (`AbortSignal.timeout`) | `kimiProvider.ts` `CALL_TIMEOUT_MS` |
| Waits that would shorten the analyst window | not taken: the stage goes back to the queue | `stageWaitAllowanceMs` |

So the analyst had **at most 105 s** of wall time for the whole provider round trip.

**Request shape [VERIFIED]:**
- `kimi-k3`, non-streaming, `reasoning_effort: "low"`, `max_completion_tokens: 8000`;
- `response_format` json_schema `strict: true`, in which every optional property is sent as required-and-nullable;
- one system prompt and one user message.

## 4. Root causes, ranked by evidence strength

### RC1 — The output budget is not physically achievable inside the time window (strong; DERIVED, not yet measured for V5)

**Measured Kimi K3 throughput, at reasoning effort "low", from our own recorded runs [VERIFIED data]:**

| Source | Completion tokens (incl. reasoning) | Reasoning tokens | Seconds | Tokens/s |
|---|---:|---:|---:|---:|
| Vision run 46492818332 P1 | 681 | 6 | 19.2 | 35.6 |
| P2 | 2,092 | **1,246** | 54.6 | 38.3 |
| P3 | 1,378 | 40 | 33.4 | 41.3 |
| P4 | 960 | 4 | 29.1 | 33.0 |
| RA2 | 925 | 600 | 26.1 | 35.5 |
| RA6+ | 735 | 31 | 17.3 | 42.5 |
| paid-diagnose, 28 Nov (analyst, older v8.1 prompt) | 1,340–2,017 | — | 32.7–53.9 | ~35–46 |

**Derived:**
- Kimi K3 here produces about **33–43 completion tokens per second**, end to end, including time to first token.
- In 105 s that is roughly **3,400–4,500 completion tokens**.
- The approved output cap of 8,000 tokens would need **186–242 s**. The reservation therefore permits answers our own timer
  can never let finish. Time, not tokens, is the binding limit.

**This case's history fits that limit exactly** [DERIVED; same case and evidence throughout]:

| Version | Prompt / contract | Analyst timer | Analyst result |
|---|---|---:|---|
| V2 | v9 / `/3`, inline (Stage 3B) | 80 s | `PROVIDER_TIMEOUT_ANALYST` |
| V3 | v9 / `/3`, staged (Stage 3C) | 105 s | **completed**: 5,415 in / **3,201 out**, which implies about 75–97 s at the measured speed |
| V4 | reviewer-only reuse of V3 | — | reviewer 5,042 in / 1,221 out, COMPLETE |
| V5 | v11/v10 / `/4`, staged | 105 s | `PROVIDER_TIMEOUT_ANALYST` |

- The same prompt and answer size (V3's 3,201 tokens) fails at 80 s and passes at 105 s, which puts it near 80–100 s.
- V5's analyst must produce more:
  - the `/4` contract adds `follow_up` (message, timing status, date, time, condition, quote, basis) and
    `commercial_terms`;
  - strict mode makes the model emit every optional field, as `null` where unused;
  - the analyst system prompt grew 36%, with more rules to reason over.
- The pre-run estimate was about 4,000 completion tokens, plus a variable amount of reasoning. That puts V5 at or beyond
  the 105 s window.

**What would confirm it:** the `provider.call` log line of V5 (`ms` about 105,000, `errorKind TIMEOUT`) and
`spend.input_counted` (the input tokens). These lines are in the Supabase Edge Function logs (§6), which the Free plan
keeps for **1 day**.

**What it cannot show:** how many tokens Kimi had generated when we aborted. Without streaming, nothing is observable
before the complete response arrives.

### RC2 — Reasoning tokens are unbounded within the cap and highly variable, even at "low" (strong for variance; VERIFIED data)

- K3 always reasons. Reasoning at "low" varied from **4 to 1,246 tokens** on comparable extraction tasks in one run.
- Reasoning is reported inside `completion_tokens`: in every recorded response, reasoning ≤ completion, and the adapter
  enforces this.
- Kimi bills reasoning as output.
- The official help centre states that `finish_reason: "length"` means generated tokens exceeded `max_completion_tokens`.
  Third-party guides say reasoning counts against the same cap.
- **[UNVERIFIED against the official reference page]:** that `max_completion_tokens` caps reasoning, because the
  official docs host is blocked from this session (§11).
- **Consequence:** a single run can add about 30 s of hidden reasoning at random. With the window already tight from RC1,
  timeouts become probabilistic rather than deterministic.

### RC3 — Non-streaming inference makes the failure opaque and the cost unknowable (strong; VERIFIED design)

With one blocking POST, the worker sees nothing until the full JSON arrives. On our abort we get:
- no time to first token;
- no generated-token count;
- no request id;
- no usage.

We cannot tell provider queueing from slow decode or a long answer. Whether Kimi stops generating and billing when the
client disconnects is **[UNAVAILABLE]**. V2's Kimi console showed no request-level usage, which is not proof of zero.

### RC4 — Inference completion is coupled to one Edge invocation with a hard 150 s ceiling (strong; VERIFIED architecture)

- Staging checkpoints only *between* stages. The analyst call itself cannot outlive its invocation or be resumed.
- Even a perfect timer could give the analyst only about 125 s on the Free plan.
- Streaming does **not** lift this ceiling (Supabase: background tasks are capped by the same wall clock).

### RC5 — Provider-side queueing or a slow first token on 5 Dec (plausible; HYPOTHESIS, cannot be measured)

- No first-token or network timing has ever been recorded.
- It would add to RC1, but on its own it cannot explain the V2 / V3 / V5 pattern.

### Not supported by evidence

- **A provider fault or outage.** No HTTP error was received. The timeout is ours.
- **Prompt input size as the main driver.** About 7–8k input tokens is a few seconds of prefill; output decode dominates.
  This is DERIVED; the input count for V5 is in the Edge log.
- **Retries or duplicate dispatch** (§2).

## 5. Missing telemetry and unresolved questions

| Question | Status |
|---|---|
| Exact analyst timer used and the generate-start to failure-record interval | **Recoverable now**: F2/F3 |
| V5 input token count (free count) | **Edge log only** (`spend.input_counted`); Free plan retention 1 day |
| Call duration measured by the worker | **Edge log only** (`provider.call ms`) |
| Time to first token, decode speed, tokens generated before the abort | **UNAVAILABLE**: never measured (non-streaming) |
| Reasoning tokens for V5 | **UNAVAILABLE**: only sent with a completed response |
| Did Kimi continue generating, and bill, after our disconnect? | **UNAVAILABLE**: provider behaviour undocumented here; billing console is the only evidence |
| Provider request id | **UNAVAILABLE**: no response |
| DNS / TLS / connect timing | **UNAVAILABLE**: never instrumented |
| V3 analyst duration | **UNAVAILABLE**: V3's Edge logs have expired |
| Provider request log duration and outcome | **not stored**: `provider_request_log` holds only provider, start time, holder and purpose |

**Telemetry gap in our own design:** the database stores request *starts* but no end, outcome, HTTP status, duration,
first-token time or partial-token count. All timing lives only in short-retention Edge logs.

## 6. Read-only diagnostics

**File:** `supabase/deploy/stage3e_v5_forensics.sql`. It holds four blocks, each a single result grid. Run them one at a
time. They parse and run on a local test database; staging has not been queried.

| Block | Shows |
|---|---|
| F1 | V1–V5 history: status, error, created, analyst and reviewer dispatch, end, queue-to-dispatch and dispatch-to-next seconds, ledger, tokens, bounds, reconciliation notes, output fingerprints (V4 must be `0433342c2ff3db1e`) |
| F2 | V5 timeline across analyses, jobs, ledger, provider requests, worker kick tokens and audit log, with seconds between events. It shows the ESTIMATE → GENERATE gap and the GENERATE → failure interval: the actual timer |
| F3 | Per version V2–V5: token counts, generations, first and last generation start, and **last generation start → end seconds** |
| F4 | Current safety state: spending, stop, cap, limits, kimi, extraction, scheduler, sweep, open jobs, checkpoints, committed, unsettled rows, last provider request, V4 fingerprint |

The V5 evidence export is Block E5 in `STAGE-3D-EVALUATION-CANDIDATE.md` §3. It is unchanged and still valid: it
returns V5's error, manifest, ledger, job and timeline.

### Edge Function logs (time-critical: Free plan retention is 1 day)

Per [Supabase logs](https://supabase.com/docs/guides/telemetry/logs), Free retains logs for 1 day. V5 ran at about
14:48 UTC on 5 Dec, so its log lines may disappear from about **14:48 UTC on 6 Dec (15:48 Lagos)**.

Android steps, in a browser:
1. Open supabase.com and sign in. Open the staging project → **Edge Functions** → **analysis-worker** → **Logs**.
2. Set the time range to cover 5 Dec 14:40–15:00 UTC (or "Last 24 hours").
3. In the search box, enter `provider.call`. Screenshot the line(s), expanded.
4. Repeat with `spend.input_counted`, then `stage.`, then `slot`.
5. Optional: the **Invocations** tab, a screenshot of the invocation around 14:48 (status and duration).

These lines contain only fixed fields: event name, analysis id, role, milliseconds, token counts, error kind and HTTP
status. They carry no keys, prompts or conversation text, by design (`workerHandler.ts` / `modelCall.ts`).

### Kimi console (billing evidence; never share the key)

1. In a browser, open the Kimi / Moonshot platform console (platform.moonshot.ai) and sign in.
2. Go to the billing or usage section. Filter **5 Dec 2026**, model **kimi-k3**.
3. Screenshot the day's total amount, tokens and request count, whatever the page shows.
4. Also note whether any other application or person used this API key on 5 Dec. No GitHub workflow ran on 5 Dec
   (verified from the run list).

Do not open, copy or show the API-keys page.

## 7. Architecture alternatives (evaluation only; nothing implemented)

| | A. Staged + better timeouts | B. Streaming with first-token / inactivity / total deadlines | C. Provider batch (async) | D. Durable worker outside the Free-plan Edge limit | E. Smaller output | F. Other model or provider |
|---|---|---|---|---|---|---|
| Feasibility | High: constants and deadline math | High: SSE parsing in the adapter; Kimi documents `stream` (official examples use it with `reasoning_effort`); streamed usage format **unverified** | **Uncertain**: Kimi documents a Batch API (24 h window, 60% price), but whether **kimi-k3** is supported conflicts between sources; **unverified** | High. D1: Supabase **Pro** (400 s wall clock). D2: an external worker (container or job platform) | High technically; needs a prompt and schema change | High for code (an Anthropic adapter already exists); unknown for quality |
| Reliability gain | Small: about +20 s (to ~125 s), about +700–900 tokens | **Diagnostic** gain is large; **completion** gain small, because the 150 s ceiling still applies | High completion reliability if supported | D1: ceiling ×2.7 (400 s ≈ 13k tokens at the measured speed): large. D2: largest (minutes or more) | Large if the output shrinks 30–40% | Possibly large (faster decoders), unmeasured |
| Latency | Same | Same total; progress visible | Minutes to 24 h | Same as now; longer runs allowed | Faster | Unknown |
| Cost | None | None | −40% per call; lower budget pressure | D1: Supabase Pro monthly fee (about USD 25 per month; **check on the pricing page**). D2: hosting plus engineering | Lower (fewer output tokens) | Unknown; repricing |
| Complexity | Low | Medium | Medium-high (submit, poll, collect, expiry) | D1: low (plan change and constants). D2: high (new runtime, secrets, deploy, monitoring) | Medium, and re-evaluation required | High (new candidate, new freeze) |
| Fit with the DB and stages | Full | Full (same dispatch, usage and fence model) | Good (the queue and sweep already poll) | D1: full. D2: new worker identity and fencing | Full | Full adapter interface |
| Failure recovery | Unchanged | Better: the partial stream can be stored as evidence; an inactivity abort is distinguishable | Provider-side durable; expiry handling needed | D1: unchanged. D2: needs its own recovery | Unchanged | Unchanged |
| Privacy / security | Unchanged | Unchanged (reasoning still never stored) | Data stored at the provider for the batch window | D1: unchanged. D2: a new place holding keys and data | Unchanged | New processor: a privacy review is needed |
| Android-only ops | Unchanged | Unchanged | Unchanged (poll by cron) | D1: one plan change in the dashboard. D2: harder (deploys, logs on another platform) | Unchanged | Unchanged |
| Effect on intelligence quality | None | None | None if same model | None | **Risk**: must be re-evaluated; touches the frozen candidate | Unknown, potentially large either way |

**Streaming is not a fix on its own.** It does not change Supabase's 150 s wall clock or the model's decode speed. It
turns an opaque abort into a measured one, with first-token time, tokens per second, partial output, and (if Kimi sends
usage at the end) exact usage on success.

## 8. Recommended architecture and justification

**Recommendation: D1 + B + A, in that order of leverage.**

**D1 — move the staging organisation to the Supabase Pro plan (400 s wall clock).**
- It is the only change that removes the physical constraint (RC1/RC4) without touching the frozen candidate's
  intelligence or adding a new runtime.
- At the measured speed, 400 s fits about 13k completion tokens, comfortably above the 8,000 cap. The output cap, not the
  clock, then binds again, which is how the reservation was designed.
- It is a spending decision for you; nothing in code forces it.

**B — streaming adapter with three deadlines:**
- a first-token deadline (for example 30 s);
- an inactivity deadline (for example 20 s with no chunk);
- a total deadline below the stage budget.

It records first-token time, chunk count, streamed characters and reasoning/content progress into the database, so a
future failure is diagnosable without Edge logs. If the stream's final usage is supported, exact usage is known on
success. On an abort, a measured lower bound of generated output is kept as reconciliation evidence.

**A — time-fitted output cap and honest deadline math:**
- set `max_completion_tokens` from the time actually available (window × measured tokens/s, with margin), so an overlong
  answer ends as `finish_reason: length` **with usage reported**, rather than as an unknown-cost abort;
- store the end, outcome, duration and HTTP status of every request in `provider_request_log`.

**Not recommended now:**
- **C (batch):** kimi-k3 support is unverified, and a 24 h window does not suit founder-reviewed same-day follow-ups.
  Revisit if verified, for bulk evaluation only.
- **D2 (external worker):** disproportionate infrastructure for a one-founder, Android-only operation, while D1 exists.
- **E:** it changes the frozen candidate and needs a new evaluation. Keep it as the fallback **if Pro is declined**:
  split the analyst into two sequential stages (diagnosis, then message and timing), each well inside 140 s.
- **F:** no in-situ evidence that another model is better for this task. Changing it would reset all intelligence
  evidence.

**If D1 is declined:**
- A + B alone leave the analyst at about 125 s, enough for about 4,100–5,300 tokens. That stays **unreliable** for `/4`
  outputs: expect intermittent timeouts.
- The honest alternative is then E (stage split), with a new freeze and re-evaluation.

**Implementation note:**
- B and A change `kimiProvider.ts`, `modelCall.ts` and `stages.ts`. `kimiProvider.ts` and `stages.ts` are hashed in
  `FREEZE.json`.
- The prompts and schemas (the intelligence) would not change. The freeze must still be deliberately re-pinned to new
  infrastructure hashes, with the prompt version unchanged.
- This needs your explicit approval.

## 9. Estimated effort and operating cost (estimates)

| Item | Engineering | Operating cost |
|---|---|---|
| D1 Supabase Pro | timing constants and tests: 0.5 day; deploy D2-style (functions only) | Pro monthly fee (about USD 25; confirm on the pricing page); usage may add compute |
| B Streaming adapter (SSE parser, three deadlines, partial-evidence capture, tests with a mock server) | 1.5–2.5 days | none |
| A Time-fitted cap, telemetry columns (`provider_request_log` end, outcome, HTTP, duration, first-token, chars), migration with deploy/verify/rollback files | 1–1.5 days | none |
| Offline reliability suite (§11) | 1.5–2 days | none |
| Re-freeze (infrastructure hashes) and free CI | 0.5 day | none |
| **Total** | **about 5–7 working days** | the Pro fee, if chosen |
| Fallback E (stage split + re-evaluation) | 3–5 days plus a new paid evaluation | per-run cost about +20% (two analyst calls) |

## 10. Financial reconciliation procedure (no write without separate approval)

**Current position:**
- V5 is HELD at 0.4407, so committed = **2.1258** and the allowance = **0.8742**.
- V2 is already RECONCILED at its full 0.4407 as an **unverified upper bound**.

**Evidence ladder (strongest first):**
1. **Request-level usage in the Kimi console** for the V5 request. There is no request id, so this works only if the
   console lists requests by time: one kimi-k3 request at about 14:48:50 UTC on 5 Dec.
2. **Day-level usage for 5 Dec**, if the key is used only by RRE and no other request happened that day. Token counts
   are free and are not billed per the docs used at design. The day's kimi-k3 charge is then attributable to V5.
3. **No attributable figure** (as with V2).

**Decision rules:**

| Evidence | Action | Effect on committed |
|---|---|---|
| (1) or (2) shows an amount X with 0 < X ≤ 0.4407 | RECONCILE at X, citing the screenshot | 1.6851 + X |
| (1) or (2) shows exactly 0 billed, at request or day level, for a key used only by RRE | RECONCILE at 0 **only** with that screenshot | 1.6851 |
| Shows more than 0.4407 | do not reconcile; report (an overrun would breach the design assumption) | — |
| (3) | **Keep HELD**, or close as RECONCILED at **0.4407, "UNVERIFIED UPPER BOUND"** (the V2 precedent) | unchanged, 2.1258 |

**Never:** record a guessed figure; reconcile from `actual_usd 0.0000`; reconcile before the screenshot exists.

**Read-only pre-check** (run before any reconciliation):

```sql
select a.version, a.status, a.error, l.status as ledger, l.reserved_usd, l.actual_usd, l.analyst_dispatched_at, l.settled_by,
       private.ai_committed_usd() as committed
from public.analyses a join public.cases c on c.id = a.case_id join private.ai_spend_ledger l on l.analysis_id = a.id
where c.reference = 'HOSTED-P1-P4-001' and a.version = 5;
```

Expected result: `5 | ERROR | PIPELINE_ERROR: PROVIDER_TIMEOUT_ANALYST | HELD | 0.4407 | … | 2.1258`.

**Reconciliation write (template; requires your separate approval; replace `<AMOUNT>` and `<SOURCE>` with the evidenced
values only):**

```sql
-- WRITE. Run only after explicit approval and only with an evidenced amount (see the decision rules).
select private.ai_reconcile(
  (select a.id from public.analyses a join public.cases c on c.id = a.case_id where c.reference = 'HOSTED-P1-P4-001' and a.version = 5),
  <AMOUNT>,
  '<SOURCE: e.g. Kimi console, kimi-k3 usage 2026-12-05, screenshot kept; V5 analyst PROVIDER_TIMEOUT_ANALYST, reviewer never sent>');
```

`ai_reconcile` accepts only a HELD (or a finished RESERVED) row, requires a note of at least 20 characters, and writes
the audit entry `AI_SPEND_RECONCILED`.

## 11. Offline reliability test plan and acceptance criteria (before any paid V6)

All tests run against a local mock provider: an HTTP server with scripted timing, plus the throwaway database built from
the deploy files and the real worker handler. There are no paid requests.

| # | Scenario | Must hold |
|---|---|---|
| T1 | Slow first token (first chunk after the first-token deadline) | aborted at that deadline; outcome `FIRST_TOKEN_TIMEOUT`; first-token time and 0 chunks recorded; HELD; exactly 1 generation |
| T2 | Slow decode (chunks keep arriving; total exceeds the window) | aborted at the total deadline, never by the platform; streamed character and chunk counts stored; HELD; 1 generation |
| T3 | Reasoning-heavy (long reasoning stream before any content) | progress recorded as reasoning chunks (content never stored); the time-fitted cap ends it as `length` with usage reported, not a timeout; SETTLED by reported usage |
| T4 | Stream interrupted mid-answer (connection closed) | `STREAM_INTERRUPTED`; partial-progress evidence kept; HELD; no retry |
| T5 | Network disconnect before headers | `CONNECTION`; HELD (never assumed unbilled); 1 generation |
| T6 | Worker terminated mid-stream (process killed) | the claim expires; the sweep marks INTERRUPTED; never re-sent; HELD |
| T7 | Lost usage (stream completes without usage) | usage unknown → HELD; the answer is not used for spend; the outcome says so |
| T8 | Duplicate claim (two workers race) | only the fenced holder dispatches; the loser sends nothing; 1 generation total |
| T9 | Reviewer dispatch fails after the analyst checkpoint | analyst SETTLED; checkpoint kept; reviewer-only recovery possible; analyst never re-sent |
| T10 | Recovery path | reviewer-only recovery makes exactly one new generation; the analyst count stays 1 |
| T11 | Diagnostic preservation | every outcome writes start, end, outcome, HTTP status, duration, first-token time and chunks to the database; no prompt, conversation or reasoning text is stored |
| T12 | Normal success | 1 generation per stage; usage reported; SETTLED; contract judged as today |
| T13 | Deadline accounting | the analyst window plus count, persistence and reserve never exceeds the invocation budget; the platform wall clock is never the terminator, at both 150 s and 400 s settings |

**Acceptance criteria (all must hold before a paid V6 is proposed):**
1. T1–T13 pass, plus the full existing suites (unit, e2e, live, DB, pipeline).
2. **Zero** scenarios where the platform wall clock ends a stage. Our own deadline must always fire first and be
   recorded.
3. **Exactly one** generation per dispatched stage in every scenario, with no retry and no duplicate.
4. Every non-success outcome is either SETTLED from reported usage or HELD. Never settled at 0 without reported usage.
5. Every scenario leaves a database record sufficient to diagnose it without Edge logs.
6. A **time budget check**: at the measured slowest speed (33 tokens/s) the configured window must fit the time-fitted cap
   with at least 20% margin. With Pro (400 s): window about 330 s for 8,000 tokens (needs about 242 s); passes.
   Without Pro: window about 125 s fits about 4,100 tokens at 33 tokens/s, so the cap would have to drop to about 3,300,
   below V3's observed 3,201 plus the `/4` growth. **That fails**, which is why D1 or E is required.

## 12. Executive verdict

**Our own 105 s timer, not Kimi and not Supabase, ended V5's analyst call.** Its length was a forced compromise inside
the Free plan's 150 s Edge wall clock.

- The evidence strongly indicates the analyst answer this candidate demands (`/4` contract, strict schema, variable
  hidden reasoning) needs about as long as, or longer than, that window at Kimi K3's measured 33–43 tokens/s.
- V2 (80 s, timed out), V3 (105 s, finished with 3,201 tokens) and V5 (105 s, larger answer, timed out) fit this one
  explanation.
- No retry, duplicate or hidden request occurred.
- The provider cost of V5 is unknown and correctly HELD at 0.4407.

**Repeating paid runs on the current architecture would mostly buy more timeouts.**

**Recommended path:**
1. Supabase Pro (400 s), streaming with three deadlines, and a time-fitted cap plus durable request telemetry.
2. The offline suite with the acceptance criteria above.
3. Only then a paid V6.

The intelligence prompts stay unchanged. The infrastructure files would need a deliberate re-freeze.

## Sources

- [Supabase — Edge Functions limits](https://supabase.com/docs/guides/functions/limits): wall clock Free 150 s / Pro
  400 s, not configurable on hosted; CPU 2 s; idle timeout 150 s.
- [Supabase — Background tasks](https://supabase.com/docs/guides/functions/background-tasks): capped by the same limits.
- [Supabase — Logs](https://supabase.com/docs/guides/telemetry/logs): retention Free 1 day, Pro 7 days.
- [Kimi — Chat Completions API](https://platform.kimi.ai/docs/api/chat),
  [Kimi K3 quickstart](https://platform.kimi.ai/docs/guide/kimi-k3-quickstart),
  [Reasoning effort](https://platform.kimi.ai/docs/guide/use-reasoning-effort): reasoning always on; low / high / max
  (default max); `stream` shown in the examples.
- [Kimi Help Center — API troubleshooting](https://www.kimi.ai/help/kimi-api/api-troubleshooting): `finish_reason:
  length` when output exceeds `max_completion_tokens`.
- [Kimi — Batch API](https://platform.kimi.ai/docs/guide/use-batch-api),
  [Batch pricing](https://platform.kimi.ai/docs/pricing/batch.md): 24 h window, 60% price; kimi-k3 support conflicting
  across sources.
- **Limitation:** the Kimi docs host could not be fetched from this session (blocked by its network policy). The Kimi
  facts above come from search-result extracts of the official pages, and are marked unverified where the extract did
  not settle them: the streamed usage format, whether the cap includes reasoning, and batch support for kimi-k3.
