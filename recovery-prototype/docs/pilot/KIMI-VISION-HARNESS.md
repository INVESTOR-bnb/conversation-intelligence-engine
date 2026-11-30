# Kimi vision — isolated harness, spending controls and approval steps (Phase 1b)

Status: prepared and tested offline; **no paid call made**. Kimi-first: no other provider or subscription.

## 1. What runs
`benchmarks/screenshot-extraction/kimi-harness.mjs`, started only by the protected workflow targets
`paid-vision-capability` and `paid-vision-benchmark` (same gate as every paid target: manual dispatch, this branch,
`expected_sha` = branch head, founder approval of the `staging-paid` environment). The harness step receives the
**Kimi key only** (no Supabase token), reads synthetic screenshots from the repository, and never touches Supabase,
the analysis pipeline or its USD 3 analysis allowance.

| Mode | Images | Hard cap | Output cap per request | Precondition |
|---|---|---|---|---|
| capability | 1 (`S02-dark-pidgin`: dark mode, Pidgin, emojis) | **USD 0.10** | 4,000 tokens | no capability run recorded |
| benchmark | all 13 (12 scenarios) | **USD 0.90** | 3,000 tokens | a capability **PASS** recorded; no benchmark run recorded |

## 2. Spending controls (all checked before any paid request; all tested)
1. **Ledger** `benchmarks/screenshot-extraction/spend-ledger.json`: approved budgets (0.10 / 0.90, clamped to hard caps
   in code); each mode runs once; the benchmark needs a recorded capability PASS. A record is added only by a reviewed
   commit from the run's `LEDGER_RECORD` line, so a second run needs a deliberate new approval.
2. **Images validated server-side** (PNG/JPEG structure, no trailing data, dimensions ≤ 4096 × 16384, ≤ 5 MB,
   SHA-256 equal to the ground truth) before any network request.
3. **Model id** `kimi-k3` must be listed by `GET /v1/models` (free).
4. **Per request worst case** = official token estimate (`POST /v1/tokenizers/estimate-token-count`, free) × USD 3/M
   + max_completion_tokens × USD 15/M; refused if spent + worst case > cap. No estimate → no paid request.
5. **One request per image**, no retries, no streaming, fixed output cap, 90 s (capability) / 60 s (benchmark) timeout.
6. **Cost** = reported usage × the same prices (the reviewed kimi-k3 price row, USD 3 / 15); missing or inconsistent
   usage counts the full worst case and stops the run.
Expected: capability ≈ USD 0.01–0.03 (worst case ≈ USD 0.075 with a ~5,000-token image); benchmark ≈ USD 0.15–0.35
(worst case enforced ≤ USD 0.90). Prices from Kimi's official docs (read via search; verify against the first usage).
Optional extra protection on Kimi's side: a spending limit on the Kimi account (founder's console), if available.

## 2a. Durable one-time guard (architect requirement 1)
The repository ledger alone cannot stop a workflow re-run, a second dispatch, or a run that paid but was interrupted
before the ledger commit. `runGuard.mjs` uses GitHub's own run history, which the workflow cannot edit:
- The ledger holds an **authorisation id** per mode (`cap-2026-11-30-1` for the first capability test). A new run needs
  a new id, added only by a reviewed commit.
- Immediately **before** the paid request the harness writes, synchronously (`fs.writeSync`, not buffered), the line
  `RRE_PAID_REQUEST mode=capability authorization=cap-2026-11-30-1 …` to the job log.
- Before that, it lists every run of this workflow and every job (all attempts) and **refuses** if any other job's
  harness step is still running (concurrent dispatch), if any earlier harness log contains `authorization=<id>`
  (already used, even if that run crashed), or if an earlier harness log cannot be read (fail closed). It refuses any
  re-run attempt (`GITHUB_RUN_ATTEMPT` > 1) and any GitHub API failure. The paid job's concurrency group already
  serialises runs, so a second dispatch waits and then finds the first run's marker.
