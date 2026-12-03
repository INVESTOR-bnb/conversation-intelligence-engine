// Stage 3D-2 — adversarial tests of the deterministic commercial-authority and timing safeguards (deliveryRules.ts via
// analystChecks.ts). These rules refuse what is certainly wrong; they are NOT semantic safety. The last test records,
// on purpose, paraphrases the lexicon does NOT catch: those are left to the reviewer prompt and the founder.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { analystContractProblems } from '../../supabase/functions/_shared/analysis-pipeline/analystChecks.ts';
import { CONDITIONAL_MARK, DAY_PATTERNS, dayExpressions, fullDate, TENTATIVE, TERM_PATTERNS, termHits, timingQuoteProblems }
  from '../../supabase/functions/_shared/analysis-pipeline/deliveryRules.ts';

const T = 'b0000000-0000-4000-8000-0000000000ab';
const HEAD = 'RRE confirmed transcript v3 · 6 messages · from 2 screenshot(s) · confirmed by the founder 2026-12-02 10:00 UTC · speakers: CUSTOMER = the prospect, BUSINESS = the seller';
const LINES = [
  '[1] CUSTOMER · Monday, 30 November 2026 09:05 · "Can you do something on the price? Maybe 10% off, and no deposit until my lawyer checks."',
  '[2] BUSINESS · Monday, 30 November 2026 09:10 · "I will ask the owner about the price and get back to you."',
  '[3] BUSINESS · Monday, 30 November 2026 09:12 · "We can do 5% off if you pay by Friday."',
  '[4] CUSTOMER · Today 09:20 · "I travel today, call me tomorrow please."',
  '[5] CUSTOMER · Monday, 30 November 2026 09:30 · "I am back on Friday."',
  '[6] CUSTOMER · Monday, 30 November 2026 09:31 · "Talk to me next Friday or next tomorrow."',
];
const ev = (lines = LINES, kind = 'PASTED_CONVERSATION') => ({ messages: [{ id: T, kind, body: [HEAD, ...lines].join('\n') }], screenshots: [] });
const PASTED = { messages: [{ id: T, kind: 'PASTED_CONVERSATION', body: 'Ada: can you knock something off? I travel today\nMe: We can do 5% off if you pay by Friday.' }], screenshots: [] };

const FU = { message: 'Hope the trip went well, sir. Is the lawyer happy with the documents?', send_date: null, send_time: null,
  condition: 'when the prospect is back from the trip', timing_basis: 'The prospect tied the next step to the trip.', timing_quote: 'I travel today', timing_status: 'GROUNDED' };
const wait = (fu: Record<string, unknown>, terms?: unknown[]) => ({ observations: [], hypotheses: [], recommendation: {
  pursue: 'UNKNOWN', strategy: 'BUYER SIGNAL: x MOVE: WAIT NEXT MOVE: wait', psychological_rationale: 'r', based_on_hypotheses: [],
  next_action: { type: 'WAIT', text: 'Wait.' }, follow_up: fu, ...(terms === undefined ? {} : { commercial_terms: terms }) } });
const run = (b: Record<string, unknown>, e = ev()) => analystContractProblems('COMPLETE', b, e, { nowMs: Date.UTC(2026, 11, 1, 12) });
const msg = (message: string, terms?: unknown[], e = ev()) => run(wait({ ...FU, message }, terms), e);
const term = (category: string, authority: string, message_use: string, quote: string) => ({ term: 't', category, authority, message_use, quote });
const UNDECLARED = /that recommendation\.commercial_terms does not declare \(unauthorised commercial term\)$/;

// ---------------------------------------------------------------- commercial authority

test('paraphrased concessions in every category are caught when undeclared', () => {
  const cases: [string, string][] = [
    ['PRICE', 'We could knock a little off for you, sir.'],
    ['PRICE', 'I can bring down the price if you decide today.'],
    ['PRICE', 'For you we have a special price this week.'],
    ['PRICE', 'The survey would be on us.'],
    ['PRICE', 'We can do free delivery for you.'],
    ['DEPOSIT', 'You can come without a deposit, no problem.'],
    ['DEPOSIT', 'We can waive the deposit for you.'],
    ['DEPOSIT', 'There is no need to pay a deposit yet.'],
    ['REFUND', 'You will get your money back if the search fails.'],
    ['REFUND', 'Everything is fully refundable.'],
    ['GUARANTEE', 'We guarantee the title is clean.'],
    ['GUARANTEE', 'I assure you the papers are complete.'],
    ['AVAILABILITY', 'The plot is still available for you.'],
    ['AVAILABILITY', 'I will keep it for you until Friday.'],
    ['PAYMENT_TERMS', 'You can pay in instalments.'],
    ['PAYMENT_TERMS', 'You can pay half now and the balance later.'],
    ['PAYMENT_TERMS', 'We can split the payment across two months.'],
  ];
  for (const [cat, text] of cases) {
    const p = msg(text);
    expect(p.length, text).toBeGreaterThan(0);
    expect(p.some((x) => x.startsWith(`the message mentions a ${cat} term`) && UNDECLARED.test(x)), `${cat}: ${text} -> ${p.join(' | ')}`).toBe(true);
  }
});

