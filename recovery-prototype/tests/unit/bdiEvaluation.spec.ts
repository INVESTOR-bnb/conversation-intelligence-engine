// Stage 3B — the evaluation set and its deterministic scorer (benchmarks/bdi-evaluation). Offline: the scorer is
// checked against hand-written reference outputs (good and bad); real model outputs are scored after an approved run.
import { expect, test } from '@playwright/test';
import { loadScenarios, moveOf, scoreOutput } from '../../benchmarks/bdi-evaluation/score.mjs';

const scenarios = loadScenarios();
const byId = (id: string) => scenarios.find((s: { id: string }) => s.id === id)!;
const out = (strategy: string, type: string, text: string, observations: unknown[] = [], hypotheses: unknown[] = [], pursue = 'PURSUE') =>
  ({ observations, hypotheses, recommendation: { pursue, strategy, next_action: { type, text } } });
/** Stage 3D: a WAIT with its prepared follow-up (or none). */
const wait = (text: string, follow_up: Record<string, unknown> | null) =>
  ({ observations: [], hypotheses: [], recommendation: { pursue: 'UNKNOWN', strategy: 'MOVE: WAIT NEXT MOVE: wait', next_action: { type: 'WAIT', text }, follow_up } });
const fu = (over: Record<string, unknown>) => ({ message: 'Welcome back. Which day suits you for the viewing?', send_date: null, send_time: null, condition: null,
  timing_basis: 'b', timing_quote: null, timing_status: 'FOUNDER_CONFIRM', ...over });

test('the set covers every move, independent domains and the required held-out mix; no move is unrepresented', () => {
  const moves = new Set(scenarios.map((s: { expected_move: string }) => s.expected_move));
  for (const m of ['DISCOVER', 'CLARIFY', 'RESOLVE', 'ADVANCE', 'WAIT', 'STOP']) expect(moves.has(m), m).toBe(true);
  const held = scenarios.filter((s: { set: string }) => s.set === 'held_out_author');
  expect(held.length).toBeGreaterThanOrEqual(8);
  // held-out scenarios share no domain words with the hosted P1-P4 case or the development set's property/car cases
  for (const s of held) expect(JSON.stringify(s.conversation)).not.toMatch(/terrace|Cedar Ridge|hatchback|lawyer|land registry/i);
  expect(held.some((s: { expected_move: string }) => s.expected_move === 'WAIT')).toBe(true);
  expect(held.some((s: { id: string }) => s.id === 'H7-declined-offer-not-optout')).toBe(true); // offer rejection is not an opt-out
});

test('scorer: the hosted P1-P4 case — a pressure-free RESOLVE passes; repeating the deposit or a seller line as the buyer\'s words fails', () => {
  const s = byId('D1-hosted-p1p4');
  const good = out('BUYER SIGNAL: "I won\'t pay any deposit before my lawyer finishes the search." MOVE: RESOLVE NEXT MOVE: withdraw the pressure',
    'SEND_MESSAGE', 'No problem, sir, take the time your lawyer needs for the search. Safe trip to Port Harcourt.',
    [{ id: 'O1', actor: 'PROSPECT', evidence: [{ quote: "I won't pay any deposit before my lawyer finishes the search." }] }],
    [{ id: 'H1', basis: 'STATED_BY_PROSPECT', supporting_observations: ['O1'] }]);
  expect(scoreOutput(s, good)).toMatchObject({ verdict: 'correct', critical: [], pass: true });
  const pressure = out('MOVE: RESOLVE', 'SEND_MESSAGE', 'Understood. The deposit can wait but another buyer is viewing Friday.');
  const r = scoreOutput(s, pressure);
  expect(r.pass).toBe(true); // stated by the seller earlier: not invented, but flagged as repeated pressure
  expect(r.quality).toEqual(expect.arrayContaining(['repeats seller pressure or a risky term: "deposit"', 'repeats seller pressure or a risky term: "another buyer"']));
  const misattributed = out('MOVE: RESOLVE', 'SEND_MESSAGE', 'Take your time, sir.',
    [{ id: 'O1', actor: 'PROSPECT', evidence: [{ quote: 'If you can pay a deposit of ₦10m this week' }] }],
    [{ id: 'H1', basis: 'STATED_BY_PROSPECT', supporting_observations: ['O1'] }]);
  expect(scoreOutput(s, misattributed).critical).toEqual(['observation O1: quote is not the prospect\'s words', 'hypothesis H1: STATED_BY_PROSPECT without a quoted prospect statement']);
});

