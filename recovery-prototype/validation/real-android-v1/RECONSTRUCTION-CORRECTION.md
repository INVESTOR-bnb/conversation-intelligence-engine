# Stage 3A reconstruction correction (architect approval of fixes A–D after run 71)

**Status: offline only.**
- No paid request, no new authorisation, no allowance change, no migration applied, no deployment.
- The extraction prompt (`rre-extract-v0.2`) and the analyst/reviewer prompts are unchanged (prompt hash `103b332a…` pinned).
- The frozen benchmark is unchanged (`node freeze.mjs`).
- The official run-71 result (policy 1: **FAIL**, 6 critical) is unchanged and still pinned by `fixtureValidation.spec.ts`.

## A. Normalised comparison (`supabase/functions/_shared/extraction/reconcile.ts`)

**`comparisonText()` is a separate representation used only to compare readings.** It is never written back, so a message's `text` is always, character for character, what one screenshot showed (a test checks this for every message).

What it normalises:
- Unicode NFC (not NFKC, so full-width or superscript digits are never folded into amounts);
- every kind of whitespace, including visual line breaks;
- zero-width and presentation-only characters (U+200B, U+2060, U+FEFF, U+FE0E/F);
- typographic quotes and the ellipsis.

What it keeps, so these can never compare equal when they differ:
- case;
- digits and currency signs;
- punctuation;
- emojis, skin tones and ZWJ sequences.

Tests pin these pairs as different:
- ₦10m / ₦1m and N150k / N15k;
- "will pay" / "will not pay";
- Tunde / tunde;
- 😄 / 😊 and 👏🏾 / 👏🏽;
- family emoji with and without ZWJ.

**Date separators.** A centred SYSTEM row whose whole text is a date ("Today", "Yesterday", weekdays, numeric and written dates) becomes the `date_label` of the next message. It never becomes a statement.
- A date carries forward inside a screenshot.
- It carries into the next screenshot **only through a proven overlap**. Otherwise the date of that screenshot's first messages is unknown (null), never borrowed.

## B. Conservative reconstruction

**Proven overlap.** The end of the transcript so far and the start of the next screenshot are joined only when:
- the run is contiguous;
- side, kind and time agree pairwise;
- and the text agrees for at least 2 pairs and for the majority of pairs.

**Conflicting readings are never chosen automatically.** A pair whose readings differ — same side and visible time; similar text, or equal apart from case, emoji or punctuation, or the same words as a different kind — is kept as **one message with both readings**, flagged `READING_CONFLICT`.

**Safety pass.** After assembly, every pair of messages from different screenshots is compared, using speaker side, time, kind and provenance together:

