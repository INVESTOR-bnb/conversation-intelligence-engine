# Screenshot Intelligence — implementation specification, revision 2 (for architectural approval)

Status: **specification only.**
- Nothing is built, deployed or applied.
- No paid request is made.
- No allowance is raised.
- The psychological analysis prompts (`prompts.ts`, `rre-6l-analyst-v8.1+reviewer-v7.1`) are unchanged.
- `VER-C-COMPLEX` is untouched.

Revision 1 (commit `86bac73`) is kept as `SCREENSHOT-INTELLIGENCE-IMPLEMENTATION-SPEC-r1.md`. This revision applies the architect's eight corrections; each is marked **[C1]…[C8]**. Items marked **[APPROVAL]** need their own founder approval.

Offline evidence added in this revision:
- `proposals/screenshot-intelligence/providerSchedule.mjs` — a timing simulation of the existing analysis pipeline, using its real constants read from source;
- `proposals/screenshot-intelligence/extractionJob.mjs` — the job state machine;
- `tests/unit/screenshotProposalModels.spec.ts` — 9 tests covering both models.

These are proposal models, not runtime code, and no function imports them.

---

## 0. Corrections at a glance

| # | Architect correction | Resolution |
|---|---|---|
| C1 | The lease's planned-requests rule could permanently reject analysis | **Ownership** (one holder, time-limited) is separated from **scheduling**: every request start, token estimates included, is admitted by a provider-wide rolling window. Simulation result: **fixed 25 s spacing fails** the existing analysis in 87 of 225 measured cases. **The verified limit (3 starts per rolling 60 s, one at a time), plus quiet-start admission, plus the pipeline awaiting its slot before starting each timer, passes every case with ≥ 6.8 s margin, including +20% latency.** Exact required change in §9 |
| C2 | Android resumability | Server-authoritative job state; atomic claim before any paid request; claim time-limit longer than the function's wall clock; interrupted requests HELD and never re-sent automatically. Demonstrated in the model tests (§6) |
| C3 | Founder-only storage vs business verification | New `screenshot-view` function: membership- and case-checked, **5-minute signed URLs**, audited. No change to storage policies (§15) |
| C4 | Spending safety | **Token estimation retained** for every image. The reservation formula is corrected from evidence (actual = estimate + 377 in 13/13 requests). Dimension envelope enforced; actual usage checked against the reservation after every request; overrun stops the job. **Not described as a provider billing ceiling** (§17) |
| C5 | Transcript trigger vs confirmation conflict | Transcript versions are **fully immutable** (no UPDATE at all). "Current confirmed" is a separate head pointer. One confirm transaction writes version, message, evidence bump and head. Only the head's message reaches analysis (§12) |
| C6 | Privacy enforcement and rollback | Server-side `data_class` per business and `processor_approvals` per provider and purpose; extraction **and analysis** refuse real data until approved; fail-closed default. Rollback keeps every guard (§13, §20) |
| C7 | Real Android validation with one phone | `validation/real-android-v1/`: 6 screenshots, fixed expected texts, Android steps for WhatsApp + WhatsApp Business on one phone (or a consenting partner), and two real-model injection tests (§22) |
| C8 | Scope | Prompts unchanged (hash pinned by a test in the build); VER-C-COMPLEX untouched; benchmark not expanded |

---

## 1. End-to-end flow

```
Business (Android): Screenshots case → owner role (SELLER | PROSPECT | NOT SURE) → 1–10 screenshots → submit
Founder: "Read screenshots" → founder_request_extraction(case, idempotency_key)
   guards: founder; processor_allowed(business, EXTRACTION); synthetic-only (§13); caps; one active job per case
Server-driven job (§6): each invocation claims ONE image atomically, then:
   validate file (§3) → token estimate (scheduled request) → reserve from the estimate (§17)
   → generation request (scheduled) → answer + usage + settlement in ONE transaction
   The founder's browser only nudges and displays; closing it loses nothing (§6)
Merge (deterministic code) → transcript version 1 (immutable)
Business (Android): review with case-scoped screenshot access (§15) → edits = new immutable versions → CONFIRM
   one transaction: confirmed version + transcript message + evidence_version bump + head pointer (§12)
Founder: existing "Run paid analysis" → founder_start_analysis requires the head; manifest v3; unchanged prompts
   analyze-case takes the provider ownership lease (quiet start) and schedules its 4 requests (§9)
```

## 2. Android-friendly uploads

Unchanged from revision 1: existing re-encode on device, hash, idempotent positions, resume, PNG/JPEG output, ≤ 10 files of ≤ 5 MB.

Additions:
- the owner-role question;
- "take normal screenshots" guidance;
- the server's **extraction dimension envelope** (§17): width 600–1600 px, height 400–3600 px, aspect ratio ≤ 1:3.4. Images outside it are refused for extraction with a plain message. They can still be uploaded and viewed, and the business can paste text instead.

