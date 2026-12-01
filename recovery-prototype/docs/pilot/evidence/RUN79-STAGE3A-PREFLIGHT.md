# Run 79 — Stage 3A read-only preflight (archived evidence) and Synthetic Autos A provenance

## Run identity (verified independently through the GitHub REST API)

| Field | Value |
|---|---|
| Workflow | Deploy recovery prototype (Cloudflare Pages), `.github/workflows/deploy-recovery-prototype.yml` |
| Run | #79, id 46597039522, `workflow_dispatch` by INVESTOR-bnb, 2026-12-01T07:16:39Z |
| Commit | `bb3cd2b4442f43d4aea2635947a61f5c3318a3da` (expected_sha check passed in both jobs) |
| Target | `paid-stage3a-preflight` |
| Jobs | paid-gate success (gate PASSED, 79 offline tests); paid-staging success; frontend-check, auth-probe and deploy skipped |
| Steps in paid-staging | only "Check required secrets" and "Run the chosen paid-staging action" ran; every deploy, vision, Stage 3A deploy, failure and smoke step **skipped** |
| Secrets present | SUPABASE_ACCESS_TOKEN (read-only) true; SUPABASE_DEPLOY_TOKEN **false**; SMOKE accounts **false** |
| Log hashes | paid-staging job log sha256 `af66e81fb6b680724452447d2355b192e95c2be7d83d26ca0f972f499df227c0`; paid-gate job log sha256 `73aa441f7d548d32ae66c9bb940c78cea2bddedacf0d38b2aabb942168d67896` |
| Credential exposure | none: secret values appear only as `***`; no token, key or JWT pattern in either log |

Observation: the step "Run the chosen paid-staging action" receives `KIMI_API_KEY` in its environment for every target,
including this read-only preflight. The preflight code makes no provider call, but the key does not need to be there.
Not changed now (no engineering cycle); noted for a later hardening pass.

## Preflight output (verbatim; no conversation text is ever printed)