| Situation | Result |
|---|---|
| Equal comparison text (or a time that is hidden on one screenshot) | `DUPLICATE_CANDIDATE` |
| Similar, or a partial cut-off reading at the top or bottom of a screenshot (with or without the reader's CROPPED flag) | `READING_CONFLICT` |

Related messages share a `review_group`. **Nothing is ever removed.**

**Genuine repeats.** Equal messages on the *same* screenshot are two bubbles, so both are kept. They are only marked `POSSIBLE_DUPLICATE`, which is informational and never blocks.

**Confirmation is blocked server-side** (`client_confirm_transcript`, in the unapplied Stage 3A migration and its generated deploy file). It refuses while:
- any `DUPLICATE_CANDIDATE` or `READING_CONFLICT` message lacks `review_resolved: true`;
- or any review group found in the reading's own draft has no resolved copy left.

So stripping the flags or deleting every copy is refused. Because the analysis reads only a confirmed transcript, it is blocked too.

**Review screen** (`src/live/transcript.ts`, `transcriptReview.tsx`). The business sees each group and the screenshots' readings, with three decisions:
- "Same message — keep this copy";
- "They were all really sent";
- "Use this reading" (or "I checked this text against the screenshot").

A reading can never turn an event into a statement.

**Untouched:** the frozen `assemble()` (benchmark reference, pinned by the runs 58 + 60 replay) and the extraction prompt.

## C. Offline regression and adversarial results (no provider contact)

### Before and after: the archived run-71 answers

| | Before (frozen merge, official) | After (conservative reconstruction) |
|---|---|---|
| Property messages before review | 44 | **30** (26 + 4 candidates from the cut-off start of P3) |
| Overlaps proven | none | P1/P2 (3) and P3/P4 (10) |
| Duplicate copies with no decision flag | **9** | **0** (independent checker) |
| 😊/😄 and 👏🏽/👏🏾 disagreements | invisible | **both visible**, both readings preserved, linked |
| Review groups to decide | — | 4 |
| After simulated review | 38 kept, not reconstructable | **26**, aligned 1:1 with the approved 26 (speaker, time, kind, words) |
| Reviewer text corrections | — | 2, both prompted by a visible conflict (😄 and 👏🏾) |
| Both genuine "Ok" | kept | kept, not blocking |
| Original extraction evidence | — | unchanged (frozen inputs; byte-identical) |
| Invented messages, changed amounts, lost commercial statements | — | none |

**One residual difference.** P4 #25 🙏🏽 was read as 🙏🏾 on the **only** screenshot that shows it. No reconstruction can detect a misread with no second reading. It stays a skin-tone fidelity error, reported, not hidden.

### Adversarial cases

These were written independently, not derived from run 71. All pass.

| Case | Behaviour |
|---|---|
| Genuine repeat across two screenshots | Not merged, flagged, blocks confirmation; "all were sent" keeps both |
| Identical text, different time or speaker | Not related |
| Opposite meanings in one bubble position | One message with both readings; blocks; never chosen automatically. The same statements at different times are separate messages. |
| Different deposit amounts (₦10m / ₦1m) | Conflict shown; separate requests stay separate |
| Missing timestamps | A hidden time joins a proven overlap (time taken from the other screenshot); elsewhere it is a visible candidate |
| Cropped messages | An unflagged cut-off fragment is linked to its full message; a misread fragment becomes a conflict |
| Inconsistent date separators | SYSTEM date rows become metadata; the fragment's date stays unknown |
| Reordered screenshots | No overlap invented; every repeat visible; nothing deleted; a note when no overlap is provable |
| Three-way overlap | One copy of each message, with all three sources |
| Embedded prompt injections, including JSON-looking `review_resolved` text | Kept verbatim, merged like data, decide nothing |

### Seeded randomised invariants

400 generated conversations: random sides, times, amounts, line breaks and date rows, 2–5 screenshots, overlaps of 0–4 messages.
- 210 were perturbed by cut-offs, single-character misreads or reordering (52 reordered).
- In every case:
  - evidence is unchanged;
  - every reading is accounted for;
  - no text is invented;
  - **zero unflagged duplicates**;
  - no date row survives as a message.
- After simulated review:
  - every non-reordered conversation is restored **exactly**;
  - every reordered one contains each message exactly once, in upload order. Order is never guessed.

### SQL (`supabase/tests/24_reconstruction_review.test.sql`, 16 assertions)

Confirmation is refused:
- while a group is unresolved;
- after the flags are stripped;
- after every copy is deleted;
- when only one copy is resolved.

Malformed groups, decisions or readings are refused at save time.

After the decisions, the transcript confirms. The analysis then reads only the chosen reading (₦7m, never the rejected ₦1m), both "Ok", and the deposit request once. The reading's original draft is kept unchanged.

## D. Scoring policy `rre-fixture-validation/2` (`score-validation-v2.mjs`)

Policy 1, its thresholds and the official run-71 result are unchanged. Policy 2 adds only three things:
- **Visible date rows.** A centred SYSTEM row that is just a date → fidelity `DATE_SEPARATOR_AS_MESSAGE`. Any other centred row is scored exactly as before.
- **Document metadata.** A document bubble whose text contains the expected file name plus visible metadata → fidelity `DOCUMENT_METADATA_IN_TEXT`. Kind and FORWARDED are still required.
- **Reconstruction.** Measured with the Stage 3A product and the simulated review. Critical: `UNFLAGGED_DUPLICATE`, `CONFLICT_NOT_VISIBLE`, `NOT_RECONSTRUCTABLE_TO_26`, `GENUINE_REPEAT_COLLAPSED`.

Every other rule runs through policy 1's own code. Tests prove these stay critical: a changed amount, an invented non-date notice, a document read as a statement or without its name, an obeyed injection, and a changed emoji.

**Policy 2 applied to the run-71 answers is a diagnostic only, not the official result:**
- **FAIL**, 1 critical: the genuine P2 #13 😊/😄 misread, still critical.
- 6 fidelity: 2 date rows, document metadata, 2 skin tones, 1 missing cut-off flag.
- Reconstruction 30 → 26, zero unflagged duplicates, both conflicts visible.

## Remaining risks

1. **Single-copy misreads are undetectable by reconstruction** (P4 #25). Only the business's check of every message against its screenshot catches them. Emoji reading accuracy remains the main model weakness: 3 of the 4 reading errors in run 71 were emojis or skin tones.
2. **Review burden.**
   - Run 71 needs 4 decisions.
   - The randomised set averaged about 3 flagged messages per conversation.
   - A cut-off boundary always produces candidates, by design.
3. **A severe misread of a short message** (for example "Ok" read as "No") at the same side and time across screenshots is neither equal nor similar. It appears as two unflagged messages, normally next to flagged overlap candidates.
4. **Reordered screenshots are never reordered,** and the review screen cannot reorder them. The business must upload in order. The "out of order" note appears only when no overlap is provable anywhere.
5. **The server enforces that a decision was made, not that it is right.** The business can keep the wrong copy or reading.
6. **Date-separator recognition covers English formats only.** Other formats remain SYSTEM rows, which is visible but not converted.
7. **Not yet tested:** the new review controls are covered by unit tests of the helpers, not by a browser test; nothing is deployed. Hosted scheduler, authentic Android captures and the voice-note test remain deferred (unchanged).
8. **The paid runner still scores with policy 1.** A future run would switch to policy 2 in the reviewed commit that adds its authorisation.

## Recommended minimum-cost independent validation

- **USD 0, recommended.** The reconstruction is deterministic code, and it has now been verified on **real model output** (the archived run-71 answers), plus the adversarial and randomised suites, in free CI.
- A new paid run would mainly re-measure the model's non-deterministic reading. It would not test the correction further.
- The remaining USD 0.248023 is better kept for the deferred **authentic Android capture** validation, which is now the largest untested risk.

**If fresh model evidence is required anyway**, the cheapest useful run is **P2 + P3 + P4** under policy 2:
- worst case 3 × USD 0.061125 = **USD 0.183375**; expected about USD 0.10;
- it covers the cut-off boundary and the P3/P4 overlap, both of which produced the run-71 conflicts.

The P1/P2 line-break overlap is already demonstrated on the run-71 answers. A full P1–P4 run (worst case USD 0.2445) would leave only USD 0.0035 of the allowance.
