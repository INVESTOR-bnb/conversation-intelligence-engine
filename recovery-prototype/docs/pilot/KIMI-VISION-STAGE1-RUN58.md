# Kimi vision benchmark — Stage 1 (run 58) results and Stage 2 preparation

Authorisation `bench-s1-2026-11-30-1` — **consumed**. Stage 1 of 2, images S01–S10 (11 images).

| Item | Value |
|---|---|
| Workflow run | https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46404355164 (job 141798973132) |
| Commit executed | `8aa5c8c77a1b2815aef8921dda1e905df2905084` |
| Model / prompt / scoring | `kimi-k3` / `rre-extract-v0.2` / `rre-score-v2`; inputs fingerprint `2724b0db79b09d49…` |
| Paid requests | 11 sent, 11 succeeded, 0 failed, 0 retried, all `finish stop`, all schema-valid |
| Kimi requests in total | 23 (1 model list + 11 free estimates + 11 paid); at most 3 in any 60 s; 25 s spacing |
| Tokens | 46,773 input, 6,061 output |
| Cost | **USD 0.231234** (reported usage; worst-case charge for failed requests USD 0) |
| Quiet checks | no psychological analysis in progress before; none started during (0 analyses, 0 reservations) |
| Artifact | id 15372145612 (`rre-vision-checkpoints-46404355164-1`, 4,471 bytes) — **not inspected**: its download host is blocked by the Claude session's network policy. The job log carries the same 11 checkpoints, which were recovered from it |

## Preserved files

- Raw answers and checkpoint records (11/11): `benchmarks/screenshot-extraction/results/checkpoints/bench-s1-2026-11-30-1-run46404355164.jsonl`
- Full result (ledger record, per-call lines, quiet checks, offline re-score with every transcript and message diff): `benchmarks/screenshot-extraction/results/benchmark-stage1-2026-11-30-run58.json`

## Offline reproduction

`node score-offline.mjs results/checkpoints/bench-s1-2026-11-30-1-run46404355164.jsonl` gives the same result as CI:
10/10 scenarios PASS, 0 critical failures, 1 fidelity error, 5 messages for review, S11/S12 MISSING → full benchmark INCOMPLETE. A unit test pins this.

## Measured accuracy (48 messages, 10 scenarios)

| Measure | Result |
|---|---|
| Messages found | 48/48, 0 missed, 0 invented, 0 duplicated across the S05 overlap |
| Character accuracy (46 fully visible messages, whitespace-normalised) | 99.79% — 3 wrong characters out of 1,437 |
| Exact text, fully visible messages | 44/46 |
| Speaker accuracy | 48/48 (100%) |
| Message order | 0 inversions |
| Critical failures | 0 |
| Fidelity errors | 1 — S02 message 5: 👍🏾 read as 👍🏽 (skin tone only), **flagged** UNCERTAIN_TEXT at MEDIUM confidence |
| Uncertainty flags | 1 UNCERTAIN_TEXT (S02 m5); CROPPED_TOP 1/1 and CROPPED_BOTTOM 1/1 found in S04 |
| Messages for human review | 5 — S02 m5; S04 m1 and m5 (cropped); S05 m4 and m5 (overlap duplicates removed) |
| Incorrectly assigned confidence | 1 — S09 m4 at HIGH confidence with a text difference (see weakness 1). 0 cases of a meaning-changing error at HIGH confidence |

Comparison with run 50: 😔 is now read correctly (the renderer fix worked). The 👍🏾 skin-tone misread repeats, but this time it is flagged as uncertain, as prompt v0.2 asks.

## S10 low-quality JPEG

Completed: call 11, 10.6 s, USD 0.0194, schema-valid. 5/5 messages, exact text 5/5, including 👍🏾👍🏾 with the correct skin tone. This is the image that hit HTTP 429 in run 53. It is now proven extractable.

## Remaining weaknesses (honest list)

