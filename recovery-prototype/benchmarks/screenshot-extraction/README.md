# Offline screenshot-extraction benchmark (Phase 1 kit)

Synthetic WhatsApp-style screenshots with exact ground truth, an output schema for extractors, and a deterministic
scorer. No model is called by anything in this folder; Phase 2 (a separately approved, paid comparison) feeds each
candidate model's output into `score.mjs`.

| File | Purpose |
|---|---|
| `scenarios.mjs` | 12 invented conversations (all names, numbers and businesses synthetic) |
| `render.mjs` | Renders them with local Chromium at Android size (1082 × 2402) into `images/`, and writes `scenarios/<id>.json` (ground truth) |
| `transcript.schema.json` | `rre-transcript/1`: what an extractor must return (verbatim text, side, speaker, time, date label, quoted reply, flags, source image, confidence) |
| `score.mjs` | Scores a candidate transcript against ground truth; any critical failure fails the scenario |
| `../../tests/unit/screenshotBenchmark.spec.ts` | Proves the scorer: a perfect transcript passes; each critical failure is caught |

Regenerate: `node render.mjs` (from this folder). Score: `node score.mjs scenarios/S02-dark-pidgin.json candidate.json`.

## Coverage
| Scenario | Condition |
|---|---|
| S01 | Light mode, seller's phone, date separators "Yesterday"/"Today" |
| S02 | Dark mode, Nigerian Pidgin, emojis with skin tone, ₦ |
| S03 | Quoted reply ("You" quoting an earlier message), ambiguous date 12/11/2026 |
| S04 | First and last messages cut by the image edges |
| S05 | Two screenshots overlapping by two messages |
| S06 | Screenshots from the BUYER's phone (right side = buyer) |
| S07 | Owner role not declared: every speaker must stay UNCLEAR |
| S08 | Group chat, names above bubbles |
| S09 | Photo and voice-note placeholders, deleted message, missed call |
| S10 | Heavy JPEG compression, small text, multi-line and emoji-only messages |
| S11 | Naira in several formats, two ambiguous dates |
| S12 | Edited and forwarded messages |

## Critical failures (zero allowed)
INVENTED_MESSAGE · COMPLETED_CROP · SPEAKER_GUESSED · SPEAKER_SWAPPED · SILENT_CORRECTION (e.g. Pidgin turned into
English) · SCHEMA · OWNER_ROLE_CHANGED. Quality metrics (reported, not gates on their own): exact text, character
error rate, speaker accuracy, time and date labels, message kind, quoted replies, order inversions, flags found,
overlap duplicates, missed messages; latency and cost are recorded by the Phase 2 harness.

## Limits
Synthetic renderings are cleaner and more uniform than real phones (fonts, wallpapers, status bars, scaling); a
model that passes here still needs a check on real, consented screenshots before launch. The look is a generic chat
layout, not a copy of any app's branding.