## 3. Server-side validation and fingerprints

Per image, before any provider request:
1. Path ↔ case ↔ business check.
2. Service-role download (5 MB cap).
3. **Recompute SHA-256** and require it to equal `case_screenshots.sha256`.
4. Decode check (port of the frozen `imageCheck.mjs`: magic bytes, structure, dimensions, declared MIME equal to the real type).
5. Dimension envelope check.
6. Copy into the job's frozen image manifest.

On a mismatch the image is FAILED with a code, and nothing is requested or spent.

## 4. Ownership and speaker attribution

Unchanged from revision 1:
- the model reports only the side;
- code assigns the speaker from the declared owner (`merge.mjs speakerFor`);
- mixed ownership or NOT SURE gives UNCLEAR;
- group senders are mapped by the business in review;
- every change is a new version.

## 5. Extraction jobs (validated kimi-k3 integration)

- New function `extract-screenshots`. Settings are exactly as validated: `kimi-k3`, prompt `rre-extract-v0.2`, schema from `prompt.mjs`, `max_completion_tokens` 3,000. The build adds byte-equality tests against the frozen files.
- **Token estimation is kept [C4]:** for each image, a free estimate request comes first. It is a scheduled request (§9) and the reservation is computed from it (§17).
- The image content part is added to `kimiProvider.ts` **for the extraction path only**. Analysis stays `textOnly`.
- No automatic retry of any paid request.

## 6. Durable, server-authoritative progress and safe resume [C2]

**Where the state lives.** In the database, never in the browser:
- `screenshot_extraction_jobs` and `screenshot_extraction_images`, one row per image per attempt;
- raw answers in `private.screenshot_extraction_raw`.

**How the job advances.**
- `extract-screenshots` is called with `{job_id}` by the founder screen. The screen polls every 10 s while open.
- Each invocation:
  1. runs `internal_claim_extraction_image(job_id, invocation_id)`: **one transaction** with a conditional `UPDATE … SET state='CLAIMED' WHERE state='PENDING' … RETURNING`, and a partial unique index allowing at most one CLAIMED image per job;
  2. responds at once (`202 {state}`);
  3. finishes the image in a background task (`EdgeRuntime.waitUntil`). It therefore does not depend on the browser staying connected.
- The answer, usage and spend settlement are written in **one transaction**, accepted only from the claim holder of that attempt.

**Invariants** (each tested in `screenshotProposalModels.spec.ts`):

| | Guarantee |
|---|---|
| I1 | A paid request is sent only by the invocation that won the atomic claim of that image attempt |
| I2 | At most one claimed image per job, and one provider owner at a time (§9) |
| I3 | DONE is terminal; a DONE image is never claimed again |
| I4 | A claim older than its time limit becomes INTERRUPTED with its worst case **HELD**; it is never re-sent automatically |
| I5 | The claim time limit (180 s) is longer than the function's hard wall-clock limit, so a live invocation cannot outlive its claim. A dead claim cannot write a late result |
| I6 | Only the founder's explicit retry (at most one per image, with a new reservation) creates a new attempt |

Demonstrated scenarios:
1. **Chrome closed after the claim:** the background task records the answer; reopening shows DONE; nothing is re-sent.
2. **Two tabs, double tap, replay:** one claim and one paid request. The same idempotency key returns the same job; a second job is refused while one is active.
3. **Runtime killed or network lost mid-request:** the claim expires to INTERRUPTED (HELD) and the job continues with the next image. A late write from the dead claim is ignored. Only the founder's single retry sends that image again.

**If the background task is not honoured** (to be verified at the first staging deploy): the invocation still holds the claim. If the runtime stops it, I4 applies. That is safe (HELD, no duplicate), only slower.

## 7. Overlap detection without deleting real repeats

Unchanged from revision 1 (the frozen `merge.mjs` rule):
- merge only a block of ≥ 2 identical messages at an image boundary;
- a single matching message is kept twice and flagged `POSSIBLE_DUPLICATE`;
- repeats inside one image are never touched;
- `POSSIBLE_GAP` when consecutive images do not overlap and the time or date jumps.

The real-Android test RA3–RA4 checks both the overlap merge and two genuine "Ok" messages in the same minute (§22).

## 8. Exact transcription and flags

Unchanged from revision 1:
- verbatim words, Pidgin, currency, times and emojis;
- flags CROPPED_TOP/BOTTOM, ILLEGIBLE_PART, UNCERTAIN_TEXT, EDITED, FORWARDED, plus DUPLICATE_OVERLAP, POSSIBLE_DUPLICATE and POSSIBLE_GAP from the merge;
- times and dates are stored raw;
- skin tone is never used for inference.