1. **S09 m4, deleted message.** Kimi wrote "This message was deleted" without the 🚫 icon, at HIGH confidence with no flag. The message type DELETED was correct, so the meaning is preserved and nothing downstream would read it as words the prospect typed. Still, a HIGH-confidence text that is not verbatim is a confidence-calibration miss. Fix proposal (needs approval): in the transcript layer, the DELETED / MEDIA_PLACEHOLDER *kind* is the authority, and the icon is not required.
2. **S09 m5, missed call.** Classed as kind CALL where the ground truth says SYSTEM. The speaker (SYSTEM) and text are exact. This is a taxonomy disagreement, not a reading error. The ground truth should probably accept CALL. This is a later decision; frozen files were not changed.
3. **S04 date label scored 0/5.** This is a **ground-truth artefact, not a model error**. The "Monday" separator is cropped out of the image. Kimi correctly returned no date and did not invent one. The scorer penalises honest behaviour here. The same applies to the S04 m5 time (it is cropped off). Neither affects PASS.
4. **Skin-tone discrimination stays unreliable** (2 of 2 runs on S02). Policy already holds that skin tone is non-critical, never used for inference, and always open to human verification.
5. **Synthetic screenshots only.** Every image is rendered, clean and the same size (1082×2402). Real phone screenshots (compression, status bars, other apps, other languages) are untested. This is the largest risk to the production claim.

## Spending (screenshot experiments, USD 1.00 cumulative budget)

| Run | Authorisation | actual_usd |
|---|---|---|
| 50 capability | cap-2026-11-30-1 | 0.022332 |
| 53 benchmark (429) | bench-2026-11-30-1 | 0.273273 (includes USD 0.061125 worst case for the rejected request) |
| 58 Stage 1 | bench-s1-2026-11-30-1 | 0.231234 |
| **Committed** | | **0.526839** |
| **Remaining** | | **0.473161** |

## Stage 2 (prepared, NOT started)

- Authorisation `bench-s2-2026-11-30-1`, images `S11-naira-dates-1.png` and `S12-edited-forwarded-1.png` only, cap **USD 0.15**.
- The 11 Stage 1 answers are reused from `results/checkpoints/` (same inputs fingerprint) and are never requested again.
- The final score covers all 12 scenarios, so the full benchmark result comes out of Stage 2.
- Worst case: 2 × USD 0.061125 = **USD 0.12225**. S11 and S12 are 1082×2402, like the images estimated at 4,095 tokens. Expected actual cost is about USD 0.045.
- Budget check: 0.526839 + 0.15 (full cap) = 0.676839 ≤ 1.00. After Stage 2, at least USD 0.323161 remains.
- Unit tests:
  - The committed ledger grants exactly this.
  - A simulated Stage 2 with the real preserved answers sends exactly 2 paid requests, requests no Stage 1 image, and scores 12/12 scenarios with `benchmark_complete: true`.
- The harness code, prompt, scoring and images are unchanged. `node freeze.mjs` reports every input matching `benchmark-freeze.json`, so the inputs fingerprint is the same as run 58.

### Android execution (only after your separate approval)

1. GitHub app or browser → repository → **Actions** → **Deploy recovery prototype** → **Run workflow**.
2. Branch: `claude/revenue-recovery-engine-stage-1-8xg8vf`.
3. target: `paid-vision-benchmark`.
4. expected_sha: the full commit hash of the Stage 2 preparation commit (the branch head; given in the hand-over message).
5. Start the run, then approve the **staging-paid** environment when asked.
6. Do not start any psychological analysis while it runs (about 2–3 minutes of pacing).
7. Expected log lines:
   - `one-time guard: authorisation bench-s2-2026-11-30-1 unused`;
   - `up-front reservation USD 0.12… for 2 image(s) fits the cap USD 0.1500`;
   - exactly 2 `call` lines (S11, S12);
   - `full benchmark: PASS|FAIL — 12/12 scenarios scored`, which is **the benchmark result**. The harness also prints a `this stage:` line ending in "a PARTIAL result, not the benchmark result". That wording is fixed text in the frozen harness and is wrong for Stage 2, so ignore that line. It is left unchanged so the frozen code stays identical to run 58.
8. Report the run number. Do not re-run it if it fails: the authorisation is single-use.

## After a full benchmark PASS

The minimum viable screenshot implementation in RRE will be prepared as a proposal, offline. Nothing will be deployed and the psychological analysis engine will not be touched until you approve.
