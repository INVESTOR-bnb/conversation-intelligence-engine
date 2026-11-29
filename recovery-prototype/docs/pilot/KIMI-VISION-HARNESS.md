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