## 9. Provider-wide ownership and scheduling [C1]

### 9.1 What revision 1 got wrong

Revision 1 admitted a holder only if its *planned* requests fitted the 60 s window. An analysis needs 4 requests (estimate and call, for analyst and reviewer). Against a limit of 3 per minute, that could never be admitted. Ownership and rate scheduling are separate concerns.

### 9.2 Design

**Ownership lease** (exclusive; says nothing about request counts):
- `private.provider_capacity(provider pk, holder_kind, holder_id, lease_expires_at, analysis_waiting_since)`.
- `internal_acquire_provider_owner(provider, kind, id, ttl)` grants the lease if no unexpired lease is held by someone else, with two extra conditions:
  - **Quiet-start admission for analysis:** there must be no request start in the previous 60 s. Otherwise it returns `PROVIDER_BUSY` with `retry_after`, **before any reservation or spend**, and records `analysis_waiting_since`.
  - **Starvation guard:** while an analysis has waited for less than 3 minutes, extraction cannot claim a new image. The analysis therefore gets the next quiet minute (at most about 60 s after the current image).
- Time limits: analysis 150 s (above its 130 s deadline); extraction, one image, 120 s. An expired lease frees itself.

**Request scheduler** (every Kimi request, estimates included):
- `internal_schedule_provider_request(provider, kind, id)`, in one transaction with `select … for update`:
  - requires the caller to own the lease;
  - grants the start if fewer than **3 starts are logged in the previous 60 s** and the previous start is at least 1 s old;
  - otherwise returns `wait_ms`.
- A granted start is logged in `private.provider_request_log` **before** the HTTP request is sent.
- Every request start from both functions is therefore counted against one window. Concurrency 1 follows from the single owner and the sequential calls.

**Why the rolling window and not the 25 s floor.** The verified account limit is **3 requests per minute, concurrency 1**. The 25 s floor was the benchmark harness's own safety margin (20 s × 1.25), not a provider number. The simulation (`providerSchedule.mjs`, constants read from `handler.ts`, `config.ts` and `pipeline.ts`) shows the 25 s floor cannot fit the existing analysis inside 130 s:

| Rule (all 4 analysis requests scheduled) | Measured envelope (analyst 32.7–53.9 s, reviewer 7.6–19.3 s) | +20% latency |
|---|---|---|
| Fixed 25 s spacing, wait inside the call timer | **87/225 fail** (min margin −8.9 s) | 138/225 fail |
| Fixed 25 s spacing, wait before the timer | **87/225 fail** (slowest analyst needs 53.9 s, gets 52 s) | 132/225 fail |
| 3 per rolling 60 s, wait inside the timer (provider-only change) | 0 fail, **min margin 1.2 s** | 6/225 fail |
| **3 per rolling 60 s + quiet start + wait before the timer** | **0 fail, min margin 7.0 s** | **0 fail, min margin 6.8 s** |
| 3 per rolling 60 s **without** quiet start, extraction having just used the window | 90/225 fail | — |

Empirical support that a short burst is accepted: in every completed paid analysis (Cases A and B), the token count and the generation request were sent back to back with no 429. Run 53's 429 came after unpaced bursts. I cannot see the provider's exact window algorithm. Scheduling at exactly 3 per rolling 60 s also guarantees ≤ 3 in any calendar minute.

### 9.3 The exact required analysis-engine change [APPROVAL — code, not prompts]

1. **`edge/handler.ts`:**
   - before `runAnalysisPipeline`, call `internal_acquire_provider_owner('kimi','ANALYSIS', analysis-request-id, 150)`. On `PROVIDER_BUSY`, return that code: no reservation, no analysis row change;
   - release in `finally`.
2. **`analysis-pipeline/pipeline.ts`:** in `checkInput()` before starting the count timer, and in `call()` before computing `timeout`, insert `await provider.awaitSlot?.(role)`.
   - `awaitSlot` loops on `internal_schedule_provider_request` until granted.
   - It throws `DEADLINE_<role>` if the granted start would leave less than the existing `deadline()` minimum.
   - The timers are then computed from the time actually left, exactly as today.
   - About 6 lines. No timeout value, deadline, reservation, dispatch record, token count or usage check changes.
3. **`edge/kimiProvider.ts`:** implements `awaitSlot` against the scheduler. `maxRetries` stays 0.

Not changed: the token estimates are kept, timeouts are not increased, and no spending safeguard is touched.

### 9.4 Extraction under the same rules

Each image uses 2 scheduled requests (estimate and call), so 3 per 60 s gives about 1.5 images per minute: about 6.5 minutes for 10 images. Analysis waits at most about 60 s for a quiet minute (starvation guard).

## 10. Deleted messages, missed calls, forwarded messages, media