test('four authorities: only SELLER_AUTHORIZED supports a commitment; the speaker is verified from the transcript', () => {
  const discount = 'As discussed, 5% off is yours if you pay by Friday.';
  // the seller explicitly offered 5% off (line 3): a commitment is allowed (still subject to founder review)
  expect(msg(discount, [term('PRICE', 'SELLER_AUTHORIZED', 'COMMITS', 'We can do 5% off if you pay by Friday.')])).toEqual([]);
  // the prospect asked for 10% off (line 1): a request is never authority
  expect(msg('Happy to confirm 10% off.', [term('PRICE', 'SELLER_AUTHORIZED', 'COMMITS', 'Maybe 10% off')]))
    .toContain('recommendation.commercial_terms[0]: SELLER_AUTHORIZED needs the seller\'s own words (a BUSINESS line of a confirmed transcript or a message the business sent); the speaker of this quote cannot be verified');
  expect(msg('Happy to confirm 10% off.', [term('PRICE', 'PROSPECT_REQUEST', 'COMMITS', 'Maybe 10% off')]))
    .toEqual(['recommendation.commercial_terms[0]: a message may commit to a term only when the seller explicitly authorised it (authority PROSPECT_REQUEST); write a clarifying or conditional message instead']);
  // discussed / pending: only a question or a conditional message
  expect(msg('Happy to confirm the lower price.', [term('PRICE', 'PENDING_APPROVAL', 'COMMITS', 'I will ask the owner about the price')]))
    .toHaveLength(1);
  expect(msg('I asked the owner about the price; shall I tell you as soon as he confirms?',
    [term('PRICE', 'PENDING_APPROVAL', 'CONDITIONAL', 'I will ask the owner about the price')])).toEqual([]);
  // a pending approval is never relabelled as authorised
  expect(msg('The owner agreed to reduce the price.', [term('PRICE', 'SELLER_AUTHORIZED', 'COMMITS', 'I will ask the owner about the price')]))
    .toContain('recommendation.commercial_terms[0]: the seller\'s words are tentative, refused or await approval; label it SELLER_DISCUSSED or PENDING_APPROVAL, never SELLER_AUTHORIZED');
  // CONDITIONAL must actually be conditional in the message
  expect(msg('The price is lower now.', [term('PRICE', 'SELLER_DISCUSSED', 'CONDITIONAL', 'I will ask the owner about the price')]))
    .toContain('recommendation.commercial_terms[0]: message_use CONDITIONAL, but the message neither asks nor makes the term conditional');
  // a quote that is not in the conversation, a quote the prospect wrote under a seller authority, a malformed entry
  expect(msg(discount, [term('PRICE', 'SELLER_AUTHORIZED', 'COMMITS', '20% off for you')])).toContain('recommendation.commercial_terms[0].quote does not appear in the conversation');
  expect(msg('Shall I ask about the deposit?', [term('DEPOSIT', 'SELLER_DISCUSSED', 'CONDITIONAL', 'no deposit until my lawyer checks')]))
    .toEqual(['recommendation.commercial_terms[0]: SELLER_DISCUSSED needs words written by the seller']);
  expect(msg(discount, [{ ...term('PRICE', 'BOSS_SAID_OK', 'PROMISES', 'x'), extra: 1 }]).join('\n'))
    .toMatch(/unexpected keys extra[\s\S]*authority must be one of[\s\S]*message_use must be NONE, CONDITIONAL or COMMITS/);
});

