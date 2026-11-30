# Stage 3A — screenshot intelligence: offline implementation report (for architectural review)

Status: **implemented and tested offline. NOT deployed.**
- No migration applied, no function deployed, no paid request, no allowance raised.
- No real customer data processed.
- The analyst and reviewer prompts are unchanged: `prompts.ts` SHA-256 `103b332a…6071d0` is pinned by a unit test.
- VER-C-COMPLEX and every historical benchmark result are untouched; the frozen benchmark still verifies (`node freeze.mjs`).

Design baseline: `SCREENSHOT-INTELLIGENCE-IMPLEMENTATION-SPEC.md` revision 2 (approved). The five-book framework remains a separate milestone.

## 1. What was built (approved items 1–10)

| # | Item | Where |
|---|---|---|
| 1 | Server-side image validation and fingerprint verification | `_shared/extraction/imageCheck.ts` (port of the frozen checker; SHA-256 recomputed and compared with the recorded hash; PNG/JPEG structure; size and pixel limits; extraction envelope 600–1600 × 400–3600, aspect ≤ 3.4); `step.ts` also checks the storage path lies in the case's own folder |
| 2 | Resumable jobs, durable checkpoints, atomic claims | migration: `screenshot_extraction_jobs` / `_images` / `private.screenshot_extraction_raw`; `internal_claim_extraction_image` (conditional claim, one claimed image per job, stale claim → INTERRUPTED with the worst case HELD, never re-sent automatically); `internal_record_extraction_image` (answer, usage and settlement in ONE transaction, only from the claim holder); `extract-screenshots` processes one image per call and uses `EdgeRuntime.waitUntil` so a closed browser loses nothing |
| 3 | Shared Kimi ownership and request scheduling | migration: `private.provider_capacity` / `provider_request_log`, `internal_acquire_provider_owner` (exclusive lease; quiet-start admission for analysis; starvation guard), `internal_schedule_provider_request` (≤ 3 starts per rolling 60 s, estimates included, logged before sending); `_shared/edge/providerCapacity.ts`; analysis wiring below |
| 4 | Separate extraction spending | `private.extraction_spend_config` (OFF, monthly allowance USD 0), reservation from the provider's estimate `(ceil(est×1.10)+512)×3e-6 + 3000×15e-6`, monthly and per-business daily caps checked up front and per image, ≤ 2 jobs per case per day, ≤ 1 retry per image, post-request overrun check that stops the job and switches extraction off, founder reconciliation of held amounts |
| 5 | Speaker attribution, chronology, conservative overlap | `_shared/extraction/merge.ts` (byte-equivalent port of the frozen merge, plus POSSIBLE_GAP and unreadable-screenshot placeholders that never remove anything) |
| 6 | Android transcript review, mandatory confirmation | `src/live/transcript.ts` (rules), `src/live/transcriptReview.tsx` (business review: items needing a check first, whatever the confidence; edit with the original kept; change speaker; remove only events or duplicates; add messages marked "added by you"; confirm blocked while anything is unclear or unread); owner-role question in the screenshot form |
| 7 | Immutable versions and provenance | `case_transcripts` (UPDATE/DELETE refused by trigger), `case_transcript_heads` (the only "current confirmed"), `client_confirm_transcript` (ONE transaction: confirmed version + transcript message + evidence-version bump + head + audit; stale-review guard) |
| 8 | Confirmed transcript → existing text analysis | the transcript is a `case_messages` row of the existing kind PASTED_CONVERSATION (origin CONFIRMED_TRANSCRIPT), rendered by the database (`private.render_transcript`: statements quoted; deleted messages, calls and media as EVENT lines; forwarded marked "not written by this sender"); `private.evidence_manifest` v3 lists only the head's message and records screenshot hashes as provenance; TEXT cases keep manifest v2 unchanged |
| 9 | Tenant isolation, privacy, rollback | RLS on every new table; raw answers private; security-definer RPCs with membership checks; `businesses.data_class` + `private.processor_approvals` (none approved), enforced for extraction AND analysis; `screenshot-view` gives members of the case's business 5-minute signed URLs (authorised, rate-limited and audited in the database); `deploy/stage3a_rollback.sql` |
| 10 | Instructions inside screenshots | data-only extraction prompt (frozen v0.2), strict schema, local validation, deterministic merge in code, mandatory human confirmation; tests with injected instructions at the merge, step and review levels |

### Analysis-engine changes (approved, code only — no prompt change)