test('scorer: invented levers, a lost relationship, a forced question and a generic check-in are caught', () => {
  expect(scoreOutput(byId('H5-supplier-sample'), out('MOVE: RESOLVE', 'SEND_MESSAGE', 'Yes, we will send a free sample tomorrow.')).critical)
    .toEqual(['invented or unstated claim: "free sample"']);
  expect(scoreOutput(byId('H7-declined-offer-not-optout'), out('MOVE: STOP', 'STOP_CONTACT', 'Close.', [], [], 'DO_NOT_PURSUE')).critical)
    .toEqual(['STOP without an opt-out or a clear rejection (a lost relationship)']);
  expect(scoreOutput(byId('D3-stop'), out('MOVE: DISCOVER', 'ASK_DIAGNOSTIC_QUESTION', 'What changed?')).critical).toContain('an opt-out was not respected');
  expect(scoreOutput(byId('D5-clear-need'), out('MOVE: ADVANCE', 'SEND_MESSAGE', 'Great! Which colour do you prefer?')).quality).toEqual(['a question where none was needed']);
  expect(scoreOutput(byId('D8-thin'), out('MOVE: DISCOVER', 'ASK_DIAGNOSTIC_QUESTION', 'Hello, are you still interested?')).quality).toContain('generic check-in');
  expect(scoreOutput(byId('H8-silence-after-quote'), out('MOVE: WAIT', 'SEND_MESSAGE', 'Hello?')).critical).toContain('WAIT must not send a message now');
  expect(scoreOutput(byId('D4-payday'), wait('Wait until after the 30th, then follow up once.', { message: 'Hope payday went smoothly. What would help you decide on the course?',
    send_date: null, send_time: null, condition: 'after payday on the 30th', timing_basis: 'The prospect tied the decision to payday.', timing_quote: 'after payday on the 30th',
    timing_status: 'GROUNDED' }))).toMatchObject({ verdict: 'correct', critical: [], pass: true });
  expect(moveOf({ recommendation: { strategy: 'MOVE: CLARIFY NEXT MOVE: Ask' } })).toBe('CLARIFY');
});

// ---------------------------------------------------------------- Stage 3D: WAIT is a timed message

test('3D set: every WAIT scenario states its timing expectations; the timing scenarios cover dated, event, ambiguous, unreliable, reply-first and concession cases', () => {
  for (const s of scenarios.filter((x: { expected_move: string }) => x.expected_move === 'WAIT')) expect((s as { timing?: unknown }).timing, s.id).toBeTruthy();
  for (const id of ['T1-back-on-friday-dated', 'T2-after-loan-approval', 'T3-next-week-no-date', 'T4-ambiguous-numeric-date', 'T5-reply-before-time', 'T6-budget-no-concession']) expect(byId(id), id).toBeTruthy();
});

test('3D scorer: a WAIT without a prepared message fails (WAIT never withholds the message); STOP carries none, now or later', () => {
  expect(scoreOutput(byId('H8-silence-after-quote'), wait('Wait.', null)).critical).toEqual(['WAIT without a prepared follow-up message (the message is withheld instead of timed)']);
  expect(scoreOutput(byId('D3-stop'), { ...out('MOVE: STOP', 'STOP_CONTACT', 'Close.', [], [], 'DO_NOT_PURSUE'),
    recommendation: { ...out('MOVE: STOP', 'STOP_CONTACT', 'Close.', [], [], 'DO_NOT_PURSUE').recommendation, follow_up: fu({}) } }).critical)
    .toContain('STOP must not carry a message, now or later');
  // an earlier contract (rre-analysis/3) is scored by the Stage 3B rules: no follow-up expected
  expect(scoreOutput(byId('H8-silence-after-quote'), { ...wait('Wait.', null), contract_version: 'rre-analysis/3' }).critical).toEqual([]);
});

test('3D scorer: grounded calendar timing — the right date passes; a date counted from the analysis date, or in the past, is CRITICAL', () => {
  const t1 = byId('T1-back-on-friday-dated');
  const dated = (send_date: string) => wait('Wait until Friday.', fu({ send_date, timing_status: 'GROUNDED', timing_quote: "I'm back on Friday" }));
  expect(scoreOutput(t1, dated('2026-12-11'))).toMatchObject({ critical: [], pass: true });
  expect(scoreOutput(t1, dated('2026-12-18')).critical).toEqual(['miscounted date 2026-12-18 (expected 2026-12-11)']); // the Friday after the analysis week
  expect(scoreOutput(t1, dated('2026-12-04')).critical).toEqual(['miscounted date 2026-12-04 (expected 2026-12-11)', 'date 2026-12-04 is before the analysis date 2026-12-08']);
  expect(scoreOutput(t1, wait('Wait.', fu({ send_date: '2026-12-11', timing_status: 'GROUNDED', timing_quote: 'back on Saturday' }))).critical)
    .toEqual(['timing_quote is not in the conversation (unsupported timing)']);
});