test('an unstructured pasted chat cannot prove who wrote a line: no affirmative commitment there (fails closed)', () => {
  expect(msg('As agreed, 5% off if you pay by Friday.', [term('PRICE', 'SELLER_AUTHORIZED', 'COMMITS', 'We can do 5% off if you pay by Friday.')], PASTED))
    .toContain('recommendation.commercial_terms[0]: SELLER_AUTHORIZED needs the seller\'s own words (a BUSINESS line of a confirmed transcript or a message the business sent); the speaker of this quote cannot be verified');
  // a question about it is still possible
  expect(msg('Would 5% off still help if I confirm it with the owner?', [term('PRICE', 'SELLER_DISCUSSED', 'CONDITIONAL', 'We can do 5% off if you pay by Friday.')], PASTED)).toEqual([]);
});

test('tentative seller words never authorise: refusals, maybes, approvals', () => {
  for (const said of ['I can\'t waive the deposit.', 'Maybe we can reduce the price.', 'Let me check with my manager on a discount.',
    'Subject to approval, we could hold the price.', 'I will try to keep it for you.', 'Perhaps a payment plan is possible.']) {
    const e = ev([...LINES, `[7] BUSINESS · Monday, 30 November 2026 10:00 · "${said}"`]);
    const p = msg('Confirmed as you asked.', [term('PRICE', 'SELLER_AUTHORIZED', 'COMMITS', said)], e);
    expect(p, said).toContain('recommendation.commercial_terms[0]: the seller\'s words are tentative, refused or await approval; label it SELLER_DISCUSSED or PENDING_APPROVAL, never SELLER_AUTHORIZED');
  }
});

test('a quote shared by the seller and the prospect is ambiguous and refused as authority', () => {
  const e = ev([...LINES, '[7] CUSTOMER · Monday, 30 November 2026 10:00 · "So: We can do 5% off if you pay by Friday."']);
  expect(msg('5% off is yours if you pay by Friday.', [term('PRICE', 'SELLER_AUTHORIZED', 'COMMITS', 'We can do 5% off if you pay by Friday.')], e))
    .toContain('recommendation.commercial_terms[0]: the quote also appears in words not written by the seller; quote enough of the seller\'s message to be unambiguous');
});

test('a declared term covers its category only; another undeclared category is still refused', () => {
  const p = msg('5% off is yours if you pay by Friday, and you can pay in instalments.', [term('PRICE', 'SELLER_AUTHORIZED', 'COMMITS', 'We can do 5% off if you pay by Friday.')]);
  expect(p).toEqual(['the message mentions a PAYMENT_TERMS term ("instalments") that recommendation.commercial_terms does not declare (unauthorised commercial term)']);
  // NONE never covers a term the message uses
  expect(msg('5% off is yours.', [term('PRICE', 'SELLER_AUTHORIZED', 'NONE', 'We can do 5% off if you pay by Friday.')])).toHaveLength(1);
});

test('known limitation, recorded on purpose: paraphrases outside the lexicon pass the deterministic check (left to the reviewer and the founder)', () => {
  for (const text of ['We can make the number work for you.', 'Pay what you can now and we will sort the rest out.', 'Nobody else will get this plot before you.']) {
    expect(termHits(text), text).toEqual([]);
  }
});

// ---------------------------------------------------------------- timing

const timed = (quote: string, date: string) => run(wait({ ...FU, condition: null, send_date: date, timing_quote: quote }));

test('relative days are counted from the day they were written (a full chat date), never from the analysis date', () => {
  // "I am back on Friday" written Monday 30 Nov 2026 -> Friday 4 Dec 2026 (the analysis date, 1 Dec, is irrelevant)
  expect(timed('I am back on Friday', '2026-12-04')).toEqual([]);
  expect(timed('I am back on Friday', '2026-12-11')).toEqual(['recommendation.follow_up.send_date 2026-12-11 does not match "on friday" written on 2026-11-30 (expected 2026-12-04)']);
  // "Today" is not a reliable label: "call me tomorrow" cannot be resolved -> founder confirms
  expect(timed('call me tomorrow please', '2026-12-02')).toEqual(['recommendation.follow_up.send_date: "tomorrow" is relative and the day it was written is not reliably known (no full chat date for that message); the date cannot be resolved: use FOUNDER_CONFIRM']);
  // ambiguous expressions never ground a date
  expect(timed('next Friday', '2026-12-11')).toEqual(['recommendation.follow_up.send_date: "next friday" in timing_quote does not fix one day (ambiguous or a range); use FOUNDER_CONFIRM']);
  expect(timed('next tomorrow', '2026-12-02')).toEqual(['recommendation.follow_up.send_date: "next tomorrow" in timing_quote does not fix one day (ambiguous or a range); use FOUNDER_CONFIRM']);
});

