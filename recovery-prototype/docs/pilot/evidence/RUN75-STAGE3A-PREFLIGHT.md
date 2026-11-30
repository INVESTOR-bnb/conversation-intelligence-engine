# Evidence — run 75: Stage 3A read-only preflight (archived 2026-11-30)

| | |
|---|---|
| Run | [75](https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46519459729), attempt 1, started 2026-11-30T21:41:58Z |
| Target | `paid-stage3a-preflight` (read-only; table reads only; read-only access token) |
| Commit | `3c0532b6cca84569215f495c0ea680263b65dbb4` |
| Jobs | paid-gate success (gate + offline checks); paid-staging success (secrets present, preflight); deploy, auth-probe, frontend-check skipped |
| Credentials in log | none (masked `***`; checked for sbp_/eyJ/sk- patterns) |

## Preflight output (verbatim, timestamps removed)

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
RESULT: STAGE3A-PREFLIGHT PASSED (3 checks)
```

## What it establishes for the deployment

1. Stage 3A is not installed; the Stage 2 baseline is present.
2. No analysis was running and no spending reservation was unsettled at that time.
3. **Analysis spending is ENABLED on staging** (budget USD 3, committed USD 1.0506). The deployment must switch it off before the migration (gate `spending-off`).
4. Three businesses exist; one must be named as the approved synthetic test business before deployment.
5. VER-C-COMPLEX is present (SUBMITTED) and must be unchanged by the deployment (data fingerprint gate).