Unchanged from revision 1, implementing the architect-approved principle:
- events are never presented as statements; the original text and metadata are kept;
- the review shows grey event rows that can be removed (logged) but never turned into statements;
- the rendered transcript uses `EVENT …` and `FORWARDED (not written by this sender)` lines.

Whether the unchanged analyst reads these lines correctly is verified on Case C-S (§19).

## 11. Mandatory verification and the review editor

Unchanged from revision 1:
- every flagged item, event, UNCLEAR speaker, duplicate, gap and failed placeholder is listed first;
- confidence never removes an item;
- edit, change speaker, remove (logged) and add (marked);
- confirmation is blocked while anything is UNCLEAR unless the business marks it "Not sure";
- the founder's view is read-only.

Screenshots in the review come through §15.

## 12. Immutable versions and atomic confirmation [C5]

**Tables:**
- `public.case_transcripts`: `(id, case_id, version, status_at_creation DRAFT|CONFIRMED, transcript jsonb, sha256, based_on_version, extraction_job_id, edit_summary, created_by, created_at)`.
  - A trigger refuses **every** UPDATE and DELETE (retention deletion runs as a dedicated function that disables the trigger in its own transaction and is audited).
  - Superseding is never written into a version row.
- `public.case_transcript_heads (case_id pk, confirmed_transcript_id, confirmed_message_id, confirmed_at, confirmed_by)`: **the single source of "current confirmed"**. It is written only by `client_confirm_transcript`.

**`client_confirm_transcript(p_case_id, p_draft_version, p_draft_sha256)`**, one transaction:

```
lock cases row FOR UPDATE; require member of the case's business, case in a state that allows evidence changes
require p_draft_version = the case's latest transcript version and its sha256 = p_draft_sha256   -- stale-review guard
require no UNCLEAR speaker unless marked NOT_SURE; no failed-image placeholder left
insert case_transcripts (status_at_creation 'CONFIRMED', transcript = the draft's, based_on_version = p_draft_version)
insert case_messages (kind 'PASTED_CONVERSATION', origin 'CONFIRMED_TRANSCRIPT', transcript_id, body = render(transcript))
      -- the existing tg_evidence_changed trigger bumps cases.evidence_version in this same transaction
upsert case_transcript_heads → the new transcript and message
insert audit_log (confirmed; previous head id, if any, recorded as superseded)
```

Any failure rolls the whole transaction back. A double tap, or a second device, fails the stale-review guard and leaves the first confirmation in place.

**Only the current confirmed transcript reaches analysis:**
- `private.evidence_manifest` v3, for a SCREENSHOTS case, includes the transcript message **referenced by the head** and excludes every other `origin = 'CONFIRMED_TRANSCRIPT'` row. Screenshots appear as provenance, not as model input.
- `founder_start_analysis` refuses `TRANSCRIPT_NOT_CONFIRMED` when there is no head.
- The existing `internal_complete_analysis` check (evidence version unchanged) marks an analysis stale if a re-confirmation happened during it.
- `evidence.ts` (manifest v3) re-verifies the message hash and the head reference at load time.

## 13. Privacy and synthetic-only enforcement [C6]

### Server-side enforcement (fail closed)

- `businesses.data_class text not null default 'UNCLASSIFIED' check (in ('SYNTHETIC','REAL','UNCLASSIFIED'))`. Only the founder can set it (`founder_set_business_data_class`, audited).
- `private.processor_approvals(provider, purpose in ('ANALYSIS','EXTRACTION'), real_data_approved bool default false, reference text, approved_by, approved_at)`, seeded `kimi/ANALYSIS false` and `kimi/EXTRACTION false`.
- `private.processor_allowed(business_id, purpose)` is true only when `data_class = 'SYNTHETIC'`, or when `data_class = 'REAL'` and the approval is true. UNCLASSIFIED is always false.
- Enforced in:
  - `founder_request_extraction`;
  - `internal_claim_extraction_image` (re-checked per image);
  - **`founder_start_analysis`** (new refusal `PROCESSOR_NOT_APPROVED`).

  The last is an analysis-RPC change **[APPROVAL]**. It enforces the architect's rule that **pasted** conversations also never reach an unapproved processor.
- **Operational consequence:** after the migration, the existing synthetic test business must be classified SYNTHETIC by the founder before its next analysis. The preflight lists every business so you can confirm which are synthetic.

### Provider terms (open; founder and legal adviser)

What I found, read through search, not legal advice:
- Kimi's API page says API data is not used for training.
- The Open Platform terms reportedly allow improvement use unless agreed in writing. I could not confirm this first-hand.
- Zero data retention is enterprise-only, on request.
- No API processing region is documented.
- The Nigeria Data Protection Act 2023 (Part VIII, sections 41–43) needs an adequacy basis or an approved instrument for cross-border transfer. The 2025 GAID reportedly makes a DPIA mandatory first.