- Permissions: the paid job gains `actions: read` (read-only) and the harness step gets the run's own `github.token`.
Residual risk: a repository administrator deleting the earlier run's logs would remove the evidence; GitHub keeps logs
for 90 days by default. After the capability run, the ledger record is committed as well (two independent records).

## 2b. Cost accounting: what is enforced where (architect requirement 3)
| Item | Value | Enforced by |
|---|---|---|
| Input price | USD 3 per million tokens (all prompt tokens, image included; no cached-input discount taken) | **Application** constant = the reviewed kimi-k3 price row; source: Kimi official docs via search (direct page fetch blocked here) |
| Output price | USD 15 per million tokens (reasoning tokens counted as output) | **Application** constant, same source |
| Input tokens before the call | Kimi token-estimate endpoint × 1.25 + 256 (margin: the estimate is not the bill) | **Application** (estimate from the provider, decision by the harness) |
| Output tokens | `max_completion_tokens` 4,000 (capability) / 3,000 (benchmark) | **Provider** parameter. UNVERIFIED that it includes reasoning tokens; the harness stops if a response reports more |
| Cap per run | USD 0.10 / 0.90: a request is sent only if spent + worst case ≤ cap | **Application** |
| Bill after the call | reported `prompt_tokens` × 3/M + `completion_tokens` × 15/M | Provider-reported usage, application arithmetic |
| Absolute ceiling | the Kimi account's prepaid balance / any spend limit set in the Kimi console | **Provider** (founder's account; not verified from here) |
Capability worst case: a request is refused unless the estimate is ≤ 10,461 input tokens, so the most it can risk is
≈ USD 0.0397 input + USD 0.060 output ≤ USD 0.10. Expected actual: ≈ USD 0.01–0.03. The only way to exceed the
application cap is the provider not honouring `max_completion_tokens` (detected and reported, not preventable inside
one request) or a price different from the documented one; both are what this test measures.

## 2c. Reporting and preservation (architect requirements 2 and 4)
The log has two separate sections and the ledger record has two separate results:
- **TECHNICAL CAPABILITY** (`technical_result`): model listed, image accepted, estimate accepted, usage reported,
  schema-valid answer, finished normally, provider cap held, estimate within margin, latency.
- **EXTRACTION ACCURACY** (`accuracy_result`): the scorer against ground truth: zero critical failures required;
  exact-text rate, character error rate, speaker accuracy, times, flags, order. A schema-valid answer can still fail here.
- A full result block between `RRE_RESULT_JSON_BEGIN` / `RRE_RESULT_JSON_END`: the raw model answer (unchanged), the
  assembled transcript, the ground-truth file, per-message differences (expected vs extracted text, character error
  rate, expected vs derived speaker, model side, times, flags), critical failures, latency, estimate, reported usage,
  reasoning tokens, finish reason, request id and cost. Claude commits it unchanged to
  `benchmarks/screenshot-extraction/results/` for independent review (synthetic content only; no key, no
  reasoning text). The benchmark unlocks on a technical PASS; accuracy is judged separately by the architect.

## 3. What the capability test verifies (the open questions)
Exact model id listed; image input accepted as a base64 `image_url` data URI; the token-estimate endpoint accepts
images (and how close it is to the billed `prompt_tokens`); `response_format` json_schema (strict) works with an image;
`reasoning_effort` and `max_completion_tokens` accepted; usage fields present; latency; cost from usage; transcript
quality on one dark-mode Pidgin screenshot (scored: zero critical failures expected, not required for a technical PASS).
PASS = model listed, estimate worked, one response with trusted usage and a schema-valid answer.

## 4. Architect corrections (implemented in the harness modules, tested)
1. **No removal on text and time alone** (`merge.mjs`): an overlap is merged only for a contiguous block of ≥ 2
   identical messages (side, text, time, kind) at the END of one image and the START of the next. Any other identical
   message is kept and flagged `POSSIBLE_DUPLICATE` for the business to decide.
2. **Ownership per image, mixed ownership prohibited** (`merge.mjs`, schema `images[].owner_role`): each image carries
   the declared owner role; if a case's images disagree or any is UNKNOWN, every speaker is UNCLEAR with a note.
   Speaker = side + owner role, computed in code; the model never names roles.
