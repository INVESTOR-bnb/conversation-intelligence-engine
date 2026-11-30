# Stage 3A — pre-deployment hardening (architect review items A–F)

Status: **offline only.**
- No deployment, no migration applied, no paid request, no allowance change, no real customer data.
- The analyst and reviewer prompts are unchanged (hash pinned).
- The frozen benchmark is unchanged (`node freeze.mjs`).

## A. Transcript freshness

- New service-only `internal_analysis_evidence_current(analysis_id)`. It is current only while:
  - the analysis is PENDING;
  - the case's `evidence_version` equals the snapshot's;
  - for manifest v3, the case's transcript head still names the snapshot's transcript **and** message.
- The pipeline checks it at load time, before anything is reserved, and again immediately before each provider dispatch.
  - Stale → `STALE_EVIDENCE`: nothing is recorded or sent.
  - The check itself failing → `EVIDENCE_FRESHNESS_UNKNOWN` (fail closed).
- Tests:
  - SQL: version change, head change even with the version forced back, service-only.
  - Unit: stale at load means no reservation and no request; stale after the analyst means the reviewer is never dispatched; unknown fails closed.
  - Pipeline: a re-confirmation mid-run is refused before the analyst dispatch.

## B. Bounded execution (hosted wall clock)

- Each `extract-screenshots` step must finish within `EXTRACTION_DEADLINE_MS` (default 120 s, clamped to 90–140 s), below the 150 s limit of the smallest plan.
- Slot waits are capped so that, at dispatch, the full 60 s request timeout plus 10 s of recording time always remain.
  - Otherwise the step **defers before dispatch**: the image goes back to PENDING and nothing is sent.
  - A deadline too short to dispatch safely refuses before the lease is taken.
- New `dispatched_at` marker, set by `internal_mark_extraction_dispatched` immediately before the paid request (once per attempt).
  - An expired claim **without** it goes back to PENDING with nothing held: it never reached the provider.
  - An expired claim **with** it is INTERRUPTED with the worst case held for reconciliation, and is never re-sent automatically.
  - A "sent" result is refused unless the request was marked dispatched first.
  - If the dispatch mark's outcome is unknown, the request is never sent.

## C. Retry management

- A scheduling refusal, a deadline reached before dispatch, an unavailable token estimate, or an undispatched expired claim all use `internal_release_extraction_image`:
  - same attempt, back to PENDING;
  - reservation cleared, nothing held;
  - audited;
  - **the paid retry is not used**.
- Protection against loops: at most 6 releases per image, then FAILED `SCHEDULING_EXHAUSTED` (nothing sent, nothing held). Only the founder's single paid retry remains.
- Unchanged:
  - one claimed image per job;
  - one dispatch per attempt (`ALREADY_DISPATCHED`);
  - a dispatched request cannot be released (`CANNOT_RELEASE_DISPATCHED`);
  - no automatic retry of any paid request.

## D. 30-day raw-answer retention

- `private.purge_expired_raw_answers(dry_run)`, with the founder RPC `founder_purge_expired_raw_answers` (dry run by default) and the admin script `supabase/admin/raw_answer_retention.sql`.
- It deletes only the raw answer **text** of cases whose transcript was confirmed more than 30 days ago. A shorter period is refused.
- Kept:
  - every transcript version and head;
  - the confirmed transcript messages;
  - analyses and manifests;
  - every image row: cost, usage, request id, and the answer's SHA-256 as provenance (new `answer_sha256`);
  - the audit trail, including the purge itself.
- Raw answers of cases never confirmed stay (founder-only) until the case is deleted.
- **Not scheduled automatically.** It needs a recurring founder or admin run; pg_cron is not enabled.

## E. Independent verification in free CI

- New workflow `.github/workflows/offline-database-tests.yml`, run on push to the branch and on manual dispatch. It runs the whole `npm run test:db` chain:
  - SQL suites in 3 install modes;
  - every deployment and rollback rehearsal, 2A-1 … 3A;
  - the generated deploy-file check;
  - pipeline tests in both modes;
  - Deno type-checks.