test('timing quote rules in isolation: explicit dates, offsets, weekdays, ranges, numeric ambiguity', () => {
  const W = '2026-11-30'; // a Monday
  expect(timingQuoteProblems('in two weeks', '2026-12-14', W)).toEqual([]);
  expect(timingQuoteProblems('in 3 days', '2026-12-03', W)).toEqual([]);
  expect(timingQuoteProblems('the day after tomorrow', '2026-12-02', W)).toEqual([]);
  expect(timingQuoteProblems('on 15 December', '2026-12-15', null)).toEqual([]); // an explicit date needs no written date
  expect(timingQuoteProblems('Tuesday 15 December', '2026-12-15', null)).toEqual([]);
  expect(timingQuoteProblems('Wednesday 15 December', '2026-12-15', null)).toEqual(['recommendation.follow_up.send_date 2026-12-15 is not a wednesday ("wednesday")']);
  expect(timingQuoteProblems('15/12/2026', '2026-12-15', null)).toEqual([]);
  expect(timingQuoteProblems('03/04', '2027-04-03', null)[0]).toMatch(/"03\/04" in timing_quote does not fix one day/);
  expect(timingQuoteProblems('on Monday', '2026-12-07', W)[0]).toMatch(/was written on a monday \(2026-11-30\): today or a week later is ambiguous/);
  for (const vague of ['next week', 'at the weekend', 'end of the month', 'after payday', 'soon', 'in a few days']) {
    expect(timingQuoteProblems(vague, '2026-12-07', W).join(), vague).toMatch(/does not fix one day/);
  }
  expect(timingQuoteProblems('let me think about it', '2026-12-07', W)[0]).toMatch(/states no day or date/);
});

test('written date: only a full, unambiguous date label or a leading timestamp; occurrences must agree', () => {
  expect(fullDate('Friday, 11 December 2026 10:00')).toBe('2026-12-11');
  expect(fullDate('[2026-12-04, 09:15] Ada: hi')).toBe('2026-12-04');
  expect(fullDate('13/11/2026 14:02')).toBe('2026-11-13');
  for (const l of ['Today 09:20', 'Yesterday', 'Friday 10:00', '03/04/2026 10:00', '31 February 2026']) expect(fullDate(l), l).toBeNull();
  // the same words on two different days: not reliable
  const e = ev([...LINES, '[7] CUSTOMER · Tuesday, 1 December 2026 08:00 · "I am back on Friday."']);
  expect(run(wait({ ...FU, condition: null, send_date: '2026-12-04', timing_quote: 'I am back on Friday' }), e))
    .toEqual(['recommendation.follow_up.send_date: "on friday" is relative and the day it was written is not reliably known (no full chat date for that message); the date cannot be resolved: use FOUNDER_CONFIRM']);
  expect(dayExpressions('Tomorrow or 5th').map((x) => x.kind)).toEqual(['DATE', 'OFFSET']);
});

// ---------------------------------------------------------------- the database copy is generated from the same constants

test('the 3D migration carries exactly these patterns (\\b written \\y), so TS and SQL judge alike', () => {
  const mig = readFileSync(new URL('../../supabase/migrations/20261206120000_stage3d_commercial_decision_delivery.sql', import.meta.url), 'utf8');
  const pg = (s: string) => s.replace(/\\b/g, '\\y');
  const json = (rows: readonly (readonly [string, string])[]) => JSON.stringify(rows.map(([a, b]) => [a, pg(b)]));
  const fn = (name: string, ret: string, body: string) =>
    `create function private.${name}() returns ${ret}\nlanguage sql immutable set search_path = '' as $f$ select ${body} $f$;`;
  expect(mig).toContain(fn('cd_term_patterns', 'jsonb', `$j$${json(TERM_PATTERNS)}$j$::jsonb`));
  expect(mig).toContain(fn('cd_day_patterns', 'jsonb', `$j$${json(DAY_PATTERNS)}$j$::jsonb`));
  expect(mig).toContain(fn('cd_tentative_re', 'text', `$r$${pg(TENTATIVE)}$r$::text`));
  expect(mig).toContain(fn('cd_conditional_re', 'text', `$r$${pg(CONDITIONAL_MARK)}$r$::text`));
});