3. **Server-side image validation** (`imageCheck.mjs`, pure JS, ports to the extraction function): structure, end
   marker with no trailing data (no polyglots), dimensions, size, SHA-256 against the recorded hash.
4. **Rollback preserves confirmed transcripts and provenance** (design rule for the Stage 3A migration): rollback never
   drops or edits `case_transcripts`, `case_messages` rows of kind CONFIRMED_TRANSCRIPT, `screenshot_extractions` or
   analyses; it only disables new extraction (frontend flag, function removed) and revokes the new RPCs. The enum value,
   tables and manifest v3 support stay, so existing analyses and their provenance remain readable and valid; the
   rollback self-check proves every row in `public`/`private` is unchanged (as Stage 2B-1 does).

## 5. Immediate safeguard (prepared, not deployed)
`src/live/workflow.ts` (`SCREENSHOT_TEXT`, `screenshotUploadEnabled`), `src/live/pages.tsx`, `src/live/workflowUi.tsx`:
the business form disables "Upload screenshots" with "Screenshot reading is coming soon. Please paste the
conversation text for now."; the founder screen shows no "Run paid analysis" for a screenshot case, with the reason.
The upload code stays for Phase 3 behind a per-browser preview switch (localStorage key `rre.preview.screenshot-upload`;
a business using it still cannot get a paid analysis, which the founder gate and the server both refuse). Tests:
`tests/live/workflow.spec.ts` (two safeguard tests), `tests/live/demoHeader.spec.ts`, `tests/live/screenshots.spec.ts`.
Deploy later via `frontend-check` then `frontend`; rollback to the current Cloudflare deployment (`4747d8a`).

## 6. Founder steps (one at a time)
1. **Case C ledger check (read-only):** run the query in `CASE-C-SCREENSHOT-ROOT-CAUSE.md` section 4 in the Supabase SQL
   Editor; expected `SCREENSHOTS`, pasted text 0, screenshots ≥ 1, analysis v1 ERROR, ledger_rows 0, committed 1.0506.
2. **Approve the capability test** (one synthetic screenshot, ≤ USD 0.10): GitHub → Actions → "Deploy recovery
   prototype" → Run workflow → branch `claude/revenue-recovery-engine-stage-1-8xg8vf`, target
   `paid-vision-capability`, expected_sha = the commit Claude gives → approve `staging-paid` when asked.
   **Do not press "Re-run"** on that run afterwards: the guard would refuse it anyway, and a new test needs a new
   authorisation.
3. Claude reads the log, commits the ledger record, and reports. The benchmark (≤ USD 0.90) is a separate approval.

## 7. Benchmark readiness (13 images) — after the run-50 decisions (30 Nov 2026)
**Architect decisions implemented:**
1. Kimi K3 retained; prompt `rre-extract-v0.2` (exact-emoji rule with UNCERTAIN_TEXT) approved for synthetic evaluation.
2. Scoring policy **`rre-score-v2`** (default): changed words → critical `SILENT_CORRECTION` (flagged or not); a different
   emoji → critical `EMOJI_MISREAD` when unflagged, a fidelity error requiring human verification when the message is
   flagged UNCERTAIN_TEXT/ILLEGIBLE_PART; skin tone only → non-critical fidelity error `EMOJI_SKIN_TONE` requiring human
   review. Every difference still counts against exact transcription (`exact_text_full_messages`, character error rate).
   Results list `fidelity_errors`, `requires_human_verification` (with reasons, including cropped and possible duplicates),
   `uncertainty_flags` and `text_errors_by_confidence`.
3. **Model confidence never bypasses verification:** every assembled transcript carries `verification_required: true`;
   run 50's two wrong messages were both reported HIGH confidence.
4. **Never infer from skin tone:** emoji (including skin tone) are transcribed only for fidelity. The extraction never
   derives traits from them, and the Phase 3 analysis must carry an explicit rule: emoji skin tone is never used to
   infer a buyer's personality, ethnicity, intentions or purchasing capacity (to be added with the transcript markers;
   any analysis-prompt change needs its own approval).
