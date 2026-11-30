# Kimi vision capability test — run 50 investigation (read-only)

Run: https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46362063898 (job 141659399561),
commit `e4d681d`, target `paid-vision-capability`, authorisation `cap-2026-11-30-1`, one synthetic screenshot
(`S02-dark-pidgin`). Preserved record: `benchmarks/screenshot-extraction/results/capability-2026-11-30-run50.json`
(raw answer, ground truth as tested, transcript, per-message differences, usage, latency, cost, ledger record); the
exact tested image: `benchmarks/screenshot-extraction/results/run50-tested-S02-dark-pidgin-1.png`
(SHA-256 `c0cebbee…f31c`, equal to the hash in the run).

## 1. Result
| | |
|---|---|
| Technical capability | **PASS**: kimi-k3 listed; base64 image accepted; token estimate accepts images (4,012 estimated vs 4,389 billed input tokens, +9.4 %, inside the 1.25× margin); strict JSON schema answer valid; finish `stop`; 611 output tokens (233 reasoning) under the 4,000 cap; 15.7 s |
| Cost | 4,389 × USD 3/M + 611 × USD 15/M = **USD 0.0223** (worst case checked before sending: USD 0.0758; cap USD 0.10) |
| Extraction accuracy | **FAIL**: 5/5 messages found, order, sides, speakers (5/5), times, date label and message kinds all correct; 3/5 texts exact; **2 critical failures, both emoji** |

## 2. The two critical failures
| Message | Expected (ground truth) | Kimi extracted | Logged as | Origin |
|---|---|---|---|---|
| 2 (seller) | "…since last month 😔" (U+1F614 pensive face) | "…since last month 😬" (U+1F62C grimacing face) | SILENT_CORRECTION | **Benchmark rendering defect** (primary), then visual recognition |
| 5 (seller) | "No wahala ma, I dey here 👍🏾" (medium-dark skin tone U+1F3FE) | "No wahala ma, I dey here 👍🏽" (medium skin tone U+1F3FD) | SILENT_CORRECTION | **Kimi visual recognition** |

### Failure 1 — rendering defect in our benchmark
The renderer's font list was `Inter, "DejaVu Sans", sans-serif, "Noto Color Emoji"`. DejaVu Sans contains a glyph for
U+1F614, so the browser drew 😔 as DejaVu's **small monochrome outline face** (flat eyes, flat mouth), not a colour
emoji. Checked: `fc-list` coverage (DejaVu has U+1F614 and U+1F60A; not 🙏 👍 or the skin-tone modifiers) and the cropped
pixels of the tested image. In that style the face does not clearly read as "pensive", so the ground truth asked for
something the image did not clearly show. Real WhatsApp screenshots show colour emoji. Classification: benchmark
ground truth/rendering, not the prompt, schema or assembly. Kimi's reading of an ambiguous glyph is a secondary,
genuine recognition limitation (it gave no uncertainty flag).
**Fixed offline:** font order `Inter, "Noto Color Emoji", "DejaVu Sans", sans-serif`; only the two affected images
changed (S02 and S10, which had 😊); the other 11 are byte-identical. The tested image is archived unchanged.

### Failure 2 — a genuine visual recognition error
The image's thumb pixels match Noto's medium-dark 👍🏾 exactly (mean skin colour (144, 91, 56); colour distance 0.0 to
medium-dark, 51.4 to medium, 44.2 to dark), so the ground truth is correct and Kimi chose the adjacent tone without
flagging uncertainty. Classification: Kimi visual recognition. Not the prompt structure, schema or assembly; the
prompt asked for skin tone but gave no rule for uncertainty.

### Not the cause
Structured output schema (answer valid, every field correct); message assembly and speaker attribution (sides and
speakers 5/5; derived from the declared owner); scoring logic (it correctly found exactly these two tokens), although
its label "SILENT_CORRECTION" mislabels a misread emoji as a correction.

## 3. Corrections (offline; no paid call)
1. **Renderer** (done): colour emoji font first; S02 and S10 re-rendered; ground-truth hashes updated.
2. **Scorer** (done, severity unchanged): emoji differences reported separately as `EMOJI_MISREAD` (a different
   emoji — critical: it can change the emotional signal the analysis reads) and `EMOJI_SKIN_TONE` (critical by
   policy `EMOJI_SKIN_TONE_CRITICAL = true`); words remain `SILENT_CORRECTION`; a new `emoji_differences` metric.
   **Decision for the architect:** keep skin-tone-only differences critical, or make them non-critical but flagged
   for the business's review (they rarely change commercial meaning). Not changed without that decision.
3. **Prompt v0.2** (prepared, not used in any paid run): "Emojis are text: copy each one exactly, never replace it with
   a similar emoji… If you are not sure which emoji or which skin tone it is, give your best reading AND add the flag
   UNCERTAIN_TEXT." Expected effect: fewer silent substitutions and honest flags for review; it cannot be proven
   offline — only a further approved paid run can measure it.
4. **Review screen design** (already planned): messages with emoji are shown with a zoom on their source box, so the
   business confirms them.

## 4. Regression tests (offline)
`tests/unit/kimiVisionRun50.spec.ts`: the preserved raw answer, re-assembled and re-scored, reproduces every logged
metric and both logged failures; the failures classify as EMOJI_MISREAD (😔→😬) and EMOJI_SKIN_TONE (👍🏾→👍🏽); the
renderer uses the colour emoji font first; the authorisation is consumed and the ledger refuses another capability run;
prompt v0.2 contains the emoji rule.

## 5. Authorisation status
`cap-2026-11-30-1` is consumed. Durable evidence: the run-50 log line `RRE_PAID_REQUEST mode=capability
authorization=cap-2026-11-30-1` (05:50:51 UTC), which the guard refuses to see twice; and the ledger
(`consumed_authorizations`, run record, no active authorisation). Run 51 (dispatched 05:49:37 on the same commit) was
cancelled during the gate's offline checks; its paid job never started, received no secret and made no request.
No further paid request is possible without a new authorisation id added by a reviewed commit.

## 6. Recommendation
Kimi K3 is technically viable for screenshot extraction (all words, Pidgin, ₦, times, sides and speakers correct on this
image). Emoji fidelity is the open risk. Before the 13-image benchmark: (1) the architect decides the skin-tone policy;
(2) approve prompt v0.2 for the benchmark; (3) a new authorisation id for the benchmark (≤ USD 0.90).
