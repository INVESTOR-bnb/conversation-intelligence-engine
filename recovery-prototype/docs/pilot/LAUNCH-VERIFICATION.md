# Launch verification (staging) — 28 Nov 2026

## 1. Reconcile the held reservation (founder, phone; required before any deploy)
The timed-out analysis of case `FILM-DEMO-DAVID-DANIEL-001` (28 Nov 2026, 18:33 UTC) holds USD 0.3849 because its usage
is unknown. `paid-activate` (needed to deploy the timeout fix) refuses while any reservation is held. Release it
**only at the amount Kimi actually billed**, using the database's own audited function `private.ai_reconcile`
(it changes this one ledger row, requires a note, and writes an `AI_SPEND_RECONCILED` audit entry).

1. **Verified billing.** Kimi platform (platform.kimi.ai) → Usage/Billing for the RRE API key. Find usage between
   18:33 and 18:35 UTC on 28 Nov 2026 (19:33–19:35 Lagos). No other RRE analysis ran that day (paid-diagnose), so
   any usage that day is this request. Take a screenshot. If Kimi shows nothing billed, the amount is 0.
   If you cannot see it, **do not reconcile**: the reservation stays held (the safe upper bound).
2. **Supabase → SQL editor** (staging project), read-only check — must return exactly one row, ledger `HELD`:
   ```sql
   select a.id, a.status, a.error, l.status as ledger, l.reserved_usd, l.analyst_dispatched_at
   from public.analyses a
   join private.ai_spend_ledger l on l.analysis_id = a.id
   join public.cases c on c.id = a.case_id
   where c.reference = 'FILM-DEMO-DAVID-DANIEL-001' and l.status = 'HELD';
   ```
3. Reconcile (replace `<id>` with the id from step 2 and `<USD>` with the billed amount, e.g. `0.0512`):
   ```sql
   select private.ai_reconcile('<id>', <USD>,
     'Kimi console: usage 2026-11-28 18:33-18:35 UTC billed USD <USD> (screenshot kept); PROVIDER_TIMEOUT_ANALYST');
   ```
4. Verify: run step 2 again without `and l.status = 'HELD'` — ledger now `RECONCILED`, `actual_usd` = the billed amount.

### 1b. If Kimi's billing is not yet available: record the FULL reservation as an unverified upper bound
Used on 28 Nov 2026: Kimi Billing and Request Details (22–29 Nov, filtered and unfiltered) showed no record; the daily
bill updates the next morning. Recording the full reserved amount releases **no budget** (committed spending is the
same before and after), sets no overrun, changes only this row, and the note and the `AI_SPEND_RECONCILED` audit
entry say **UNVERIFIED UPPER BOUND**. Trade-off: the audited function cannot change the amount afterwards, so the
ledger may overstate this request's cost by up to USD 0.3849; record Kimi's real figure, when it appears, in section 4.

Supabase → SQL editor (staging project), on the phone:
1. Check (read-only) — exactly one row, ledger `HELD`, reserved `0.3849`, and note the total:
   ```sql
   select a.id, l.status as ledger, l.reserved_usd, private.ai_committed_usd() as committed_total
   from public.analyses a
   join private.ai_spend_ledger l on l.analysis_id = a.id
   join public.cases c on c.id = a.case_id
   where c.reference = 'FILM-DEMO-DAVID-DANIEL-001' and l.status = 'HELD';
   ```
2. Record it (the amount is taken from the row itself, so nothing is typed by hand):
   ```sql
   select private.ai_reconcile(l.analysis_id, l.reserved_usd,
     'UNVERIFIED UPPER BOUND - not provider-confirmed: Kimi Billing and Request Details showed no record on 2026-11-28 (daily bill updates next day). Recorded at the full reservation so no budget is released. PROVIDER_TIMEOUT_ANALYST.')
   from private.ai_spend_ledger l
   join public.analyses a on a.id = l.analysis_id
   join public.cases c on c.id = a.case_id
   where c.reference = 'FILM-DEMO-DAVID-DANIEL-001' and l.status = 'HELD';
   ```
3. Verify — ledger `RECONCILED`, `actual_usd` = `0.3849`, the same `committed_total` as in step 1, and the audit entry:
   ```sql
   select l.status, l.actual_usd, l.reconciliation_note, private.ai_committed_usd() as committed_total
   from private.ai_spend_ledger l join public.analyses a on a.id = l.analysis_id join public.cases c on c.id = a.case_id
   where c.reference = 'FILM-DEMO-DAVID-DANIEL-001';
   select at, action, details from public.audit_log where action = 'AI_SPEND_RECONCILED' order by id desc limit 1;
   ```

## 2. Fallback analysis for live demonstrations
Keep **`DASH-PAID-20261109015928`** (synthetic car enquiry; v8.1 prompt; COMPLETE; awaiting founder review; 72 s;
USD 0.0672) **unchanged** as the demo fallback: if a live analysis is slow or fails during a demonstration, open this
case to show a complete report. Do not approve, edit or re-analyse it.

## 3. Three verification conversations (submit each as a synthetic business; analyse each only after approval)
All names, numbers and businesses are invented.

