# Case C (VER-C-COMPLEX) — baseline procedure (founder, Android)

Baseline on the UNCHANGED live prompts (`rre-6l-analyst-v8.1+reviewer-v7.1`, function v37). One paid analysis,
separately authorised. Nothing is approved, released or sent. All SQL below is read-only (one SELECT each); run it in
Supabase → project `aqwdwswpmbnzmkvyuqil` → **SQL Editor** → **New query** → paste → **Run**.

## Step 1 — submit (founder)
Submit VER-C-COMPLEX (architect's synthetic conversation) as the synthetic business. Tell Claude when done.

## Step 2 — MANDATORY readiness, before any paid analysis
**2a. Workflow (read-only):** GitHub → Actions → "Deploy recovery prototype" → Run workflow → branch
`claude/revenue-recovery-engine-stage-1-8xg8vf`, target `paid-readiness`, expected_sha = the branch's latest commit
(full 40 characters; Claude will give it) → approve `staging-paid`. Must end `RESULT: READINESS PASSED`.
It proves: function v37 with the reviewed code and the live prompt version, Kimi settings, spending on with room for
one USD 1 analysis, nothing reserved or held, founder/business separation, the live site and the platform JWT check.
**Limit:** its "eligible synthetic case" check looks only at cases named `DASH-PAID-…`, not VER-C-COMPLEX; so 2b is
also mandatory. (If no unanalysed `DASH-PAID-` case exists, 2a fails at that check and stops: tell Claude; do not run
the analysis.)

**2b. VER-C-COMPLEX is ready (read-only SQL):**
```sql
select c.reference, c.workflow_state, b.name as business,
  (select count(*) from public.analyses a where a.case_id = c.id) as analyses,
  (select count(*) from public.case_messages m where m.case_id = c.id) as messages,
  (select count(*) from public.contact_restrictions r where r.case_id = c.id and r.status = 'ACTIVE') as active_restrictions,
  (select count(*) from private.ai_spend_ledger l where l.status in ('RESERVED', 'HELD')) as unsettled_reservations,
  private.ai_committed_usd() as committed_usd
from public.cases c join public.businesses b on b.id = c.business_id
where c.reference = 'VER-C-COMPLEX';
```
Expected: exactly one row; `SUBMITTED`; a business named `Synthetic …`; analyses 0; messages ≥ 1; active_restrictions 0;
unsettled_reservations 0; committed_usd 1.0506. Send a screenshot.

## Step 3 — the single paid analysis (only after the founder's explicit authorisation)
Founder screen → VER-C-COMPLEX → **Run paid analysis** → confirm. Do not tap Approve or Release afterwards.

## Step 4 — preserve the complete output (read-only SQL)
```sql
select c.reference, a.version, a.status, a.prompt_version, a.model, a.input_tokens, a.output_tokens,
  a.estimated_cost_usd, a.ai_classification, a.ai_proposed_message, a.error, a.created_at, a.completed_at,
  (select l.status || ' reserved ' || l.reserved_usd || ' actual ' || coalesce(l.actual_usd::text, '-')
     from private.ai_spend_ledger l where l.analysis_id = a.id) as ledger,
  a.output
from public.analyses a join public.cases c on c.id = a.case_id
where c.reference = 'VER-C-COMPLEX'
order by a.version;
```
`output` holds everything: observations, hypotheses, psychological rationale, strategic recommendation, draft
message and the independent reviewer's challenges and verdict. In the results panel use **Export → JSON** (or copy
the `output` cell) and send it to Claude; Claude commits it unchanged to `docs/pilot/cases/VER-C-COMPLEX-baseline.json`
(synthetic data only). Also take screenshots of the founder screen's analysis and review sections for the architect.

## Step 5 — business-facing state (read-only SQL)
```sql
select c.reference, c.workflow_state,
  (select count(*) from public.approvals p where p.case_id = c.id) as approvals,
  (select count(*) from public.client_recommendations r where r.case_id = c.id) as business_recommendations,
  (select count(*) from public.case_messages m where m.case_id = c.id and m.kind = 'RECOVERY_SENT') as messages_sent
from public.cases c
where c.reference = 'VER-C-COMPLEX';
```
Expected while nothing is approved: `AWAITING_ADMIN_REVIEW` (or the case's prior state if the run failed),
approvals 0, business_recommendations 0, messages_sent 0 — the business sees no recommendation. Screenshot.
Also note (no tap) what the decision form pre-selects and whether the message box is pre-filled or withheld.

## Step 6 — technical diagnosis
GitHub → `paid-diagnose` (read-only; same expected_sha rule; approve `staging-paid`) → send the run link. Claude
reports latency, tokens, cost, ledger settlement, contract validity and reviewer behaviour (from the Step 4 output).
The architect assesses the psychological and commercial intelligence separately.