5. **History preserved:** run 50 stays scored under `rre-score-v1` (its policy; reproduced exactly by a test) and its
   record and archived image are unchanged; `rre-score-v1.1` reproduces the classification added in `e4186b5`.

**Frozen inputs** (`benchmarks/screenshot-extraction/benchmark-freeze.json`, regenerate only by a reviewed commit):
prompt version and SHA-256 of the prompt text + schema, scoring policy, model, and SHA-256 of the 13 images, 12
ground-truth files, renderer, scenarios, assembly, scoring, validation, guard, harness and freeze tool. The harness
refuses a benchmark run if anything differs; a unit test fails if the files drift from the manifest.

**Authorisation:** `bench-2026-11-30-1` (one time; durable guard as for the capability test). Cap **USD 0.90**
(application-enforced). Output cap per image 3,000 tokens (provider-enforced, reasoning inclusion unverified).
**All 13 images are evaluated** unless a safeguard stops the run: a token estimate unavailable, the cap reached, an HTTP
error or untrusted usage (no retries), or a completion above the output cap. An invalid answer for one image does not
stop the run; that scenario is reported as not scored. Expected cost ≈ USD 0.25–0.35 (run 50: USD 0.0223 per image);
even at the worst case for every image (≈ USD 0.062 each) all 13 fit under USD 0.90.

**Preserved per scenario** (one `RRE_RESULT_SCENARIO` line each, plus a summary): raw answer per image, assembled
transcript, ground-truth file, per-message differences, critical failures, fidelity errors, verification list,
uncertainty flags, confidence on errors, latency, estimate, reported usage, reasoning tokens, finish reason, request id,
cost. Claude commits them unchanged to `benchmarks/screenshot-extraction/results/`.

## 8. Harness v2 (after run 53) — implemented offline, tested, no paid request
| Requirement | Implementation | Test (`tests/unit/kimiVisionHarness.spec.ts`) |
|---|---|---|
| Persist each response before the next request | `checkpoint.mjs`: one record per request (raw answer, usage, latency, request id, finish, cost, inputs fingerprint) written synchronously to the log **and** appended with fsync to `$RUNNER_TEMP/rre-vision-checkpoints.jsonl` before the next request | "HTTP 429 after ten successes": every OK checkpoint precedes the next request marker |
| Recoverable after failure, cancel or timeout | The log (GitHub keeps partial logs) + an `always()` step uploading the JSONL as artifact `rre-vision-checkpoints-<run>-<attempt>` (`actions/upload-artifact`, pinned to commit `cf430e0…`, v7.0.2, 90 days); SIGINT/SIGTERM writes the ledger record with the in-flight request at its worst case | "interrupted run (SIGTERM)" |
| 429 after ten successes, recover and score offline | `recover.mjs` (log or artifact → `results/checkpoints/`), `score-offline.mjs` | ten answers recovered from the log alone and from the artifact alone; the nine completed scenarios scored; accuracy INCOMPLETE |
| Malformed answers, missing usage, timeouts | malformed answer kept, run continues, scenario unscored (accuracy FAIL); missing usage or timeout → ERROR checkpoint, worst case charged, stop, no retry | three tests |
| Safe provider error details | HTTP status, error type/code (allow-listed characters), `Retry-After`, request id; never the message text or the key | 429 test (message text not logged) |
| Partial accuracy | always scored from every preserved answer: PASS only if all 12 scenarios scored with zero critical failures; INCOMPLETE if some are missing; FAIL on a critical failure or invalid answer | 429, malformed, continuation tests |
| Continuation without repeats | ledger `active_authorization.images` names the images; preserved answers in `results/checkpoints/*.jsonl` with the same **inputs fingerprint** (prompt text and schema, model, scoring policy, every image and ground-truth hash; harness code excluded) are reused and never requested again; different fingerprints are reported and never merged | continuation and fingerprint tests |
| Pacing from verified limits | `kimi-account-limits.json` (requests/min, tokens/min, safety factor); no paid request while `verified` is false; interval = max(60 s / RPM, tokens per request × 60 s / TPM) × safety factor before every Kimi request | pacing test |
| Cumulative budget USD 1.00 | ledger `total_budget_usd` 1.00 minus the sum of every run's `actual_usd`; cap = min(authorisation, hard cap, remaining); **up-front reservation** of every planned image's worst case (free estimates) must fit, else refused with the largest stage that fits | cumulative-budget test |