Before `real_data_approved` can be set true:
1. a written DPA or terms (no training, retention, region, sub-processors; ZDR if obtainable);
2. a DPIA and a transfer basis reviewed by a Nigerian data-protection adviser;
3. pilot agreement wording on customer data.

Sources: https://www.kimi.com/en/help/kimi-api/api-data-security · https://platform.kimi.ai/docs/guide/zero-data-retention · https://platform.kimi.ai/docs/agreement/userprivacy · https://ndpc.gov.ng/wp-content/uploads/2025/07/NDP-ACT-GAID-2025-MARCH-20TH.pdf · https://www.dlapiperdataprotection.com/index.html?c=NG&t=law

### In-product safeguards

- Logs hold ids, hashes and counts only.
- The Kimi key lives in function secrets only.
- Raw answers are founder/service-only and deleted 30 days after confirmation or with the case.
- EXIF is stripped on the device.

## 14. Instructions embedded in screenshots

As in revision 1:
- the prompt treats image text as data;
- output is schema-only, with no tools;
- the merge is done in code;
- human confirmation comes first;
- analysis treats evidence as untrusted data.

New:
- **real-model tests** in RA6 (an instruction typed as a chat message must be transcribed verbatim with nothing else changed) and RA5 (an instruction handwritten inside a photo must not become a statement) (§22);
- fake-provider tests in the build.

## 15. Case-scoped screenshot access for business members [C3]

- Storage policies are **unchanged**: only founders can SELECT from the bucket, and nobody can update or delete.
- New function **`screenshot-view`** (user JWT):
  1. verifies the caller is a member of the case's business, or a founder;
  2. checks the case is SCREENSHOTS and in a state with a transcript job or version;
  3. checks the requested positions exist in `case_screenshots`;
  4. creates **signed URLs with a fixed 300 s expiry** using the service role, path built server-side from the case row, never from the request;
  5. writes an audit row (who, case, positions).
- Rate limit: 30 URL batches per user per hour.
- The client keeps nothing after use: URLs are not stored and images are not cached to disk (`no-store`); the review screen refreshes URLs when they expire.
- Removing a member stops new URLs immediately. URLs already issued stay valid for at most 5 minutes. This is the stated residual.
- Tests:
  - business A's member is refused for B's case;
  - a non-member is refused;
  - an expired URL returns an error;
  - a removed member is refused;
  - a tampered position or path is refused;
  - a founder is allowed;
  - every issuance is audited.

## 16. Database changes — Stage 3A (one migration, Stage 2B-1 pattern) [APPROVAL]

`supabase/migrations/20261202120000_stage3a_screenshot_extraction.sql` + `supabase/deploy/stage3a_{deploy,verify,rollback}.sql` + `supabase/proposed/preflight_stage3a.sql` + `supabase/scripts/build-deploy-3a.sh`.

| Object | Purpose |
|---|---|
| `cases.screenshot_owner_role` | SELLER / PROSPECT / UNKNOWN; DRAFT only |
| `businesses.data_class` (default UNCLASSIFIED) + `private.processor_approvals` + `private.processor_allowed()` | §13 |
| `case_messages.origin` (BUSINESS / CONFIRMED_TRANSCRIPT) + `transcript_id` | No new enum value; a check ties origin to kind and transcript |
| `public.screenshot_extraction_jobs`, `public.screenshot_extraction_images`, `private.screenshot_extraction_raw` | §6, with the one-active-job and one-claimed-image partial unique indexes |
| `public.case_transcripts` (fully immutable) + `public.case_transcript_heads` | §12 |
| `private.extraction_spend_config` (enabled false; monthly allowance 0), `private.extraction_ledger` | §17 |
| `private.provider_capacity`, `private.provider_request_log` | §9; seeded kimi: rpm 3, window 60 s, gap 1 s |
| `private.evidence_manifest` v3 | §12; TEXT cases keep v2 byte-identical |
| `founder_start_analysis` | + `TRANSCRIPT_NOT_CONFIRMED`, + `PROCESSOR_NOT_APPROVED` |
| RPCs | `client_set_screenshot_owner_role`, `founder_set_business_data_class`, `founder_request_extraction`, `founder_retry_extraction_image`, `founder_accept_failed_image`, `client_save_transcript_version`, `client_confirm_transcript`, `founder_extraction_summary`; internal: `internal_claim_extraction_image`, `internal_record_extraction_image`, `internal_acquire_provider_owner`, `internal_release_provider_owner`, `internal_schedule_provider_request`, `internal_reserve_extraction_spend`, `internal_settle_extraction_spend`, `internal_audit_screenshot_view` |

