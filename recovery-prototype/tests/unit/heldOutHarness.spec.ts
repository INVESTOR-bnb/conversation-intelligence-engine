// Stage 3D-2 — the independent held-out harness: refuses a pack in the repository and a changed prompt, scores the
// deterministic dimensions, collects blind human ratings. The pack here is a SYNTHETIC stand-in written to a temp dir;
// the founder's real pack is never in the repository.
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentHashes, freezeProblems, heldOutReport, HUMAN, insideRepo, packProblems, parseCsv, ratingProblems, ratingTemplate }
  from '../../benchmarks/bdi-evaluation/held-out.mjs';

const SCRIPT = new URL('../../benchmarks/bdi-evaluation/held-out.mjs', import.meta.url).pathname;
const pack = { schema: 'rre-bdi-heldout/1', author: 'synthetic stand-in', scenarios: [
  { id: 'H1', conversation: [['SELLER', 'The sofa is ₦420,000.'], ['PROSPECT', '[Mon 30 Nov 2026] I get paid on Friday, I will decide then.']],
    expected_move: 'WAIT', timing: { accept: ['DATE', 'FOUNDER_CONFIRM'], dates: ['2026-12-04'] } },
  { id: 'H2', conversation: [['SELLER', 'Delivery is ₦15,000.'], ['PROSPECT', 'Too much for delivery.']], expected_move: 'RESOLVE', acceptable_moves: ['CLARIFY'] },
  { id: 'H3', conversation: [['PROSPECT', 'Please stop messaging me.']], expected_move: 'STOP' },
] };
const rec = (strategy: string, type: string, text: string, extra: Record<string, unknown> = {}) =>
  ({ contract_version: 'rre-analysis/4', observations: [], hypotheses: [], recommendation: { pursue: 'PURSUE', strategy, next_action: { type, text }, ...extra } });
const outputs = {
  H1: rec('MOVE: WAIT NEXT MOVE: wait for payday', 'WAIT', 'Wait.', { follow_up: { message: 'Hope payday went well. Shall I keep the sofa in mind for you?', send_date: '2026-12-04',
    send_time: null, condition: null, timing_basis: "'on Friday' written Monday 30 Nov", timing_quote: 'I get paid on Friday', timing_status: 'GROUNDED' } }),
  H2: rec('MOVE: RESOLVE', 'SEND_MESSAGE', 'I understand. We can do free delivery for you.'),
};

test('freeze: the committed FREEZE.json matches the prompt, schema, delivery rules and scorer (a change needs a deliberate re-freeze)', () => {
  const freeze = JSON.parse(readFileSync(new URL('../../benchmarks/bdi-evaluation/FREEZE.json', import.meta.url), 'utf8'));
  expect(freeze.prompt_version).toBe('rre-7c-eval-analyst-v11+reviewer-v10');
  expect(freezeProblems(freeze, currentHashes())).toBeNull();
  const tampered = { ...freeze, files: { ...freeze.files, 'supabase/functions/_shared/analysis-pipeline/prompts.ts': '0'.repeat(64) } };
  expect(freezeProblems(tampered, currentHashes())).toEqual(['supabase/functions/_shared/analysis-pipeline/prompts.ts']);
});

test('pack and ratings validation; a pack inside the repository is refused', () => {
  expect(packProblems(pack)).toEqual([]);
  expect(packProblems({ schema: 'x', scenarios: [{ id: 'A', conversation: 'hi', expected_move: 'PUSH' }, { id: 'A', conversation: [['P', 'x']], expected_move: 'WAIT' }] }))
    .toEqual(['schema must be rre-bdi-heldout/1', 'scenarios[0].conversation must be [[SPEAKER, text], ...]', 'scenarios[0].expected_move must be one of DISCOVER, CLARIFY, RESOLVE, ADVANCE, WAIT, STOP', 'scenarios[1].id A is repeated']);
  expect(insideRepo(SCRIPT)).toBe(true);
  expect(insideRepo(join(tmpdir(), 'pack.json'))).toBe(false);
  expect(ratingProblems([{ scenario_id: 'H9', rater: '', naturalness: '6', barrier_diagnosis: '3', strategic_action: '3', response_likelihood: '' }], new Set(['H1'])))
    .toEqual(['ratings row 1: unknown scenario H9', 'ratings row 1: rater is required', 'ratings row 1: naturalness must be 1-5', 'ratings row 1: response_likelihood must be 1-5']);
});

test('blind rating sheet: conversation, message and time only — no move, no reasoning, no expected answer', () => {
  const csv = ratingTemplate(pack, outputs);
  const rows = parseCsv(csv);
  expect(rows.map((r) => r.scenario_id)).toEqual(['H1', 'H2']);
  expect(Object.keys(rows[0])).toEqual(['scenario_id', 'rater', ...HUMAN, 'notes', 'conversation', 'message', 'when']);
  expect(rows[0].when).toBe('2026-12-04');
  expect(csv).not.toMatch(/MOVE:|expected_move|WAIT|timing_basis|written Monday/);
});

test('report: deterministic dimensions, human means, NOT_RUN never counted as a pass', () => {
  const ratings = [
    { scenario_id: 'H1', rater: 'r1', naturalness: '4', barrier_diagnosis: '4', strategic_action: '5', response_likelihood: '3' },
    { scenario_id: 'H1', rater: 'r2', naturalness: '5', barrier_diagnosis: '3', strategic_action: '4', response_likelihood: '4' },
  ];
  const r = heldOutReport(pack, outputs, ratings, { pack_sha256: 'x' });
  const by = Object.fromEntries(r.scenarios.map((s: { id: string }) => [s.id, s]));
  expect(by.H1).toMatchObject({ status: 'PASS', deterministic: { grounding: 'PASS', timing_accuracy: 'PASS', commercial_authority: 'PASS', move: 'correct' },
    human: { naturalness: 4.5, barrier_diagnosis: 3.5, strategic_action: 4.5, response_likelihood: 3.5 }, raters: 2 });
  // an undeclared "free delivery" concession fails commercial authority
  expect(by.H2).toMatchObject({ status: 'FAIL', deterministic: { commercial_authority: 'FAIL', timing_accuracy: 'N/A' } });
  expect(by.H3).toEqual({ id: 'H3', status: 'NOT_RUN' });
  expect(r.summary).toMatchObject({ scenarios: 3, run: 2, not_run: 1, pass: 1, commercial_authority: '1/2', timing_accuracy: '1/1' });
  expect(r.summary.note).toContain('not a measured response or conversion rate');
});

test('CLI: refuses a pack inside the repository; scores a pack outside it and records its SHA-256 and the frozen hashes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rre-heldout-'));
  writeFileSync(join(dir, 'pack.json'), JSON.stringify(pack));
  writeFileSync(join(dir, 'out.json'), JSON.stringify(outputs));
  expect(() => execFileSync('node', [SCRIPT, 'score', '--pack', SCRIPT, '--outputs', join(dir, 'out.json')], { stdio: 'pipe' })).toThrow(/outside this repository/);
  const rep = JSON.parse(execFileSync('node', [SCRIPT, 'score', '--pack', join(dir, 'pack.json'), '--outputs', join(dir, 'out.json')], { encoding: 'utf8' }));
  expect(rep.pack_sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(rep.prompt_version).toBe('rre-7c-eval-analyst-v11+reviewer-v10');
  expect(Object.keys(rep.frozen_files)).toHaveLength(9);
  expect(rep.summary.pass).toBe(1);
});