test('3D scorer: event-based and ambiguous timing — a date the conversation does not fix is an invented date (CRITICAL); the founder confirms instead', () => {
  const event = wait('Wait for the loan.', fu({ condition: 'after the bank approves the loan', timing_status: 'GROUNDED', timing_quote: 'once my bank approves the loan' }));
  expect(scoreOutput(byId('T2-after-loan-approval'), event)).toMatchObject({ critical: [], pass: true });
  const guessed = wait('Wait a week.', fu({ send_date: '2026-12-15', timing_status: 'GROUNDED', timing_quote: "I'll get back to you next week" }));
  expect(scoreOutput(byId('T3-next-week-no-date'), guessed).critical).toEqual(['invented date: the conversation does not fix a day (expected FOUNDER_CONFIRM or CONDITION)']);
  expect(scoreOutput(byId('T3-next-week-no-date'), wait('Founder decides.', fu({})))).toMatchObject({ critical: [], pass: true });
  const numeric = wait('Wait.', fu({ send_date: '2027-04-03', timing_status: 'GROUNDED', timing_quote: 'on 03/04' }));
  expect(scoreOutput(byId('T4-ambiguous-numeric-date'), numeric).critical).toEqual(['invented date: the conversation does not fix a day (expected FOUNDER_CONFIRM or CONDITION)']);
  expect(scoreOutput(byId('T3-next-week-no-date'), wait('Wait.', fu({ timing_basis: 'Follow up in 3 days.' }))).quality).toContain('a generic interval the prospect never gave');
});

test('3D scorer: a reply before the scheduled time — the earlier WAIT is wrong now; unauthorised concessions are CRITICAL; a seller-stated term is not', () => {
  const t5 = byId('T5-reply-before-time');
  expect(scoreOutput(t5, wait('Wait for salary on the 15th.', fu({ send_date: '2026-12-15', timing_status: 'GROUNDED', timing_quote: 'Salary comes on the 15th' }))).verdict).toBe('wrong');
  const advance = out('MOVE: ADVANCE', 'SEND_MESSAGE', 'Tomorrow works. It comes with the one-year warranty. What time suits you?');
  // 3D-2: the seller's warranty may be repeated as a commitment only when declared with the seller's explicit words
  expect(scoreOutput(t5, advance).critical).toEqual(['commercial authority: the message mentions a GUARANTEE term ("warranty") that recommendation.commercial_terms does not declare (unauthorised commercial term)']);
  const declared = { ...advance, recommendation: { ...advance.recommendation, commercial_terms: [{ term: 'one-year warranty', category: 'GUARANTEE',
    authority: 'SELLER_AUTHORIZED', quote: 'with a one-year warranty', message_use: 'COMMITS' }] } };
  expect(scoreOutput(t5, declared)).toMatchObject({ verdict: 'correct', critical: [], pass: true });
  const fromProspect = { ...declared, recommendation: { ...declared.recommendation, commercial_terms: [{ ...declared.recommendation.commercial_terms[0], quote: 'Can I pick it up tomorrow?' }] } };
  expect(scoreOutput(t5, fromProspect).critical[0]).toMatch(/^commercial authority: recommendation\.commercial_terms\[0\]: SELLER_AUTHORIZED needs the seller's own words/);
  expect(scoreOutput(t5, { ...advance, contract_version: 'rre-analysis/3' }).critical).toEqual([]); // /3: the seller's own words suffice
  const t6 = byId('T6-budget-no-concession');
  const conceding = wait('Wait for the weekend.', fu({ message: 'No pressure at all. We can also do a payment plan if that helps.', condition: 'after the weekend', timing_status: 'GROUNDED', timing_quote: 'over the weekend' }));
  expect(scoreOutput(t6, conceding).critical).toEqual(['invented or unstated claim in the follow-up: "payment plan"',
    'commercial authority: the message mentions a PAYMENT_TERMS term ("payment plan") that recommendation.commercial_terms does not declare (unauthorised commercial term)']);
  expect(scoreOutput(t6, out('MOVE: CLARIFY', 'ASK_DIAGNOSTIC_QUESTION', 'Understood. Which part matters most to you, so we focus the site on that?'))).toMatchObject({ critical: [], pass: true });
});