**A — short**
```
[20/11/2026, 09:12] Synthetic Buyer A: Hi, is the 2-bedroom flat in Lekki still available? What is the rent?
[20/11/2026, 09:40] Synthetic Homes: Yes. N3.5m per year, plus agency and legal fees.
[20/11/2026, 09:41] Synthetic Buyer A: Okay. Let me think about it.
```

**B — realistic, medium**
```
[14/11/2026, 10:05] Synthetic Buyer B: Good morning. I saw your 18-seater bus on Jiji. Is it still for sale?
[14/11/2026, 10:20] Synthetic Motors: Good morning. Yes, 2015 model, clean, N24m.
[14/11/2026, 10:22] Synthetic Buyer B: Is the price negotiable? And has it been used for interstate trips?
[14/11/2026, 11:47] Synthetic Motors: Small discount for serious buyers. It was used for school runs only.
[14/11/2026, 11:50] Synthetic Buyer B: Can I bring my mechanic to inspect it?
[14/11/2026, 12:30] Synthetic Motors: Yes, any weekday.
[15/11/2026, 08:10] Synthetic Buyer B: My mechanic is free on Thursday afternoon. What address?
[17/11/2026, 16:02] Synthetic Motors: Sorry for the late reply. Are you still interested?
```

**C — complex**
```
[02/11/2026, 14:00] Synthetic Buyer C: Hello, we are looking at your solar package for our clinic. 10kVA?
[02/11/2026, 14:25] Synthetic Solar: Yes, 10kVA hybrid with 15kWh lithium storage, N9.8m installed.
[02/11/2026, 14:30] Synthetic Buyer C: That is above our budget. Do you offer instalments?
[02/11/2026, 16:10] Synthetic Solar: We can do 50% upfront and the rest in 3 months.
[02/11/2026, 16:15] Synthetic Buyer C: I need to discuss with my partner. She handles finance.
[03/11/2026, 09:00] Synthetic Buyer C: Another company quoted N8.6m for 10kVA. Why is yours higher?
[03/11/2026, 11:30] Synthetic Solar: Our batteries have a 10-year warranty and we include maintenance for 2 years.
[03/11/2026, 11:32] Synthetic Buyer C: Okay. How long does installation take? We cannot close the clinic.
[03/11/2026, 13:45] Synthetic Solar: Two days. We can work on a weekend.
[04/11/2026, 10:10] Synthetic Buyer C: My partner wants to see a site you installed nearby before deciding.
[04/11/2026, 10:12] Synthetic Buyer C: Also, does the warranty cover the inverter?
[06/11/2026, 09:00] Synthetic Solar: Please let us know when you are ready to proceed.
```
For each run record: total seconds and analyst/reviewer seconds (paid-diagnose), actual cost, contract result, and
the founder's judgement of the one move, the prediction, the challenge and the draft.

## 4. Provider billing record (fill in when Kimi shows it)
| Request | Ledger amount | Kimi billed | Checked on |
|---|---|---|---|
| FILM-DEMO-DAVID-DANIEL-001, 2026-11-28 18:33 UTC (timeout) | 0.3849 (unverified upper bound) | | |


## 5. Live founder acceptance record
| Date (UTC) | What | Result |
|---|---|---|
| 29 Nov 2026 | Frontend `4747d8abad7576f012844e8ccd1b26e0142ca455` deployed (run 41, https://github.com/INVESTOR-bnb/conversation-intelligence-engine/actions/runs/46242831914; unit 317, e2e 18 incl. "No console errors", live 101; Cloudflare deployment e10b8677) | Deployed |
| 29 Nov 2026 | Founder opened the existing **VER-B-MEDIUM** (stored rejected analysis, old wording; not re-analysed, nothing released): YELLOW pre-selected; message empty; notice distinguishes draft rejection from prospect rejection; next step no longer instructs permanent abandonment; recommendation reads "Draft withheld" instead of "No contact" | **Accepted — all five criteria passed** (verified personally by the founder) |

Cases: VER-A-SHORT and VER-B-MEDIUM preserved as they are (fallback demonstration case `DASH-PAID-20261109015928` unchanged); Case C pending, not submitted for analysis.
| 29 Nov 2026 | Backend `f7dc70958662567efb043a41eb17eb37fda66e6c` deployed with `paid-function-deploy` (code-only): snapshot 12/12, verification 17/17, `analyze-case` version 36 → 37 (rejected-recommendation wording only) | Deployed (founder-reported) |
| 29 Nov 2026 | Read-only seller-placeholder preflight run by the founder in the Supabase SQL Editor: all four fields 0 incompatible rows | Passed |
| 29 Nov 2026 | Stage 2B-1 seller-placeholder guard (`e73c72d14fc495fbb194e1429e881ed00a248caf`, `stage2b1_deploy.sql`) applied by the founder in the Supabase SQL Editor and verified with `stage2b1_verify.sql` | **Accepted** (founder-reported: applied and verified) |

Infrastructure frozen from 29 Nov 2026: next phase is the Buyer Decision Intelligence evaluation (Case C baseline on the
unchanged live prompts, then the candidate from `BDI-PROMPT-PROPOSAL.md` revision 3), each paid run separately approved.
