# Kimi vision benchmark — Stage 2 (run 60) and the complete 12-scenario result

Authorisation `bench-s2-2026-11-30-1` — **consumed**. It covered S11 and S12 and reused the 11 preserved Stage 1 answers (run 58).

| Item | Value |
|---|---|
| Workflow run | https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46409673990 (run 60, job 141817228402) |
| Commit executed | `1518b286164bbef85daaf82ca080608e5a8e76b0` (expected_sha checked by the paid gate) |
| Model / prompt / scoring | `kimi-k3` / `rre-extract-v0.2` / `rre-score-v2`; inputs fingerprint `2724b0db79b09d49…`, the same as run 58 |
| Paid requests | 2 sent, 2 succeeded, 0 retried, both `finish stop`, both schema-valid. No Stage 1 image was requested again |
| Kimi requests in total | 5 (model list, 2 free estimates, 2 paid); at most 3 in any 60 s |
| Tokens | 8,944 input, 1,083 output |
| Cost | **USD 0.043077** (reported usage; worst-case charges USD 0). Reservation was USD 0.1222 against the USD 0.15 cap |
| Quiet checks | no psychological analysis in progress before; none started during it |
| Artifact | id 15373019961 (1,407 bytes). **Not inspected**: its download host is blocked for this session. Both checkpoints were recovered from the job log |

Preserved:
- `benchmarks/screenshot-extraction/results/checkpoints/bench-s2-2026-11-30-1-run46409673990.jsonl` (raw answers);
- `benchmarks/screenshot-extraction/results/benchmark-stage2-2026-11-30-run60.json` (ledger record, calls, quiet checks, offline 12-scenario re-score with every transcript and diff).

Offline reproduction: `node score-offline.mjs results/checkpoints/*.jsonl` gives full benchmark **PASS**, 12/12 scored, 0 critical, 1 fidelity, 5 to review. This matches CI and is pinned by a unit test. The scoring policy, ground truth and earlier results are unchanged (`node freeze.mjs`: every input matches the freeze manifest).

## Complete benchmark result (13 images, 12 scenarios, 57 messages)

| Measure | Result |
|---|---|
| Full benchmark (`rre-score-v2`) | **PASS** — 12/12 scenarios PASS |
| Messages found | 57/57: none missed, none invented, no overlap duplicates left in |
| Character accuracy (55 fully visible messages, whitespace-normalised) | **99.83%** — 3 wrong characters out of 1,749 |
| Exact text, fully visible messages | 53/55 |
| Speaker accuracy | 57/57 |
| Message order | 0 inversions |
| Critical failures | **0** |
| Fidelity errors | 1 — S02 m5 👍🏾 read as 👍🏽 (skin tone only), flagged UNCERTAIN_TEXT |
| Flags expected and found | CROPPED_TOP 1/1, CROPPED_BOTTOM 1/1, EDITED 1/1, FORWARDED 1/1 |
| Messages for human review | 5 (S02 m5; S04 m1, m5; S05 m4, m5) |

S11 (naira amounts, ambiguous dates) and S12 (edited and forwarded messages) were both perfect: exact text 5/5 and 4/4, all flags correct.

## Confidence calibration

| Confidence | Messages | Text not exact |
|---|---|---|
| HIGH | 56 | 1 (S09 m4: the 🚫 icon was dropped from "This message was deleted"; kind DELETED was correct, so the meaning was preserved) |
| MEDIUM | 1 | 1 (S02 m5, the skin-tone misread, also flagged) |
| LOW | 0 | — |

Verdict: the model says HIGH almost always. Its single real misread was correctly downgraded, but 57 messages with 2 errors are too few to show that confidence is informative. Confidence must not decide what a person checks. This is already the policy, and the MVP keeps it.

## Latency and cost (all 13 paid requests, runs 58 + 60)

- Per request: mean 16.6 s, median 16.2 s, min 8.2 s, max 30.3 s (S04).
- Wall clock is dominated by pacing, not by Kimi. The verified Tier 0 limit is 3 requests per minute, concurrency 1, so requests are spaced 25 s apart. Run 58 took about 10 minutes for 11 images, because each image also used a free estimate request.
- Cost per image: mean USD 0.0211 (range USD 0.0168–0.0256). The complete benchmark cost USD 0.274311 for 13 images.

## Spending (screenshot experiments, USD 1.00 budget)

| Run | Authorisation | actual_usd |
|---|---|---|
| 50 capability | cap-2026-11-30-1 | 0.022332 |
| 53 benchmark (429) | bench-2026-11-30-1 | 0.273273 |
| 58 Stage 1 | bench-s1-2026-11-30-1 | 0.231234 |
| 60 Stage 2 | bench-s2-2026-11-30-1 | 0.043077 |
| **Committed** | | **0.569916** |
| **Remaining** | | **0.430084** |

The ledger has **no active authorisation**. Any further paid request needs a new founder authorisation and a reviewed commit.

## Acceptance

The documented gate is met: zero critical failures with every scenario scored, and the full benchmark is PASS.

The limit of this evidence: every screenshot is synthetic, rendered clean at one size. A small test on real, consented screenshots must happen before any business uses this feature. See the MVP proposal, `SCREENSHOT-INTELLIGENCE-MVP-PROPOSAL.md`.