```
== Stage 3A preflight (read-only: table reads only; nothing is changed; works with a read-only access token)
PASS  Stage 3A is NOT yet installed (case_transcripts absent)
PASS  the Stage 2 baseline is present (spending ledger, analyses)
PASS  no analysis in progress (no PENDING analysis, no ANALYZING case, no RESERVED or HELD reservation) — {"pending_analyses":0,"analyzing_cases":0,"unsettled":0}
      analysis spending: enabled true; per-analysis cap USD 1; allowance (stop) USD 3 of budget USD 3; committed USD 1.0506; limits 10/founder/24h, 3/case/24h, 10/case total
      businesses (all become UNCLASSIFIED at deployment; classify the synthetic ones SYNTHETIC before any analysis):
        86220887-85e6-44cf-857e-e2fcd5cee525 | Synthetic Autos A | 31 case(s)
        72752014-013e-48b2-973c-5cfd26ed96e4 | Synthetic Business B | 3 case(s)
        c4a537d7-72ae-4534-af37-192faab14509 | Tester | 1 case(s)
      screenshot cases (VER-C-COMPLEX is expected and left untouched): LIVE-CHECK-20261011173037=SUBMITTED, LIVE-CHECK-20261011173037-X=DRAFT, LIVE-CHECK-20261011224453=SUBMITTED, LIVE-CHECK-20261011224453-X=DRAFT, LIVE-CHECK-20261012161448=SUBMITTED, LIVE-CHECK-20261012161448-X=DRAFT, Test 2=SUBMITTED, VER-C-COMPLEX=SUBMITTED
PASS  the approved synthetic test business "Synthetic Autos A" exists with exactly that name
      every case of "Synthetic Autos A" (no conversation text) — the founder confirms ALL are synthetic before deploying:
        2026-10-10 | Test-001 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 0 analysis/analyses
        2026-10-11 | Test 2 | SCREENSHOTS | SUBMITTED | 0 message(s), 2 screenshot(s), 0 analysis/analyses
        2026-10-11 | LIVE-CHECK-20261011173037 | SCREENSHOTS | SUBMITTED | 0 message(s), 1 screenshot(s), 0 analysis/analyses
        2026-10-11 | LIVE-CHECK-20261011173037-X | SCREENSHOTS | DRAFT | 0 message(s), 0 screenshot(s), 0 analysis/analyses
        2026-10-11 | LIVE-CHECK-20261011224453 | SCREENSHOTS | SUBMITTED | 0 message(s), 1 screenshot(s), 0 analysis/analyses
        2026-10-11 | LIVE-CHECK-20261011224453-X | SCREENSHOTS | DRAFT | 0 message(s), 0 screenshot(s), 0 analysis/analyses
        2026-10-12 | LIVE-CHECK-20261012161448 | SCREENSHOTS | SUBMITTED | 0 message(s), 1 screenshot(s), 0 analysis/analyses
        2026-10-12 | LIVE-CHECK-20261012161448-X | SCREENSHOTS | DRAFT | 0 message(s), 0 screenshot(s), 0 analysis/analyses
        2026-10-13 | AC-LIVE-20261013203217 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 2 analysis/analyses
        2026-10-13 | E2E-FAKE-20261013220259 | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-10-14 | AC-LIVE-20261014104549 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 2 analysis/analyses
        2026-10-14 | E2E-FAKE-20261014105831 | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-10-15 | AC-LIVE-20261015184222 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 2 analysis/analyses
        2026-10-15 | E2E-FAKE-20261015190148 | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-10-15 | AC-LIVE-20261015202531 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 2 analysis/analyses
        2026-10-15 | E2E-FAKE-20261015211806 | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-10-15 | E2E-PAID-20261015215609 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 0 analysis/analyses
        2026-10-16 | E2E-PAID-20261016011557 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-10-16 | AC-LIVE-20261016022227 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 2 analysis/analyses
        2026-10-16 | E2E-PAID-20261016023338 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 0 analysis/analyses
        2026-10-16 | E2E-PAID-20261016025019 | TEXT | DISQUALIFIED | 2 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-10-31 | DASH-PAID-20261031171309 | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-11-07 | RRE-PROPERTY-DEMO-01 | TEXT | CLIENT_ACTION_REQUIRED | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-11-08 | DASH-PAID-20261108104203 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-11-08 | DASH-PAID-20261108120237 | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-11-08 | DASH-PAID-20261108131559 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-11-08 | DASH-PAID-20261108143446 | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-11-08 | DASH-PAID-20261108175930 | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-11-09 | DASH-PAID-20261109015928 | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
        2026-11-28 | DASH-PAID-20261128203233 | TEXT | SUBMITTED | 1 message(s), 0 screenshot(s), 0 analysis/analyses
        2026-11-28 | VER-A-SHORT | TEXT | AWAITING_ADMIN_REVIEW | 1 message(s), 0 screenshot(s), 1 analysis/analyses
RESULT: STAGE3A-PREFLIGHT PASSED (4 checks)
```

Changes since run 75: Stage 3A still not installed; the counts are unchanged (31 / 3 / 1); analysis spending still enabled
(committed USD 1.0506 of 3; the deployment turns it off at its first write step). VER-C-COMPLEX is **not** a case of
Synthetic Autos A (it belongs to one of the other two businesses) and remains untouched.

## Provenance of the 31 cases of Synthetic Autos A

Method: each case reference was traced to the code that creates it (committed scripts and their history), to the
engineering records, and to the conversation records of this project. No conversation content was read from the live
database and nothing was sent to any AI provider. "Confirmed synthetic" means the case content is generated by committed
code from hard-coded invented text or bytes, and the case shape in run 79 (source, message and screenshot counts) matches
what that code creates. A name alone was never accepted.

### Confirmed synthetic — 26 cases