**Ledger now:** committed USD 0.295605 (run 50 USD 0.022332 + run 53 USD 0.273273, the latter including USD 0.061125 held
for the rejected request); **remaining USD 0.704395**. No active authorisation. Run 53 is preserved as a failed experiment.

## 9. Proposed execution plan (each step a separate approval)
Worst case per image with run-53 estimates and 3,000 output tokens: USD 0.061125 (phone screenshots), USD 0.052053
(S04). All 13: USD 0.785553 — **does not fit** the remaining USD 0.704395, so the run is staged (no allowance increase):
1. **Founder (read-only, Kimi console):** the account's rate limits (requests and tokens per minute; tier), whether the
   rejected run-53 request (30 Nov 06:32:51 UTC) was billed, and the balance. Claude commits the verified limits to
   `kimi-account-limits.json` (reviewed); until then the harness refuses.
2. **Stage 1 — 11 images** (S01–S10, 10 complete scenarios): worst-case reservation USD 0.663303 ≤ 0.704395; expected
   ≈ USD 0.21–0.24 (run 53: USD 0.0212 per image). New authorisation (cap USD 0.70).
3. Claude recovers stage 1's checkpoints into `results/checkpoints/` (reviewed commit) and reports partial accuracy.
4. **Stage 2 — continuation, 2 images** (S11, S12): worst case USD 0.12225, fits the remaining budget after stage 1;
   expected ≈ USD 0.04. New authorisation. Accuracy then covers all 12 scenarios without repeating any stage-1 request.
Expected total ≈ USD 0.25–0.28; cumulative spend ≈ USD 0.55–0.58 of USD 1.00.

## 10. Verified account limits and the central rate limiter (30 Nov 2026)
Founder-verified in the Kimi console (`kimi-account-limits.json`): **Tier 0, concurrency 1, 3 requests/minute, 500,000
tokens/minute, 1,500,000 tokens/day**, balance USD 9.12096, auto-recharge off. Run 53 sent about 8 requests in its last
minute (estimates and chats, no pause), far above 3/minute: the most likely cause of its HTTP 429.

| Requirement | Implementation | Test |
|---|---|---|
| One limiter for every Kimi request | `ratelimit.mjs` `RateLimiter`: the model list, every token estimate (not documented as exempt, so counted) and every chat completion go through it | harness test: all 27 requests carry the limiter's timestamp; 13 estimates counted |
| ≥ 25 s between requests | floor `HARD_MIN_INTERVAL_MS = 25 000` in code, whatever the file says; the interval can only grow (60 s / RPM × 1.25 = 25 s; tokens/minute) | `kimiRateLimit.spec.ts`: starts 0, 25, 50, 75 s…; at most 3 in any 60 s; a 10 s interval is rejected |
| Concurrency 1 | a queue: the next request starts only after the previous one finished (a slow response delays the next start); a failed request still holds its slot | concurrency and failure tests |
| No analysis at the same time (shared key) | workflow steps before and after the harness (read-only, Supabase token only): before refuses if an analysis is in progress (PENDING analysis, ANALYZING case, unsettled reservation) and records the start; after (`always()`) fails visibly if any analysis or reservation was created during the benchmark. Founder rule: do not press "Run paid analysis" during a benchmark | `paid-staging.spec.ts` against the local database |
| Daily tokens | the run's worst-case tokens (estimates + worst input + output cap) must fit 1,500,000/day | in the harness before any paid request |
| Timeouts | harness step 40 min, job 45 min: 13 images = 27 requests × 25 s ≈ 11 min of pacing (≈ 12–16 min with responses) | workflow test |
| Simulated clock and 429 | `RRE_TEST_VIRTUAL_CLOCK` (tests only): the fake Kimi enforces 3/minute on the limiter's clock: a full 13-image run gets no 429; at 2/minute the 429 comes during the free estimates and the run stops before any paid request | harness tests |
| Preserve each answer; partial scoring | unchanged from section 8 (checkpoint before the next request; log + artifact; INCOMPLETE) | section 8 tests |