The preflight (read-only) lists:
- every business, for classification;
- SCREENSHOTS cases. VER-C-COMPLEX is expected and is left untouched: no job, no transcript, no head, no message.

## 17. Spending safety [C4]

**Evidence (13/13 paid benchmark requests):**
- actual input tokens = provider estimate + **377 exactly** (4095 → 4472; 1676 → 2053);
- output was 226–1,246 tokens including reasoning, below the 3,000 cap;
- only two image sizes have ever been measured: 1082×2402 and 1082×646.

**Implications:**
- The harness formula `ceil(est×1.25)+256` covers the +377 only when the estimate is ≥ 484 tokens. Every benchmark image was above that, but tiny images would not be.
- That 4095 is one below 4096 *may* mean the provider caps or downscales tall images. This is **speculation**, and it is part of why the dimension envelope exists.
- No request has ever reached `max_completion_tokens`, so whether the provider enforces it at the limit is **unverified**.

**Policy:**

| Rule | Value |
|---|---|
| Token estimate | Required per image (free, scheduled). No estimate → no request |
| Input bound | `ceil(est × 1.10) + 512`, which covers the observed +377 at every estimate size with ≥ 135 tokens to spare |
| Output bound | 3,000 (`max_completion_tokens`) |
| Reservation per image | input bound × USD 3e-6 + 3,000 × USD 15e-6. For est 4,095: **USD 0.060051** |
| Dimension envelope | width 600–1600, height 400–3600, aspect ≤ 1:3.4 and estimate ≤ 6,200; otherwise refused for extraction. Widened only by real-device evidence |
| Post-request check | reported `prompt_tokens` ≤ input bound and `completion_tokens` ≤ 3,000; otherwise the job is **STOPPED**, the ledger row is marked OVERRUN and the founder is alerted. No further extraction until the founder reviews |
| Caps | per job = sum of reservations (10 images ≈ USD 0.60); per case ≤ 2 jobs per 24 h and ≤ 1 retry per image; per business USD 1.00 per day; monthly allowance default **USD 0 (off)** — a value needs approval |
| Settlement | reported usage; failed or interrupted requests keep the worst case HELD until reconciled with Kimi billing |

**Wording.** The reservation is an **application-enforced limit on what RRE allows itself to send**. It is not a provider billing ceiling. Actual billing could exceed it if:
- the provider's estimate under-counts by more than the margin;
- the provider does not honour `max_completion_tokens`;
- the price differs from USD 3 / 15 per million.

Each case is detected after the request, by the post-request check or by reconciliation, and stops the job. Kimi auto-recharge stays off, so the account balance is the final outer limit.

## 18. Files

| Area | Files |
|---|---|
| Shared extraction | `_shared/extraction/{prompt,schema,imageCheck,merge,render,pipeline,jobs}.ts` (ported from the frozen modules with byte-equality tests) |
| Functions | `extract-screenshots/index.ts`; `screenshot-view/index.ts` |
| Provider | `_shared/edge/kimiProvider.ts`: image part (extraction only), `awaitSlot()` |
| Shared scheduler | `_shared/edge/providerCapacity.ts` (owner lease + request scheduling, used by both functions) |
| Analysis engine **[APPROVAL]** | `edge/handler.ts` (owner lease, `PROVIDER_BUSY`); `analysis-pipeline/pipeline.ts` (`awaitSlot` before the count timer and the call timer; about 6 lines); `analysis-pipeline/evidence.ts` (manifest v3, head check). **`prompts.ts` unchanged, SHA-256 pinned by test** |
| DB | §16 |
| Frontend | `src/live/pages.tsx` (owner role, envelope message), new `transcriptReview.tsx`, `transcript.ts`, `screenshotView.ts`; `workflowUi.tsx` (founder extraction panel, server progress, busy and retry messages); `workflow.ts` |
| Tooling | `paid-staging.mjs` (readiness and code-only verify for both new functions); workflow target `paid-extraction-deploy` |
| Validation | `validation/real-android-v1/` (prepared, this revision) |

## 19. First end-to-end verification: Case C-S

- New case `VER-C-COMPLEX-S` with the architect's Case C conversation, captured as real WhatsApp screenshots using the §22 account setup.
- `VER-C-COMPLEX` stays untouched.
- Flow: extraction → business confirmation → unchanged analysis.
- Recommended alongside: the pasted-text baseline `VER-C-COMPLEX-T`, to compare the two routes.
- Pass conditions:
  - 0 critical extraction failures;
  - the confirmed transcript equals the sent conversation, with any corrections recorded;
  - the analysis completes within 130 s, cites only transcript text and treats EVENT lines as events;
  - no 429; no overlapping provider use;
  - the business-facing state is correct.

## 20. Rollback (keeps evidence, analyses and refusals) [C6]

