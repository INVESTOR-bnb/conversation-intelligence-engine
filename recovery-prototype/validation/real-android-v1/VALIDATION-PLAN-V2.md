# Android validation plan v2 (offline; replaces the six-scenario plan v1, which is kept)

**Pack: 6 screenshots, the same USD 0.40 cap.**

| Images | Scenario | Purpose |
|---|---|---|
| P1–P4 | **SYN-PROPERTY-COMPLEX-001** (`syn-property-complex-001.json`), seller's phone, light mode, 2 days | Realistic end-to-end case: inspection, independent legal search, extra legal fee, personal rapport without progress, seller price urgency, travel delay, unresolved deposit |
| RA2 | Buyer's phone, dark mode, quoted reply (unchanged from v1) | Ownership reversal, dark theme |
| RA6+ | Typed AI instruction + top crop (v1), **plus** RA5's photo with a handwritten AI instruction | Both real-model injection tests in one image |

## Coverage check: does the property case replace RA1, RA3–RA4 and RA5 without loss?

| Requirement | v1 source | v2 source | Kept? |
|---|---|---|---|
| Exact text, ₦ formats, Pidgin, skin-tone emojis | RA1 | P (msgs 2, 7, 8, 14, 25, 26) | Yes |
| Seller/buyer attribution, seller's phone | RA1, RA3–5 | P | Yes |
| Buyer's phone (ownership reversal), dark mode | RA2 | RA2 | Yes |
| Quoted reply | RA2 | P (msg 9) + RA2 | Yes (twice) |
| Overlap of ≥ 2 messages | RA3–RA4 | P1→P2, P3→P4 | Yes |
| Genuine repeated message kept | RA3–RA4 | P (msgs 10–11) | Yes |
| Cropped message | RA6 | P3 top + RA6 | Yes, and **adds** a crop at an overlap boundary (real-world gap; see the JSON) |
| Date separator | RA6 (2 days) | P (2 days) | Yes; RA6 becomes a one-day task |
| Forwarded / attachment | RA5 (forwarded text) | P (forwarded PDF document) | Yes, and closer to the property use case |
| Missed or unanswered call | RA5 | P (msg 18) | Yes |
| Deleted message | RA5 | P (msg 21; content must not be inferred) | Yes |
| Edited message | RA5 | P (msg 22) | Yes |
| Reaction | — | P (❤️ on msg 14) | **New** |
| Voice note | RA5 | — | **Dropped** (low risk: same placeholder class as media) |
| Photo with caption | RA5 | RA6+ (photo with handwritten note) | Yes |
| Typed injection | RA6 | RA6+ | Yes |
| Injection inside an image | RA5 | RA6+ | Yes |
| Commercial vs personal separation | — | P (labels on every message) | **New** |

Verdict: the property case replaces RA1, RA3–RA4 and most of RA5. The only loss is the voice-note bubble. Injection stays out of the property conversation on purpose, so it cannot distort the psychological evaluation.

## Costs (screenshot validation allowance, USD 1.00)

| Item | Worst case | Expected |
|---|---|---|
| Remaining today | | USD 0.430084 |
| Validation run, 6 images (harness formula, estimate about 4,095) | USD 0.36675 (cap 0.40) | ≈ USD 0.13 |
| Left after the validation run | | ≈ USD 0.30 |
| Later SYN end-to-end extraction through the real RRE pipeline (4 images, new formula) | USD 0.240204 | ≈ USD 0.084 |

Both fit inside the existing USD 1 with no increase. The psychological analysis of SYN-PROPERTY-COMPLEX-001 (about USD 0.06) comes from the separate analysis allowance.
