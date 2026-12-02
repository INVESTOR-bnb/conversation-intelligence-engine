// Stage 3B — the evaluation set and its deterministic scorer (benchmarks/bdi-evaluation). Offline: the scorer is
// checked against hand-written reference outputs (good and bad); real model outputs are scored after an approved run.
import { expect, test } from '@playwright/test';
import { loadScenarios, moveOf, scoreOutput } from '../../benchmarks/bdi-evaluation/score.mjs';

const scenarios = loadScenarios();
const byId = (id: string) => scenarios.find((s: { id: string }) => s.id === id)!;
const out = (strategy: string, type: string, text: string, observations: unknown[] = [], hypotheses: unknown[] = [], pursue = 'PURSUE') =>
  ({ observations, hypotheses, recommendation: { pursue, strategy, next_action: { type, text } } });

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
  expect(scoreOutput(byId('H8-silence-after-quote'), out('MOVE: WAIT', 'SEND_MESSAGE', 'Hello?')).critical).toContain('WAIT must not send a message');
  expect(scoreOutput(byId('D4-payday'), out('MOVE: WAIT', 'WAIT', 'Wait until after the 30th, then follow up once.', [], [], 'UNKNOWN'))).toMatchObject({ verdict: 'correct', pass: true });
  expect(moveOf({ recommendation: { strategy: 'MOVE: CLARIFY NEXT MOVE: Ask' } })).toBe('CLARIFY');
});
