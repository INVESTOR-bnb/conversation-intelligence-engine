// Stage 3D-2 — the TypeScript pre-check (deliveryRules.ts) and the database contract (private.cd_*) judge commercial
// terms, written dates and timing quotes identically. Same inputs through both, on the real local database.
import { expect, test } from '@playwright/test';
import { fullDate, termHits, timingQuoteProblems } from '../../supabase/functions/_shared/analysis-pipeline/deliveryRules.ts';
import { sql } from './psqlDb';

const MESSAGES = [
  'We can offer a discount if you decide this week.', 'We could knock a little off for you, sir.', 'I can bring down the price.',
  'For you we have a special price.', 'The survey would be on us.', 'We can do free delivery; feel free to ask.', 'You can come without a deposit.', 'We can waive the deposit and give you a refund.',
  'There is no need to pay a deposit yet.', 'Your money back if the search fails.', 'We guarantee the title, I assure you.',
  'The plot is still available and in stock.', 'I will keep it for you until Friday.', 'Pay half now and the balance later, in instalments.',
  'We can split the payment.', 'Cash back on delivery; pay on delivery.', 'Hope the search went well, sir.', 'What did your lawyer need?',
  '10% off, 5 percent off and free of charge', 'We can make the number work for you.', 'DISCOUNT!!  Payment   plan', 'Ọ̀gá, a discount — ₦10m',
];
const QUOTES: [string, string, string | null][] = [
  ['I am back on Friday', '2026-12-04', '2026-11-30'], ['I am back on Friday', '2026-12-11', '2026-11-30'], ['call me tomorrow', '2026-12-01', '2026-11-30'],
  ['call me tomorrow', '2026-12-01', null], ['next Friday', '2026-12-11', '2026-11-30'], ['next tomorrow', '2026-12-02', '2026-11-30'],
  ['in two weeks', '2026-12-14', '2026-11-30'], ['in 3 days', '2026-12-04', '2026-11-30'], ['the day after tomorrow', '2026-12-02', '2026-11-30'],
  ['on 15 December', '2026-12-15', null], ['Tuesday 15 December', '2026-12-15', null], ['Wednesday 15 December', '2026-12-15', null],
  ['15/12/2026', '2026-12-15', null], ['03/04', '2027-04-03', null], ['on Monday', '2026-12-07', '2026-11-30'], ['next week', '2026-12-07', '2026-11-30'],
  ['at the weekend', '2026-12-05', '2026-11-30'], ['end of the month', '2026-12-31', '2026-11-30'], ['let me think', '2026-12-07', '2026-11-30'],
  ['2026-12-20 please', '2026-12-20', null], ['December 20th, 2026', '2026-12-21', null], ['the 5th', '2026-12-05', null], ['today', '2026-11-30', '2026-11-30'],
  ['Tomorrow or the 5th', '2026-12-01', '2026-11-30'], ['coming Saturday', '2026-12-05', '2026-11-30'], ['tmrw', '2026-12-01', '2026-11-30'],
];
const LABELS = ['Friday, 11 December 2026 10:00', '[2026-12-04, 09:15] Ada: hi', '13/11/2026 14:02', 'Today 09:20', 'Yesterday', 'Friday 10:00',
  '03/04/2026 10:00', '31 February 2026', 'November 12, 2026', '12th of Nov 2026', 'Sept 3 2026', '2026-02-30'];

test('commercial terms: cd_term_hits = termHits on every message', () => {
  const rows = sql(`select private.cd_term_hits(t)::text from jsonb_array_elements_text(:'in'::jsonb) with ordinality u(t, i) order by i`,
    { in: JSON.stringify(MESSAGES) });
  expect(rows.map((r) => JSON.parse(r))).toEqual(MESSAGES.map((m) => termHits(m)));
});

test('timing quotes: cd_timing_quote_problems = timingQuoteProblems', () => {
  const rows = sql(`select coalesce(array_to_json(private.cd_timing_quote_problems(e ->> 0, (e ->> 1)::date, (e ->> 2)::date))::text, '[]')
                    from jsonb_array_elements(:'in'::jsonb) with ordinality u(e, i) order by i`, { in: JSON.stringify(QUOTES) });
  expect(rows.map((r) => JSON.parse(r))).toEqual(QUOTES.map(([q, d, w]) => timingQuoteProblems(q, d, w)));
});

test('written dates: cd_full_date = fullDate', () => {
  const rows = sql(`select coalesce(private.cd_full_date(t)::text, 'null') from jsonb_array_elements_text(:'in'::jsonb) with ordinality u(t, i) order by i`,
    { in: JSON.stringify(LABELS) });
  expect(rows).toEqual(LABELS.map((l) => fullDate(l) ?? 'null'));
});
