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
3. Claude reads the log, commits the ledger record, and reports. The benchmark (≤ USD 0.90) is a separate approval.
