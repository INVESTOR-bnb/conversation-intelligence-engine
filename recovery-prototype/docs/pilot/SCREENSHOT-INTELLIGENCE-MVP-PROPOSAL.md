# Screenshot intelligence — minimum viable implementation (offline proposal)

> Superseded by `SCREENSHOT-INTELLIGENCE-IMPLEMENTATION-SPEC.md` (kept unchanged below for history).

Status: **proposal only.**
- Nothing here is built, deployed or applied to the database.
- No paid request is made.
- The psychological analysis engine (prompts, pipeline, analysis function) is unchanged.

It builds on `SCREENSHOT-INTELLIGENCE-PHASE1.md` and on the complete Kimi benchmark (run 60: 12/12 PASS, 0 critical, 99.83% character accuracy, 57/57 speakers).

## 0. The constraint that shapes everything

The Kimi account is on **Tier 0**:
- 3 requests per minute;
- 1 request at a time;
- the limit is **shared with the psychological analysis**.

At the benchmark's pacing (25 s between request starts), a 10-screenshot case needs about **4–5 minutes** of extraction. That is without the free estimate request; with it, the time doubles. While extraction runs, analysis cannot safely use Kimi.

Phase 1's target ("≤ 60 s for 10 images") is **not achievable on Tier 0**. The MVP therefore:
- treats extraction as a **background job** that advances one image at a time;
- makes it **mutually exclusive** with analysis;
- lets the founder decide on a tier upgrade separately (section 9).

## 1. MVP scope (smallest thing that is safe to put in front of a pilot business)

| In | Out (later) |
|---|---|
| Business uploads screenshots (existing flow) and answers "Whose phone took these?" | Automatic extraction on upload |
| **Founder** starts extraction for a case (like paid analysis today) | Business-started extraction |
| One image per function call, paced, resumable, checkpointed | Parallel requests (impossible on Tier 0) |
| Deterministic merge (existing `merge.mjs` logic ported to TypeScript) | OCR cross-check |
| **Business verifies the transcript on Android**; confirm required | Founder editing the business's transcript |
| Confirmed transcript becomes the text the existing analysis reads | Any change to analysis prompts |
| Separate extraction spending ledger and caps | Shared budget with analysis |

## 2. Flow

```
Business: upload screenshots (existing) + owner role (SELLER | PROSPECT | NOT SURE)
Founder: "Read screenshots" on the case  →  founder_request_extraction(case)
   checks: founder; case is Screenshots + submitted; owner role set; no analysis in flight for ANY case;
           no other extraction in flight; spending caps; ≤ 2 extraction runs per case per 24 h
   reserves the worst case for every image up front (section 6)  →  job QUEUED
Edge function extract-screenshots (founder-triggered, re-callable):
   takes the global Kimi slot (≥ 25 s since the last start, one at a time), processes ONE image:
   service-role download, path ↔ case ↔ business check, SHA-256 recomputed = case_screenshots.sha256,
   magic-byte + dimension check, one Kimi request (prompt rre-extract-v0.2, schema-validated),
   checkpoint row written immediately, spend settled from reported usage
   → returns "next image in N s"; the founder screen keeps calling until every image is done
Merge (code) → case_transcripts v1 DRAFT (canonical JSON + SHA-256)
Business (Android): review → edit → CONFIRM  → v2… CONFIRMED
Founder: runs the existing paid analysis on the confirmed text (unchanged engine)
```

Why one image per call: the function never needs a long timeout, a crash loses at most one image, and the job resumes from the checkpoints. This is the property proven in runs 58 and 60.

## 3. Deleted messages, missed calls and media placeholders (approved principle)

The principle: these are **never** presented as something the buyer or seller said, and their original transcription and metadata are preserved.

- **Storage:** every message keeps `kind` (TEXT, MEDIA_PLACEHOLDER, DELETED, CALL, SYSTEM), the verbatim `text` as read, `time_raw`, `date_label`, `flags`, `sources` (image + box) and the model's confidence. Nothing is rewritten.
- **Android review:** non-TEXT items are grey event rows, not speech bubbles. They show the original text plus a label: "Deleted message", "Missed call", "Photo", "Voice note 0:42". The business can **remove** one (logged) but cannot convert it into a statement.
- **Rendered text for analysis:** events are written as bracketed events, never as quotes. Example:
  `[4] PROSPECT · Yesterday 18:30 · EVENT deleted message (screenshot shows: "This message was deleted")`.
  Statements keep the quoted form.

The analysis prompt is not changed in the MVP. Whether the current analyst reads the event lines correctly must be checked on a synthetic case before go-live. If it does not, a one-line prompt addition goes to the architect for separate approval.

## 4. Android transcript verification (business)

The Phase 1 section 5 design, tightened:
1. "3 items need your check" first. These are messages flagged cropped, uncertain or unclear-speaker, possible duplicates, and every event row. **Confidence never removes an item from this list.**
2. Each message card shows: speaker chip (You / Customer / Unclear), time, text, and **View in screenshot** (zoom to the box).
3. Actions: Edit text (the original is kept and shown greyed), Change speaker, Remove (duplicates and events only), Add missing message (marked "added by you").
4. Confirm: "I confirm this matches my screenshots." Confirm is blocked while any speaker is Unclear, unless the business marks it "Not sure" (kept as UNCLEAR).
5. Every edit creates a new immutable version with its SHA-256. The founder sees all versions, the edit diff and the images read-only.
6. Built to the existing UI standards: 48 dp targets, font scaling, light/dark, autosave, works on 3G.

