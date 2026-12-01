# Run 87 — Stage 3A controlled deployment to staging (archived evidence)

## Run identity (verified independently through the GitHub REST API)

| Field | Value |
|---|---|
| Workflow | Deploy recovery prototype, target `paid-stage3a-deploy` |
| Run | #87, id 46697012989, 2026-12-01T16:55:23Z, conclusion **success** |
| Commit | `9dea0c0dda2277d59ee78343da71f31dd95a0b47` (expected_sha check passed in every job) |
| Jobs | paid-gate success; paid-staging success (deployment + smoke tests); deploy (frontend) success; auth-probe and frontend-check skipped |
| Frontend | Cloudflare Pages `wrangler pages deploy … --branch=main --commit-hash=$GITHUB_SHA` at `9dea0c0`; "Deployment complete" (preview `https://cedda0bd.revenue-recovery-v0.pages.dev`) |
| Log hashes (sha256) | paid-staging `500c40ea04ec630dc41a90c62e75b5323b9b05230d6205847b6b2a1987fcfc0b`; paid-gate `8b9b8c9c0a0305da78625196391c16d28fbc9acf059a9088be7faa8140fe66a9`; deploy `eeaf45f0b0eab6c74d49178cd494f74eafbcc25e112b105d63c909fc606f4401` |
| Credential exposure | none: no token, key or JWT pattern in any of the three logs |

Earlier stops at this commit's predecessors: #82 (wrong confirmation input), #83 (`supabase init` given
`--project-ref`, fixed in `9dea0c0`), #85 (read-only token diagnostic: database ok, functions API HTTP 200, project
metadata 403 `project_admin_read`, harmless for the CLI). None of them changed staging.

## Deployment and smoke-test output (verbatim)

```
== Stage 3A controlled deployment to aqwdwswpmbnzmkvyuqil (staging) — 15 gated steps; stops at the first failure
== gates
PASS  approved commit, reviewed files (sha256), function list, approved business and two separate tokens
PASS  read-only checks: Stage 3A not installed, Stage 2 present, sandbox "RRE Stage 3A Sandbox" absent (created by "provision")
PASS  sandbox member account: invited, confirmed, signed in once, not the founder, in no other business
PASS  the deployment token reaches this project for database queries and functions (read-only probes, nothing changed)
== quiet-start
PASS  no analysis in progress and no unsettled reservation (start)
== spending-off
PASS  analysis spending OFF (confirmed with the read-only token)
== quiet-before-migration
PASS  no analysis in progress and no unsettled reservation (before the migration)
== fingerprint-before
PASS  data fingerprint taken: 35 cases, 28 messages, 31 analyses, 18 spending records, VER-C-COMPLEX present
== migrate
PASS  stage3a_deploy.sql applied (one transaction; its own preflight and postcheck passed)
== verify
PASS  stage3a_verify.sql: 10 pass, 0 fail; analysis OFF, extraction OFF
== fn:analyze-case
PASS  no analysis in progress and no unsettled reservation (before analyze-case)
PASS  analyze-case deployed: ACTIVE, version 38, JWT check on, unauthenticated request refused (no provider call)
== fn:extract-screenshots
PASS  no analysis in progress and no unsettled reservation (before extract-screenshots)
PASS  extract-screenshots deployed: ACTIVE, version 1, JWT check on, unauthenticated request refused (no provider call)
== fn:screenshot-view
PASS  no analysis in progress and no unsettled reservation (before screenshot-view)
PASS  screenshot-view deployed: ACTIVE, version 1, JWT check on, unauthenticated request refused (no provider call)
== fn:rebuild-transcript
PASS  no analysis in progress and no unsettled reservation (before rebuild-transcript)
PASS  rebuild-transcript deployed: ACTIVE, version 1, JWT check on, unauthenticated request refused (no provider call)
== provision
PASS  sandbox "RRE Stage 3A Sandbox": one business, one member, zero cases (idempotent; nothing else touched)
== classify
PASS  only "RRE Stage 3A Sandbox" is SYNTHETIC; the other 3 business(es) stay UNCLASSIFIED (refused)
== fingerprint-after
PASS  existing cases, messages, analyses, spending records, screenshots, businesses and VER-C-COMPLEX are unchanged
== final-state
PASS  final state: Stage 3A installed and verified; analysis spending OFF; extraction OFF (USD 0); frontend may now be released
STAGE3A_BACKEND_VERIFIED
NEXT: delete the GitHub secret SUPABASE_DEPLOY_TOKEN and revoke the deployment token in Supabase (the run cannot do that for you).
PASS  signed in: the approved business account and the founder
PASS  the business account belongs to the approved business
SKIP  second business account not given (optional: isolation is checked from the approved business against every other business)
PASS  the founder still sees every case — 35 case(s)
PASS  VER-C-COMPLEX is present and unchanged in state — SUBMITTED
PASS  the approved business lists only its own cases — 0 case(s)
PASS  the founder can still read analyses — 1 for the checked case
PASS  the approved business cannot open a case of another business
PASS  the approved business reads no row of another business
PASS  the founder may view the screenshots (5-minute links)
PASS  the approved business may not view another business's screenshots
PASS  an unauthenticated request is refused
PASS  extraction spending is OFF — {"enabled":false,"allowance":0}
PASS  the founder cannot start an extraction while it is off — EXTRACTION_DISABLED
PASS  a business account cannot run the extraction function
PASS  the approved business cannot read another business's transcript state
PASS  the founder cannot confirm on the business's behalf
PASS  the approved business cannot confirm another business's transcript
PASS  the approved business cannot reorder or rebuild it
PASS  an UNCLASSIFIED business is refused (PROCESSOR_NOT_APPROVED) — PROCESSOR_NOT_APPROVED
PASS  no analysis was created by these checks
RESULT: STAGE3A-SMOKE PASSED (20 pass, 0 fail, 1 skipped)
```

## What it establishes

- **Data integrity:** before and after fingerprints of every existing case (35), message (28), analysis (31), spending
  record (18), screenshot, business and VER-C-COMPLEX are identical.
- **Sandbox:** "RRE Stage 3A Sandbox" (`092aa6fe-bcf5-4947-91bd-ab0a4cc08557`) exists with exactly one member (the invited
  synthetic account) and zero cases; it is the only SYNTHETIC business; the other 3 businesses are UNCLASSIFIED and are
  refused for analysis and extraction (smoke: `PROCESSOR_NOT_APPROVED`).
- **Spending:** analysis spending OFF; extraction OFF with a USD 0 allowance (deployment final state and smoke check).
- **Functions:** analyze-case v38, extract-screenshots v1, screenshot-view v1, rebuild-transcript v1, all ACTIVE with the
  JWT check on; unauthenticated requests refused.
- **Smoke tests:** 20 pass, 0 fail, 1 skipped (the optional second business account).
- **No provider request** was made by the deployment or the smoke tests.