| Cases | Count | Created by (committed code) | Content | Shape check |
|---|---|---|---|---|
| LIVE-CHECK-20261011173037, -20261011224453, -20261012161448 | 3 | `supabase/scripts/storage-live-check.mjs` (2A-4c, commits fa07993…f4f765f, 11 Oct) | a generated valid 1×1 PNG | SCREENSHOTS, 1 screenshot, SUBMITTED ✔ |
| the same three with suffix `-X` | 3 | same script (the abandoned second draft) | rejected test uploads only (6 MB buffer, `GIF89a synthetic`, `not an image, synthetic`) | SCREENSHOTS, DRAFT, 0 screenshots ✔ |
| AC-LIVE-20261013203217, -20261014104549, -20261015184222, -20261015202531, -20261016022227 | 5 | `supabase/scripts/analyze-case-live-check.mjs` (2A-5d-4c, bba1be4) | fixed text "Prospect: SYNTHETIC live check, the price feels high. Business: Synthetic reply." | TEXT, 1 message ✔ |
| E2E-FAKE-20261013220259, -20261014105831, -20261015190148, -20261015211806 | 4 | `supabase/scripts/fake-pipeline-e2e.mjs` (2A-5d-4d, 84ab4c9) | invented WhatsApp export ("Synthetic Prospect", "synthetic 2019 hatchback") | TEXT, 1 message, fake-provider analysis ✔ |
| E2E-PAID-20261015215609, -20261016011557, -20261016023338 | 3 | `supabase/scripts/paid-pipeline-e2e.mjs` + `synthetic-scenarios.mjs` (2A-6d) | invented scenario text ("Synthetic Prospect", seller = the synthetic business name) | TEXT, 1 message ✔ |
| DASH-PAID-20261031171309, -20261108104203, -20261108120237, -20261108131559, -20261108143446, -20261108175930, -20261109015928, -20261128203233 | 8 | `supabase/scripts/paid-staging.mjs` (`CASE_PREFIX = 'DASH-PAID-'`, `scenarioText(...)` inside one SQL statement) | invented scenario text | TEXT, 1 message ✔ |
| **Total** | **26** | | | |

### Unverified — 5 cases

| Case | Evidence found | Why it cannot be confirmed | Risk if processed by Stage 3A |
|---|---|---|---|
| **Test 2** (11 Oct, SCREENSHOTS, 2 screenshots) | none: no script, commit, fixture or report creates it | entered by hand in the app; the two images are of unknown origin | **High**: it is a SUBMITTED screenshot case, i.e. exactly what extraction would send to the vision provider |
| **Test-001** (10 Oct, TEXT, 1 message) | none; it predates every case-creating script | entered by hand; content unknown | Medium (text analysis only) |
| **RRE-PROPERTY-DEMO-01** (7 Nov, TEXT, 1 message, 1 paid analysis) | appears only in later diagnostic listings; no script, fixture or report creates it | entered by hand; property domain, where the project also holds the restricted real case REAL-PROPERTY-001 | Medium: it was already analysed by the paid provider on 7 Nov |
| **VER-A-SHORT** (28 Nov, TEXT, 1 message) | the project records give the exact three invented lines and the founder's report that it was submitted through the synthetic business account | strong procedural evidence, but the stored text was typed by hand and has not been compared with the supplied lines | Low |
| **E2E-PAID-20261016025019** (DISQUALIFIED, **2** messages) | first message from `paid-pipeline-e2e.mjs` (synthetic) | the script creates one message; the second was added by hand later (an app action), content unrecorded | Low |

## Recommendation

26 + 5 = 31. Do **not** approve Synthetic Autos A as the Stage 3A test business. One unverified screenshot case (Test 2) is enough to
breach "synthetic data only" the first time someone requests an extraction on it, and classification makes every
existing case of the business eligible.

Use a **fresh, isolated synthetic test business** with no existing cases and new synthetic accounts, created after
founder approval. Then change only `synthetic_business_id` / `synthetic_business_name` in
`supabase/deploy/stage3a-deploy.json` (one config commit, free CI), and re-run `paid-stage3a-preflight`, which must
list **zero** cases for it. Synthetic Autos A then stays UNCLASSIFIED after the deployment, so all 31 of its cases,
including Test 2, are refused for processing (PROCESSOR_NOT_APPROVED).