## 5. Privacy safeguards

| Risk | Safeguard |
|---|---|
| Real customers' personal data sent to a new processor (Moonshot / Kimi) | **Before any real screenshot:** written data-processing, retention and no-training terms from the provider, or a documented founder decision; pilot agreement consent wording (NDPA); synthetic-only until then |
| Data stays longer than needed | Raw model output founder-only; follows case retention; deleted with the case; images keep the existing `file_deleted_at` retention |
| Metadata in images | Already re-encoded on device (EXIF stripped); server re-checks the type from magic bytes |
| Content in logs | Function logs carry ids, hashes, token counts and cost only, never text or images (same rule the harness follows) |
| Prompt injection inside a screenshot | Image text treated as data; schema-only output; no tools; business confirmation; analysis sees it as quoted data |
| Key exposure | Kimi key only in Supabase function secrets; never in the browser, commits or responses |

## 6. Tenant isolation

- **New tables:**
  - `screenshot_extractions` (job and per-image checkpoints; raw output in a founder-only table);
  - `case_transcripts` (immutable versions);
  - `private.extraction_ledger`.
- **RLS:** `case_transcripts` follows the same pattern as `case_messages`, readable only by members of the case's business and by founders. Raw output and the ledger are founder/service only.
- **Writes only through security-definer RPCs** that check membership exactly like the existing client RPCs:
  - `founder_request_extraction`;
  - `client_set_screenshot_owner_role` (DRAFT only);
  - `client_save_transcript_version`;
  - `client_confirm_transcript`;
  - internal `internal_record_extraction_image` (service role).
- **The function** checks storage path ↔ case ↔ business before downloading, and recomputes every hash.
- **Tests:**
  - a member of business A cannot read, edit or confirm business B's transcript, start an extraction, or see raw output;
  - a business member cannot call founder RPCs;
  - all of this runs in the existing pipeline-db test style (local Postgres, synthetic accounts).

## 7. Spending controls (separate from the analysis allowance)

| Control | Proposed value | Basis |
|---|---|---|
| Worst case reserved per image | USD 0.0612 (fixed, from the 1082×2402 estimate 4,095 tokens and max output 3,000) | Same formula as the benchmark. A fixed bound removes the estimate request and halves the time |
| Per-extraction cap | 10 images → USD 0.70 reserved, about USD 0.21 expected | Measured mean USD 0.0211 per image |
| Per-case limit | 2 extraction runs per 24 h | Phase 1 |
| Per-business daily cap | USD 1.00 | Pilot |
| Monthly extraction allowance | USD 5.00 (founder-set; a kill switch sets it to 0) | Pilot |
| Settlement | Reported usage; worst case kept for failed or interrupted requests until reconciled | Same rule as the analysis ledger and the harness |
| Provider-side | Kimi auto-recharge stays off; balance checked by the founder | Existing practice |

## 8. Files (Phase 3 build, each part separately approved)

| Area | Files |
|---|---|
| DB | `supabase/migrations/2026120X_stage3a_screenshot_extraction.sql`, `supabase/deploy/stage3a_{deploy,verify,rollback}.sql`, preflight, build script (Stage 2B-1 pattern) |
| Function | `supabase/functions/extract-screenshots/index.ts`; `_shared/extraction/{prompt,schema,merge,render,pipeline,rateSlot}.ts` (ported from the frozen benchmark modules, with the benchmark's unit tests reused as fixtures) |
| Provider | image content parts in `_shared/edge/kimiProvider.ts`, **extraction path only**; analysis stays text-only |
| Mutual exclusion | `founder_request_extraction` refuses while any analysis is in flight. **Open point:** the reverse guard (analysis refuses while an extraction is in flight) needs one check in the analysis start RPC. That touches the analysis engine's SQL and needs your explicit approval. The alternative is a procedural rule for the founder only |
| Frontend | `src/live/pages.tsx` (owner role), new `transcriptReview.tsx`, founder "Read screenshots" panel, `workflow.ts` |
| Tooling | `paid-staging.mjs` readiness for the second function; workflow target for a code-only deploy |
| Tests | unit (merge, render, events, caps), pipeline-db (RLS, versions, ledger), live (Android review flow with a fake extractor) |

## 9. Decisions needed from you (each separate)

1. **Real-screenshot validation** before any pilot business uses this: 5–10 consented, anonymised screenshots. Estimated cost about USD 0.25, inside the remaining USD 0.430084.
2. **Processor terms** for sending real customer data to Kimi (section 5).
3. **Reverse mutual-exclusion guard** in the analysis start RPC, or the procedural rule (section 8).
4. **Kimi tier:** stay on Tier 0 (4–5 min per 10-screenshot case, founder-paced) or upgrade (faster, and analysis is not blocked). Your decision and spend.
5. **Phase 3 build approval** (code only, offline tests). Then the DB migration, function deploy and frontend deploy, each approved separately.

## 10. Rollback

Screenshot mode stays off by default. The Phase 1 section 10 safeguard is committed but not deployed.

To roll back:
- turn the mode off (frontend redeploy);
- remove the function (code-only deploy of the previous commit);
- run the Stage 3A rollback, which drops only the new objects after exporting transcripts.

Cases, screenshots and earlier analyses are untouched.
