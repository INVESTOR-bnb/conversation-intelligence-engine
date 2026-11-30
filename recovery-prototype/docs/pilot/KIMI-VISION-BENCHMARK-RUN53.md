# Kimi vision benchmark — run 53 investigation (read-only)

Run: https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46366568256 (job 141673709727),
commit `7eff072`, authorisation `bench-2026-11-30-1`, prompt `rre-extract-v0.2`, policy `rre-score-v2`.
Preserved: `benchmarks/screenshot-extraction/results/benchmark-2026-11-30-run53.json`.

## 1. What happened
All free checks passed (13 images validated, inputs matched the freeze, guard, model listed). Ten requests succeeded
(S01–S09: 10 images, every answer schema-valid, finish `stop`). The 11th request (S10, the JPEG) was rejected with
**HTTP 429** 0.28 s after it was sent. The harness stopped as designed (no retries); S11 and S12 were not attempted.

| | |
|---|---|
| Technical result | FAIL (a provider error stopped the run) |
| Accuracy result | NOT_RUN (correctly not a pass) |
| Paid requests sent | 11 (10 succeeded, 1 rejected) |
| Cost from reported usage (10 calls) | **USD 0.2121** (42,301 input + 5,683 output tokens) |
| Conservative charge for the rejected call | USD 0.0611 (its worst case; no usage was returned) |
| Ledger figure | USD 0.2733 = 0.2121 + 0.0611 (reconciled to the cent) |

## 2. Root cause of the stop
**Exact provider error: HTTP 429.** The harness logged only the status code: no error type, message, `Retry-After`
or request id. So **I cannot tell which 429 it was**. Kimi uses 429 for rate limits (requests or tokens per minute,
concurrency) and may use it for an exhausted quota or balance. What the evidence does show:
- **Not the JPEG, compression or encoding:** the token-estimate request for the same JPEG, with the same base64 data URI,
  succeeded a moment earlier (4,095 tokens, like the PNGs). A malformed image would normally give a 400, and the image
  passed server-side validation.
- **Not a timeout:** the error came back in 0.28 s (the timeout was 60 s).
- **Not usage accounting:** an error carries no usage; the harness then counts the worst case, as designed.
- **Consistent with a rate limit:** in the minute before the failure the harness sent about 4 chat requests and 4
  estimate requests (≈ 18k input tokens per minute) with no pause between them. A balance or quota limit is also
  possible.
**Founder check (Kimi console, read-only):** Usage/Billing at 30 Nov 06:32 UTC (whether the rejected request was
billed, the remaining balance) and the account's rate-limit tier. This settles which 429 it was.

## 3. Money
- The ten successful calls cost **USD 0.2121** by Kimi's reported usage (prices USD 3 / 15 per million, as documented).
- The rejected call is almost certainly **not billed** (a rejected request generates no tokens), but this is unverified;
  the USD 0.0611 in the ledger is a **conservative reservation**, not a charge.
- Vision spending so far: capability USD 0.0223 + benchmark USD 0.2121 (+ 0.0611 reserved) = USD 0.2344 actual,
  USD 0.2955 recorded. Separate from the analysis allowance (unchanged).

## 4. Why nothing could be scored (my harness defect)
The harness printed each image's raw answer and the per-scenario results **only after all requests**. The stop threw
past that step, so **the ten raw answers were never written to the log** and the completed scenarios (S01–S09) **cannot
be scored offline**. Only per-call metadata survived (tokens, latency, cost, schema-valid, finish). This contradicts the
requirement to preserve complete per-image results, and the tests did not catch it because the fake server never
failed mid-run. Reporting accuracy as NOT_RUN was correct (an incomplete run is never a pass), but discarding the
completed answers was wrong.

## 5. Authorisation
`bench-2026-11-30-1` is consumed: the run-53 log holds its markers (first at 06:29:58 UTC; the guard refuses any reuse)
and the ledger records the run under `consumed_authorizations`, with no active authorisation left.

## 6. Recommended corrections (offline; for approval before any code change)
1. **Write each result immediately:** after every response, log one line with the raw answer, usage, latency and request
   id, before the next request; a later stop can no longer lose it.
2. **Log provider errors safely:** HTTP status plus the provider's error type/code (allow-listed characters only, no
   message text), `Retry-After` and request id; never the key.
3. **Partial accuracy:** on a stop, still score every scenario whose images all succeeded, and report
   `accuracy_result: INCOMPLETE` with those per-scenario results (never PASS while any scenario is missing).
4. **Pacing:** a fixed pause between paid requests (e.g. 20 s; 13 images ≈ 8 minutes, within the 20-minute job
   limit), still with no retries; on a 429 with `Retry-After`, stop and report it.
5. **Continuation mode:** a ledger authorisation can name an explicit list of images; the harness sends only those,
   with the frozen prompt, images and ground truth, and scores a scenario once every one of its images has a preserved
   answer from runs with the same frozen inputs.

**Decision needed:** because run 53's answers were not preserved, a continuation of only S10–S12 (3 images, ≈ USD 0.06)
would give accuracy for 3 of 12 scenarios. Accuracy for all 12 needs the 10 completed images requested again
(≈ USD 0.21). I recommend: (1) approve corrections 1–5; (2) then one complete 13-image run with the corrected harness
(new authorisation, cap USD 0.90; expected ≈ USD 0.27), or the 3-image continuation if spending must be minimised.
