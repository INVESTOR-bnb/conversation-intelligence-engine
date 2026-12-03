# Stage 3D — Opt-out wording correction on the business screen (3 Dec 2026)

## 1. Finding (live acceptance after frontend run #117, case HOSTED-P1-P4-001)

The business case page showed the line "The prospect asked not to be contacted" beneath "Under review".

- It was **not** a stored restriction. It was the label of a clickable reporting button (ghost style, untitled card),
  present since commit b5f24d9 (16 Oct). Commit 1e877bc did not change it.
- The business screen receives no restriction data, so it cannot state whether anything was reported. Rendered as a
  bare sentence, the label read as a statement of fact.
- Staging evidence that nothing was reported:
  - post-D3 check row 6 still shows 12 cases awaiting review (an opt-out moves a case to REANALYZING);
  - the founder form shows the message and timing fields (an active restriction forces RED);
  - there is no "Opt-out recorded — under review" history entry.
  The read-only SQL in §5 confirms this directly.

## 2. Correction (frontend only; `src/live/workflowUi.tsx`, `ClientCasePage`)

| | Before | After (approved wording) |
|---|---|---|
| Card heading | none | "Did the prospect ask you to stop contacting them?" |
| Hint | none | "Only report this if the prospect explicitly requested no further contact." |
| Button | "The prospect asked not to be contacted" (ghost) | "Report a request to stop contact" (secondary) |
| Confirmation title | "The prospect asked not to be contacted?" | "Report that the prospect asked you to stop contacting them?" |

**Unchanged:**
- the confirmation step ("Record" / Cancel) and the optional note "What did they say?";
- the RPC `client_report_opt_out(p_case_id, p_note)`;
- the success notice;
- availability: every non-terminal, non-draft state, under review included.

No "Nothing has been reported" text is displayed. The database, functions, RLS, spending, analysis and the offline demo
(which has no opt-out control) are untouched.

## 3. State separation (still distinct)

| Situation | What the business sees |
|---|---|
| UNDER REVIEW | "We are reviewing this conversation", no instruction |
| Immediate | the IMMEDIATE instruction and the message |
| WAIT | the WAIT instruction, the message and the approved timing |
| STOP | "Do not contact this prospect." |
| Reviewer rejection | founder-only; the business sees "under review" and no rejection or stop wording |
| Explicit opt-out | only after the business confirms a report; the history label "Opt-out recorded — under review" |

The opt-out *question* appears in every open state. It is a question, never a statement.

## 4. Regression tests (`tests/live/workflow.spec.ts`)

The live mock now applies the real `private.add_restriction` side-effects (evidence version +1, history label
"Opt-out recorded — under review").

New or updated tests:
1. Explicit action with the confirmation kept:
   - heading, hint and secondary button are present;
   - nothing is recorded before "Record";
   - afterwards there is an ACTIVE CLIENT EXPLICIT_OPT_OUT restriction, the case is REANALYZING, there is no message and
     no "I sent it", and the history label is shown.
2. Wording in every open state (under review, immediate, WAIT, STOP, waiting):
   - the question, hint and button appear;
   - the old statement and "Nothing has been reported" appear nowhere;
   - "Do not contact this prospect." appears only in STOP;
   - under review carries no "What to do:";
   - viewing records nothing.
3. Reporting while under review works: the note is stored, the history label is shown, and the business still sees
   "under review".
4. A reviewer rejection shows the business no old statement, no "Do not contact", no rejection or opt-out wording, and
   records nothing.

**Mutation check.** With the old `workflowUi.tsx` restored, all four tests fail. With the correction, they pass.

**Local results:**

| Check | Result |
|---|---|
| typecheck | clean |
| unit | 514 passed |
| e2e (build included) | 18 passed |
| live | 115 passed (was 112: 1 replaced, 3 added) |

**Freeze:**
- `held-out.mjs check`: "9 files unchanged";
- functions tree `7b61c6e399ecc7e14f5e20a243ee42996cf1740d`.

## 5. Read-only verification (staging SQL Editor)

```sql
select (select count(*) from public.contact_restrictions r join public.cases c on c.id = r.case_id where c.reference = 'HOSTED-P1-P4-001') as restrictions,
       (select count(*) from public.audit_log a join public.cases c on c.id = a.case_id where c.reference = 'HOSTED-P1-P4-001' and a.action = 'RESTRICTION_ADDED') as restriction_events,
       (select workflow_state from public.cases where reference = 'HOSTED-P1-P4-001') as state;
```

Expected: `0 | 0 | AWAITING_ADMIN_REVIEW`.
