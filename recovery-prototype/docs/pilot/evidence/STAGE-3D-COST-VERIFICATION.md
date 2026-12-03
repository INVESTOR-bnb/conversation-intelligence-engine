# Stage 3D — prompt growth, token bounds and reservation (offline calculation, 3 Dec 2026)

No provider request, no token-count request and no database change was made for this. Every figure is computed from the
committed code and the verified V3/V4 usage (V4-BASELINE.md). Estimates are labelled as estimates; bounds are bounds.

## 1. Prompt sizes (characters, from the source; `scratchpad sizes.mjs`, not committed)

| Component | Measured run (v9/v8, V3/V4) | Stage 3D (v10/v9, after 3D-2) | Ratio |
|---|---:|---:|---:|
| ANALYST_SYSTEM | 12,442 | 16,881 | |
| ANALYST_SCHEMA (JSON) | 4,908 | 5,923 | |
| **Analyst fixed text** | **17,350** | **22,804** | **1.3144** |
| REVIEWER_SYSTEM | 4,427 | 6,545 | |
| REVIEWER_SCHEMA (JSON) | 1,451 | 1,451 | |
| **Reviewer fixed text** | **5,878** | **7,996** | **1.3603** |

Prompt version: now `rre-7c-eval-analyst-v11+reviewer-v10` (STAGE-3D-EVALUATION-CANDIDATE.md); the text below was measured under the earlier label, and the 3D-2 text was
amended before first use; the file is now pinned at `357d86ee…46fa` (same prompt text, new identifier).

## 2. Conservative input-token estimates (upper estimates, not measurements)

Method: scale the **whole** measured input by the fixed-text ratio. The evidence part does not grow, so this overstates.
Add 100 tokens for the analysis-date context block, and for the reviewer add the largest possible growth of the analyst answer it
reads (from the measured 3,201 tokens to the 8,000 cap).

| Call | Measured (V3 / V4) | Scaled | + context / analyst growth | ×1.1 count margin | Reservation input bound | Headroom |
|---|---:|---:|---:|---:|---:|---:|
| Analyst input | 5,415 | 7,118 | 7,218 | **7,940** | A_in = 8,000 + E ≈ **25,434–25,450** | ×3.2 |
| Reviewer input | 5,042 | 6,859 | 6,959 + 4,799 = 11,758 | **12,934** | R_in = 8,000 + E + 2×8,000 ≈ **41,434–41,450** | ×3.2 |

E (the evidence estimate of HOSTED-P1-P4-001) is pinned by the recorded reservations: a full reservation of 0.4407 (V1–V3) and a
reviewer-only reservation of 0.2444 (V4) both give E ∈ (17,433, 17,450]. The free pre-call token count refuses a call when
⌈count × 1.1⌉ exceeds the bound; the estimates above clear it with a wide margin. The 8,000-token `prompt_overhead_tokens` was
sized before the prompts grew; the measured input (5,415 including evidence) shows the overhead is not the binding term on this case.

Output caps (code and price table): analyst 8,000, reviewer 8,000 (kimi-k3 at $3 / $15 per million). Measured: analyst 3,201,
reviewer 1,221. Stage 3D adds `follow_up` and `commercial_terms` to the analyst answer; an estimate of +25% (≈ 4,000) is used below.

## 3. Reservation (database formula `private.ai_estimate_usd`, unchanged)

```
E     = 6 × bytes + 64 × messages (+ 5000 × screenshots)     ≈ 17,450 for this case
A_in  = 8,000 + E   = 25,450     A_out = 8,000
R_in  = 8,000 + E + 2 × 8,000 = 41,450     R_out = 8,000
full  = (25,450×3 + 8,000×15 + 41,450×3 + 8,000×15) / 1e6 = 0.0764 + 0.1200 + 0.1244 + 0.1200 = 0.4407 (rounded up to $0.0001)
reviewer-only recovery = (41,450×3 + 8,000×15) / 1e6 = 0.2444
```

The prompt growth does **not** change the reservation: the formula uses the fixed 8,000-token overhead, not the prompt length.
Both figures equal what staging actually reserved for V1–V3 (0.4407) and V4 (0.2444).

## 4. Expected cost of one controlled 3D test (estimate)

| Call | Input × $3/M | Output × $15/M | USD |
|---|---|---|---:|
| Analyst | 7,218 → 0.0217 | ≈ 4,000 → 0.0600 | ≈ 0.082 |
| Reviewer | ≈ 7,800 → 0.0234 | ≈ 1,600 → 0.0240 | ≈ 0.047 |
| **Total** | | | **≈ 0.13** (measured V3+V4 pass: 0.0978) |

Worst case (both outputs at the cap, inputs at the bound) = the reservation, **0.4407**: the pipeline refuses any input above the
bound and the provider cannot exceed the output cap, so the actual cost cannot exceed what is reserved.

## 5. Does it fit?

| Check | Value | Result |
|---|---|---|
| Full reservation ≤ USD 1 per-analysis cap | 0.4407 ≤ 1.0000 | ✓ |
| Full reservation ≤ remaining allowance | 0.4407 ≤ 1.3149 | ✓ (leaves ≥ 0.8742) |
| Full + one reviewer-only recovery (worst case) | 0.4407 + 0.2444 = 0.6851 ≤ 1.3149 | ✓ |
| Committed after one worst-case test | 1.6851 + 0.4407 = 2.1258 < 3 | ✓ |
| Existing activation gate: committed + USD 1 ≤ stop (3) | 1.6851 + 1 = 2.6851 ≤ 3 | ✓ one activation |
| A **second** activation after the test | needs committed ≤ 2.0000, i.e. the first test's actual ≤ 0.3149 | likely (est. 0.13), not guaranteed |

Conclusion: one controlled Stage 3D test on HOSTED-P1-P4-001 fits under every limit even in the worst case. Nothing was activated
and no paid request was made.

## 6. What this does not establish

- Token counts are scaled from character ratios, not counted by the provider's tokenizer (counting was not run: it needs the
  provider key and staging access). The 3.2× headroom makes a refusal by the pre-call count very unlikely, not impossible.
- V2's 0.4407 remains an UNVERIFIED UPPER BOUND inside the committed 1.6851.
- A different, larger case changes E: the reservation reaches USD 1 at E ≈ 110,000 (≈ 18 KB of conversation text); larger
  cases are refused (`RESERVATION_TOO_LARGE`).