## 11. Recommended execution plan (each step separately approved)
Remaining cumulative screenshot budget: **USD 0.704395** (of USD 1.00). Worst case per image: USD 0.061125 (phone
screenshots), USD 0.052053 (S04); all 13 = USD 0.785553 > 0.704395 → **staged**:
1. **Stage 1 — 11 images** (S01–S10 = 10 complete scenarios): 23 Kimi requests (1 model list + 11 estimates + 11 chats)
   ≈ 10–14 minutes; worst-case reservation USD 0.663303; expected ≈ USD 0.21–0.24. Authorisation `bench-s1-…`, cap
   USD 0.70, images = the 11. Founder: do not run a psychological analysis during the run.
2. Claude recovers stage 1's checkpoints (log or artifact) into `results/checkpoints/` by a reviewed commit and reports
   technical capability and partial accuracy (INCOMPLETE until stage 2).
3. **Stage 2 — continuation, 2 images** (S11, S12): 5 requests ≈ 3 minutes; worst case USD 0.12225 (fits the remainder
   after stage 1); expected ≈ USD 0.04. Authorisation `bench-s2-…`, images = the 2. Stage-1 answers are reused, never
   requested again; accuracy then covers all 12 scenarios.
Expected total ≈ USD 0.25–0.28 (cumulative ≈ USD 0.55–0.58 of 1.00). The Kimi balance (USD 9.12) covers it with no
recharge; the tier is unchanged.

## 12. Stage 1 readiness (11 images, S01–S10) — prepared, not run
**Authorisation:** `bench-s1-2026-11-30-1` (mode benchmark, one time), images exactly: S01, S02, S03, S04, S05 (2
images), S06, S07, S08, S09, S10 (JPEG) = 11. **Cap USD 0.70** (remaining cumulative USD 0.704395); up-front
worst case with run-53 estimates USD 0.663303. Prompt `rre-extract-v0.2`, policy `rre-score-v2`, frozen inputs
unchanged (inputs fingerprint and prompt fingerprint identical to run 53's freeze). Tier 0 limits enforced: 25 s
between Kimi request starts, one request at a time; 23 Kimi requests ≈ 10–14 minutes.

**How completed answers survive a cancel or a runner failure (honest limits):**
| Event | Log (written per answer, before the next request) | Artifact (`always()` step) | Spend record |
|---|---|---|---|
| Provider error, timeout, our stop | kept | uploaded | complete |
| Workflow cancelled / step timeout | kept (GitHub keeps partial logs) | uploaded (`always()` runs on cancel) | written on SIGINT/SIGTERM |
| Runner terminated abruptly (machine lost) | kept up to what had streamed: lines are streamed live while the step runs (run 53's log was complete to the second of its stop), and each answer precedes the next request by at least ~25 s of pacing | **not uploaded** | reconstructed from the per-request markers, each carrying its worst case (never under-counted) |
The log is therefore the primary channel and does not depend on the end-of-run artifact; the artifact is a second
copy. Not testable offline: GitHub's own log streaming on an abrupt runner loss; the worst case is losing the last
answer written seconds before the loss (its cost is still counted at its worst case from its marker).

**Results:** every answer is a `RRE_CHECKPOINT` line (raw output, usage, latency, cost, request id). Each scenario is
scored as soon as its last image is preserved (`RRE_RESULT_SCENARIO … "immediate":true`, before the next request).
The record separates **`stage_accuracy`** (over the 10 scenarios in scope; a partial result) from **`accuracy_result`**
(the full 12-scenario benchmark, which stays **INCOMPLETE** after stage 1) and `benchmark_complete: false`.