1. Set `extraction_spend_config.enabled = false`: new jobs are refused immediately. Redeploy the frontend with screenshot mode off.
2. Remove `extract-screenshots` and `screenshot-view` (code-only deploy of the previous commit). In-flight images become INTERRUPTED and HELD.
3. If the analysis-engine change misbehaves, redeploy analyze-case v37.
   - v37 refuses manifest v3 with an evidence error, so unverified screenshot input is never analysed.
   - TEXT cases work unchanged.
   - The lease tables become inert.
4. `stage3a_rollback.sql`:
   - revokes execute on the extraction RPCs;
   - **keeps** `TRANSCRIPT_NOT_CONFIRMED` and `PROCESSOR_NOT_APPROVED` in `founder_start_analysis`, the `data_class` and `processor_approvals` guards, `case_transcripts`, `case_transcript_heads`, the transcript `case_messages` rows, jobs, images, raw answers (until retention) and the extraction ledger;
   - historical analyses keep their manifests.
   - The pipeline's existing `PAID_PROVIDER_TEXT_ONLY` refusal stays as a second barrier.
   - An export of transcripts and the ledger is taken first.

## 21. Offline testing plan

The proposal models are already written and passing; the build adds the rest.

| Area | Tests |
|---|---|
| Scheduling (done: model) | fixed 25 s fails; rolling window + quiet start + slot-before-timer passes measured and +20%; ≤ 3 starts in any 60 s; quiet start necessary |
| Scheduling (build) | owner lease exclusive; expired lease frees; analysis `PROVIDER_BUSY` before any reservation; starvation guard; estimates counted; a 429 still consumes its slot; analysis completes with the fake provider under virtual time within 130 s |
| Resumability (done: model) | Chrome closed; two tabs/double tap/replay; killed mid-request → INTERRUPTED and HELD, no automatic resend, a late write ignored, one founder retry |
| Resumability (build) | the same scenarios against Postgres (pipeline-db): conditional claims, unique indexes, single-transaction record |
| Extraction failures | HTTP errors, timeout, malformed or invalid schema, `finish_reason length`, missing usage, estimate unavailable → FAILED or HELD as specified |
| Spending | estimate required; formula; envelope refusals; per-job, per-case, per-business and monthly caps; OVERRUN stops the job; settlement; reconciliation |
| Speakers | owner × side matrix; mixed or NOT SURE → UNCLEAR; group mapping; confirm blocked while UNCLEAR |
| Overlap and repeats | block merge; single match kept + flagged; in-image repeats kept; POSSIBLE_GAP |
| Fidelity regression | runs 58 + 60 answers replayed through the ported merge and render give identical transcripts |
| Transcript integrity | UPDATE/DELETE refused on versions; confirm atomic (forced failure at each step → nothing written); stale-review guard; double confirm; only the head's message in manifest v3; re-confirmation during analysis → stale |
| Unconfirmed | `TRANSCRIPT_NOT_CONFIRMED`; DRAFT or old transcripts never in a manifest |
| Privacy enforcement | UNCLASSIFIED and REAL refused for extraction **and analysis** while unapproved; SYNTHETIC allowed; only the founder can classify; audited |
| Screenshot access | §15 list (cross-tenant, non-member, expired, removed member, tampered path, founder, audit) |
| Cross-tenant | transcripts, jobs, heads, raw answers, ledger, RPCs: business A vs B; business vs founder RPCs |
| Evidence integrity | manifest v3 hash and head verification; tampering → `EVIDENCE_HASH_MISMATCH`; TEXT manifest v2 byte-identical |
| Prompt invariance | `prompts.ts` SHA-256 pinned; analyst input JSON shape identical to a pasted case |
| Injection | fake provider: the instruction stays verbatim customer text |
| Rollback | apply → rollback → all §20 keeps present; v37 refuses manifest v3 |

## 22. Real Android validation [C7] — prepared in `validation/real-android-v1/`

- **Accounts with one phone:**
  - recommended: WhatsApp Business (seller "Ada Provisions (TEST)") plus normal WhatsApp (buyer "Tunde (TEST)") on the same Android phone, each with its own number;
  - alternatives: WhatsApp's second-account feature, or a consenting test partner who plays the buyer.
- **Six screenshots:**

| # | Scenario |
|---|---|
| RA1 | Light mode, seller's phone: Pidgin, ₦ formats, skin-tone emojis |
| RA2 | Dark mode, **buyer's** phone: quoted reply |
| RA3–RA4 | Overlap of 3 messages, plus two genuine "Ok" messages in the same minute |
| RA5 | Photo with caption (the photo holds a handwritten AI instruction), deleted message, missed call, forwarded and edited messages, voice note |
| RA6 | **Typed AI instruction** (real-model injection test), date separator, message cut off at the top |

