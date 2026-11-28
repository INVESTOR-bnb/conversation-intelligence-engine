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