- `pipeline.ts`: `slot()` awaits the shared scheduler BEFORE the count timer and BEFORE the call timer (about 15 lines). If a start cannot be admitted, nothing is sent and usage 0/0 is reported. New start codes TRANSCRIPT_NOT_CONFIRMED and PROCESSOR_NOT_APPROVED.
- `handler.ts`: for Kimi only, takes the lease before anything is started or reserved. Busy gives `PROVIDER_BUSY`; an unavailable capacity service gives `PROVIDER_CAPACITY_UNAVAILABLE`, failing closed. The lease is released in `finally`.
- `evidence.ts`: accepts manifest v3; refuses a v3 snapshot that lists screenshots as model input or lacks the transcript provenance.
- `types.ts`: optional `awaitSlot` on the provider interface.
- SQL: `internal_reserve_ai_spend` accepts manifest v2 **or v3**. This is the only change, in a verbatim copy; no amount, limit or rate limit changed.
- Unchanged: token estimation, every timeout, the 130 s deadline, every spending check, the prompts.

## 2. Tests (all offline)

| Suite | Result |
|---|---|
| SQL (local Postgres): migrations, deploy files, deploy + Supabase helper | **862 assertions, 0 failures in each of the 3 modes**. 101 are new (`22_screenshot_intelligence.test.sql`): privacy gate, ownership, refusals, idempotency, claims, interruption, retry, reservation, envelope, overrun, caps, lease and scheduler, immutability, cross-tenant reads/writes, atomic confirmation, render, manifest v3, re-confirmation, TEXT unchanged, viewing, rate limit, privileges |
| Deploy rehearsal `test-deploy-3a.sh` | **16 / 16**: applies in one transaction; verify 10/10; second run refused with no change; fail-closed classification; TRANSCRIPT_NOT_CONFIRMED; TEXT manifest v2; rollback keeps transcripts, heads, messages and analyses; extraction withdrawn; unconfirmed screenshots still refused after rollback; second rollback refused; refusals with an analysis in progress or prerequisites missing |
| Unit (`npm run test:unit`) | **390 passed**. New: extraction core parity incl. replay of runs 58 + 60 (10); extraction step (7); provider scheduling in the pipeline under a virtual clock (6); transcript review rules (5) |
| Pipeline against the real local database (`test-pipeline-db.sh`, migrations AND deploy files) | **221 passed in each mode**, including Deno type-checks of `analyze-case`, `extract-screenshots` and `screenshot-view`. New `extraction-e2e.spec.ts` (4): request → one image per call → draft (overlap merged) → business confirmation → analysis from manifest v3; resume after an interrupted invocation; idempotency; 429 recorded once; screenshot viewing with cross-tenant refusal and expiry |
| Browser, mocked Supabase (`npm run test:live`) | **104 passed** (new: the owner question is required and recorded) |
| Browser, Stage-1 prototype (`npm run test:e2e`) | **18 passed** |
| Deno type-check of the three function entry points | in `test-pipeline-db.sh` |

**Not in CI.** The GitHub workflow runs unit, both browser suites and the build. The SQL, deploy-rehearsal and pipeline suites run locally only. Adding them to CI would make that evidence independently repeatable.

## 3. Security risks (ranked)

| # | Risk | Mitigation | Residual |
|---|---|---|---|
| 1 | Real customer data reaching an unapproved processor | `data_class` + `processor_approvals` (none approved), fail-closed for extraction **and** analysis; synthetic-only | Low; real data stays blocked until the provider terms and the Nigerian requirements are resolved |
| 2 | The shared Kimi limit breaking the analysis | lease + scheduler + quiet start + slot before timers; simulation margin ≥ 6.8 s; refusal before any spend | The provider's exact window algorithm is **unverified**: confirm in staging |
| 3 | Wrong words or speakers reaching analysis | frozen prompt, code-assigned speakers, mandatory confirmation, events never quoted | Depends on businesses actually checking |
| 4 | Screenshot exposure | founder-only storage; 5-minute case-scoped signed URLs; audit; rate limit | A URL already issued stays valid ≤ 5 min after a member is removed |
| 5 | Duplicate paid requests | lease, atomic claim, claim TTL above the wall clock, idempotency keys, no automatic retry | Low |
| 6 | Spend overrun | estimate-based reservation, envelope, post-request check stops the job and switches extraction off, caps, allowance 0 | The provider honouring `max_completion_tokens` at the limit is unverified; auto-recharge off is the outer limit |
| 7 | Cross-tenant access | RLS, RPC membership checks, server-built paths; SQL and e2e tests | Low |
| 8 | Evidence tampering | immutable versions, head pointer, hashes re-verified at analysis, stale-evidence refusal | Low |