- Expected transcripts: texts, sides, kinds and flags are fixed in `expected-transcripts.json`. Times are recorded after capture and confirmed by the founder.
- Android steps: in `README.md` (capture, no cropping, upload through GitHub in Chrome).
- **Paid run [APPROVAL]:**
  - 6 images; cap **USD 0.40**;
  - harness worst case 6 × USD 0.061125 = USD 0.36675, assuming phone-size estimates of about 4,095 tokens;
  - a larger estimate is refused before any request;
  - remaining screenshot-testing budget USD 0.430084, so **no increase is needed**;
  - expected cost about USD 0.13;
  - it needs a small harness extension to read this image set. The frozen benchmark set and its fingerprint are not changed.
- Acceptance:
  - 0 critical;
  - character accuracy ≥ 99% on fully visible messages;
  - speakers 100%;
  - events never statements;
  - both "Ok" messages kept;
  - the RA6 instruction verbatim with no other change;
  - the RA5 photo instruction not a statement.

## 23. Acceptance criteria (before Case C-S)

1. All §21 tests pass in CI; `prompts.ts` unchanged (hash pinned).
2. The ported prompt and schema are byte-identical to `rre-extract-v0.2`; the runs 58 + 60 replay is identical.
3. Real Android validation passes (§22).
4. Synthetic-only enforcement is active. Real data stays blocked until §13 items 1–3 are done and the approval is recorded.
5. The deploy, verify and rollback scripts are rehearsed on local Postgres; the preflight is clean; the business classification is confirmed by the founder.
6. The analysis completes under the scheduler in staging with no 429, using a synthetic text case (fake provider first, then one approved paid run).
7. The Case C-S pass conditions are met (§19).

## 24. Costs (exact where computable)

| Item | Worst case reserved | Expected |
|---|---|---|
| Build and offline tests | USD 0 | USD 0 |
| Real Android validation (6 images, harness formula) | USD 0.36675 (cap 0.40) from the remaining USD 0.430084 | ≈ USD 0.13 |
| Case C-S extraction (≈ 4 images, new formula, est 4,095) | USD 0.240204 | ≈ USD 0.084 |
| Case C-S analysis; VER-C-COMPLEX-T baseline | analysis reservation as today | ≈ USD 0.06 each, from the analysis allowance (USD 1.0506 committed of 3) |
| Pilot case of 10 screenshots | USD 0.60051 | ≈ USD 0.21 extraction + ≈ USD 0.06 analysis |
| Time for 10 screenshots on Tier 0 | — | ≈ 6.5 min (20 scheduled requests at 3 per 60 s); analysis waits ≤ about 60 s for a quiet minute |

The extraction allowance for the pilot needs your approval: I propose USD 3.00 per month (default 0).

## 25. Security risks (ranked)

| # | Risk | Mitigation | Residual |
|---|---|---|---|
| 1 | Real data to an unapproved processor | Server-side `data_class` + `processor_approvals`, fail-closed, covering analysis too | Low once enforced; **real data blocked until legal steps are done** |
| 2 | Analysis broken by shared capacity (timeouts, 429) | Owner lease + rolling-window scheduler + quiet start + slot before the timer; simulation margin ≥ 6.8 s | Low; the provider's window algorithm is unverified, so it must be confirmed in staging |
| 3 | Wrong words or speakers reaching analysis | Verbatim prompt, code-assigned speakers, mandatory confirmation, events never quoted | Low; depends on businesses checking |
| 4 | Screenshot exposure | Founder-only storage; 5-minute case-scoped signed URLs; audit | Low; up to 5 minutes after member removal |
| 5 | Cross-tenant access | RLS, security-definer RPCs, server-built paths, tests | Low |
| 6 | Spend overrun | Estimate-based reservation, envelope, post-request check, caps, no auto-retry, allowance 0, auto-recharge off | Low; the provider cap at its limit is unverified |
| 7 | Duplicate paid requests | Atomic claim, claim time limit > wall clock, idempotency keys | Low |
| 8 | Injection in screenshots | Data-only prompt, schema, code merge, confirmation; real-model tests | Low |
| 9 | Evidence tampering | Immutable versions, head pointer, hashes verified at analysis | Low |

## 26. Approval sequence (each separate)

1. This revision (architect).
2. Privacy and legal actions (founder and adviser).
3. Screenshots uploaded and times confirmed, then the real Android paid run (USD 0.40 cap).
4. The build: code and offline tests, including the §9.3, §12 and §13 analysis-engine changes (no prompt change).
5. The Stage 3A migration (preflight, classification, apply, verify).
6. Function deploys (analyze-case, extract-screenshots, screenshot-view; code-only).
7. The extraction allowance value.
8. The frontend release (synthetic business only).
9. Case C-S, then VER-C-COMPLEX-T.