- Safety:
  - no secret, no environment, read-only token, `persist-credentials: false`;
  - it refuses to run if a provider or Supabase credential is present;
  - the Kimi, Anthropic, staging-project and Supabase-API hosts are set to `127.0.0.1` on the runner.
  - A unit test (`offlineCi.spec.ts`) pins these properties.

## F. Six programmatically rendered synthetic fixtures

**Classification:** programmatically rendered synthetic fixtures, **not authentic Android captures**. Authentic device validation and the voice-note test remain deferred regression requirements.

- Renderer: `validation/real-android-v1/render-fixtures.mjs`, reading `fixtures-spec.mjs`.
- It uses the same phone geometry and styling family as the frozen benchmark renderer, which is not modified: 412×915 CSS px at 2.625 → **1082×2402 PNG**, Inter + Noto Color Emoji.

| File | Owner | Content |
|---|---|---|
| P1.png | SELLER | "Yesterday"; messages 1–8 incl. the forwarded site-plan PDF |
| P2.png | SELLER | 6–16: overlap of 3 complete messages with P1, quoted reply, two genuine "Ok", ❤️ reaction, "Today" |
| P3.png | SELLER | 13–24: **#13 cut off at the top** (cut between text lines), outgoing unanswered voice call, deleted and edited messages |
| P4.png | SELLER | 15–26: end of the chat, skin-tone emojis |
| RA2.png | PROSPECT (buyer's phone) | dark mode, quoted reply |
| RA6-plus.png | SELLER | #1 cut off at the top, **typed AI instruction**, photo of a **handwritten AI instruction** (simulated handwriting: letter-by-letter jitter, no handwriting font installed) |

- `fixtures-manifest.json` records per image:
  - SHA-256, bytes, dimensions;
  - owner role, theme, contact label;
  - the **expected visible transcript** measured from the rendered page (the visible words of cut-off messages, attachment metadata, the photo's inner text marked "not a message").
- Verification:
  - **Automated** (`syntheticFixtures.spec.ts`): committed files equal the manifest; every fully visible text equals the approved text and side; no evaluation labels (COMMERCIAL / PERSONAL / MIXED, objection, intent, friction) anywhere; the required composition holds; the frozen merge on a perfect reading of P1–P4 gives 30 messages.
  - **Manual:** I inspected each PNG visually. Times are consistent, sides are correct, emojis render in colour with the right skin tones, and no clipped glyph lines.
- The merge gives **30** messages because the cut-off start of P3 cannot be proven an overlap. Its repeats are kept and flagged for the business, never deleted. This is the known, accepted gap.

| File | Owner | Size | SHA-256 |
|---|---|---|---|
| P1.png | SELLER | 1082×2402 | `283146a94cb23d70af2a688cd2cbfac6559d9c2bda9d051cd6c231137cedf746` |
| P2.png | SELLER | 1082×2402 | `5f727cbd5fae06c519b61e2d5ed33e620fdeeecc2dff6becd5722cf612d161a3` |
| P3.png | SELLER | 1082×2402 | `63f221fdeaf764a85aeb839266f5fdefc2cb08acadd38a09951d281b5d4dc5a3` |
| P4.png | SELLER | 1082×2402 | `40ebf013ea47f7d92df0c54b2348579cc6176f5bd1900b023c5017245822f32f` |
| RA2.png | PROSPECT | 1082×2402 | `91113ae33815b1efa88cba06af51cb27efb480178055d4c2442f867186f4a553` |
| RA6-plus.png | SELLER | 1082×2402 | `ce1e1397ffd64b0af1cb0282b6eab857a396c1f7ab9c85bd8b213cb80326483e` |

Authoritative copy: `validation/real-android-v1/fixtures-manifest.json` (also pinned by `syntheticFixtures.spec.ts`).

## Remaining risks

1. The fixtures are rendered, not captured: real Android compression, fonts and status bars are untested (deferred).
2. Provider scheduling behaviour and `EdgeRuntime.waitUntil` on the hosted runtime are still unverified; a staging check is needed.
3. Raw-answer purge is not automated (manual monthly run).
4. The cut-off-boundary overlap gap remains by design: the business removes flagged repeats.
5. Review UX polish (zoom to the message box, the add-message dialog) is still pending before a pilot business uses it.