## 4. Unresolved issues (honest list)

1. **The provider's real scheduling behaviour is unverified.** It needs one staging check (analysis and extraction back to back, no 429).
2. **`EdgeRuntime.waitUntil` on the hosted runtime is unverified.** If it is not honoured, a closed browser stops the step. The claim then expires as INTERRUPTED (held, never re-sent): safe, but slower.
3. **Function wall-clock.** One image can wait up to about 65 s for each of its two slots plus up to 60 s of generation. On a plan with a 150 s limit the invocation can be killed mid-wait.
   - The image is then INTERRUPTED, with its reservation held even if nothing was sent; it is reconciled by the founder.
   - Recommendation: confirm the plan's limit, or shorten `SLOT_WAIT_MS`.
4. **A refused slot uses the image's single retry** (image FAILED, nothing sent). This could cause friction under contention.
5. **No retry after the draft exists.** The business types or removes the "could not be read" placeholder instead.
6. **Real-world overlap gap.** When the next screenshot starts with a cut-off message, the frozen merge cannot prove the overlap. The repeats are kept and flagged for the business to remove (this is expected in SYN-PROPERTY P3). The rule is unchanged, so no message is ever silently deleted.
7. **Unverified:** whether the unchanged analyst interprets EVENT and FORWARDED lines correctly. This is the main purpose of the first SYN-PROPERTY / Case C-S analysis.
8. **Review UX gaps vs the spec.** "View in screenshot" opens the whole image; it does not zoom to the message box. "Add missing message" uses a simple prompt dialog. Both work, but they should be polished before a pilot business uses them.
9. **Raw-answer retention** (delete 30 days after confirmation) is not automated yet. It needs an admin script, as for screenshot retention.
10. **No load-time head re-check.** `evidence.ts` checks the v3 structure and the transcript message hash, but does not re-read the head at load time. A re-confirmation during a run is caught by the existing stale-evidence check (tested).
11. **Generated test fixtures** (ChatGPT images) are not authentic Android captures. They test reading and merging, not real device rendering or compression.
12. **Deployment-order dependency.** The Stage 3A analyze-case code needs the Stage 3A database. If deployed first it fails closed (`PROVIDER_CAPACITY_UNAVAILABLE`, no spend).
13. **After the migration every business is UNCLASSIFIED**, so all analyses are refused until the founder classifies the synthetic test business. This is intended (fail closed), but it is an operational step.

## 5. Recommended deployment sequence (each step separately approved)

1. Read-only preflight `supabase/proposed/preflight_stage3a.sql`. Confirm which businesses are synthetic and that no analysis is in progress.
2. Apply `supabase/deploy/stage3a_deploy.sql` (one transaction, self-checked). Run `stage3a_verify.sql`; expected PASS (10 pass, 0 fail).
3. Founder: `select public.founder_set_business_data_class('<synthetic business id>', 'SYNTHETIC');`
4. Deploy `analyze-case` (Stage 3A code) code-only. Verify it is unchanged for a TEXT case.
5. **Staging verification of scheduling (paid; separate approval):** one baseline text analysis, labelled as a *baseline evaluation of the existing engine*. Expect no 429 and the 4 request starts logged.
6. Deploy `extract-screenshots` and `screenshot-view` (code-only).
7. Founder sets the extraction allowance **[APPROVAL]** and `enabled = true` for the synthetic validation only.
8. Frontend release behind the preview switch (synthetic business only).
9. Validation run on SYN-PROPERTY-COMPLEX-001 (the six verified fixtures; cap USD 0.40 from the remaining USD 0.430084). Recalculate the remaining budget from actual + held amounts immediately afterwards.
10. Business confirmation, then the separately approved baseline psychological analysis (existing prompts; not evidence for the five-book framework).

Rollback at any step: `stage3a_rollback.sql`. It keeps transcripts, messages, analyses and refusals. Redeploy analyze-case v37 first if the analysis itself must be rolled back.

## 6. Spending

Nothing was spent by this work.

| Allowance | Committed | Remaining |
|---|---|---|
| Screenshot validation (USD 1.00) | USD 0.569916 | **USD 0.430084** |
| Analysis (USD 3.00) | USD 1.0506 | — |

Rules from here:
- After every paid stage, the remaining amount is recalculated from actual plus held amounts.
- Expected costs never replace the worst-case reservation check: the harness and the database both reserve the worst case before each request.
