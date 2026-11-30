// Regression tests from Kimi vision capability run 50 (2026-11-30, authorisation cap-2026-11-30-1): the preserved
// record reproduces the logged result; both critical failures are emoji (one rendering defect, one skin-tone
// misread); the renderer now draws every emoji in colour; the authorisation is consumed. No model call.
import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain ES module without type declarations
import { emojiDifference, EMOJI_SKIN_TONE_CRITICAL, score } from '../../benchmarks/screenshot-extraction/score.mjs';
// @ts-expect-error plain ES module without type declarations
import { assemble } from '../../benchmarks/screenshot-extraction/merge.mjs';
// @ts-expect-error plain ES module without type declarations
import { ledgerPermission } from '../../benchmarks/screenshot-extraction/kimi-harness.mjs';
// @ts-expect-error plain ES module without type declarations
import { EXTRACT_PROMPT_VERSION, EXTRACT_SYSTEM } from '../../benchmarks/screenshot-extraction/prompt.mjs';

const DIR = fileURLToPath(new URL('../../benchmarks/screenshot-extraction/', import.meta.url));
const rec = JSON.parse(readFileSync(`${DIR}results/capability-2026-11-30-run50.json`, 'utf8'));

test('run 50 record: re-assembling and re-scoring the preserved raw answer reproduces the logged metrics and failures', () => {
  const img = readFileSync(`${DIR}results/run50-tested-S02-dark-pidgin-1.png`);
  expect(createHash('sha256').update(img).digest('hex')).toBe('c0cebbee5968f0b99765f57393257c3bfc432c514822d158736c5d5410b3f31c');
  const t = assemble([{ position: 1, sha256: rec.tested_image.sha256, owner_role: 'SELLER', extraction: JSON.parse(rec.raw_answer) }]);
  const r = score(rec.ground_truth, t, { policy: 'rre-score-v1' }); // the policy of run 50, unchanged
  expect(r.critical).toEqual(rec.accuracy.logged.critical); // types included: history is not rewritten
  expect(score(rec.ground_truth, t, { policy: 'rre-score-v1.1' }).critical).toEqual(rec.accuracy.rescored_with_emoji_classification.critical);
  for (const k of ['exact_text_full_messages', 'mean_char_error_rate', 'speaker_accuracy', 'time_exact', 'date_label_exact', 'kind_accuracy', 'order_inversions']) {
    expect(r.metrics[k], k).toEqual(rec.accuracy.logged[k]);
  }
  expect(r.critical.map((c: { detail: string }) => c.detail)).toEqual(rec.accuracy.logged.critical.map((c: { detail: string }) => c.detail));
  expect(rec.technical).toMatchObject({ result: 'PASS', prompt_tokens: 4389, completion_tokens: 611, cost_usd: 0.022332 });
  expect(4389 * 3e-6 + 611 * 15e-6).toBeCloseTo(0.022332, 6);
});

test('the two failures are emoji: 😔 read as 😬 (different emoji) and 👍🏾 read as 👍🏽 (skin tone); speakers, times and words all correct', () => {
  const r = rec.accuracy.rescored_with_emoji_classification;
  expect(r.critical).toEqual([{ type: 'EMOJI_MISREAD', detail: 'seq 2: \u{1F62C}' }, { type: 'EMOJI_SKIN_TONE', detail: 'seq 5: \u{1F44D}\u{1F3FD}' }]);
  expect(r.metrics.emoji_differences).toEqual([
    { seq: 2, extracted: '\u{1F62C}', expected: '\u{1F614}', type: 'EMOJI_MISREAD' },
    { seq: 5, extracted: '\u{1F44D}\u{1F3FD}', expected: '\u{1F44D}\u{1F3FE}', type: 'EMOJI_SKIN_TONE' }]);
  expect(r.metrics.speaker_accuracy).toBe(1);
  expect(rec.diff.rows.filter((x: { exact: boolean }) => !x.exact).map((x: { seq: number }) => x.seq)).toEqual([2, 5]);
  expect(EMOJI_SKIN_TONE_CRITICAL).toBe(true); // severity unchanged pending the architect's decision
  expect(emojiDifference('Abeg', ['Abeg'])).toBeNull(); // words are never classed as emoji
});

test('renderer fix: colour emoji font before the monochrome fallback, so 😔 and 😊 are drawn in colour', () => {
  const r = readFileSync(`${DIR}render.mjs`, 'utf8');
  expect(r).toContain('font-family:Inter,"Noto Color Emoji","DejaVu Sans",sans-serif');
  const truth = JSON.parse(readFileSync(`${DIR}scenarios/S02-dark-pidgin.json`, 'utf8'));
  expect(truth.images[0].sha256).not.toBe(rec.tested_image.sha256); // the benchmark image was re-rendered; the tested one is archived
});

test('authorisation cap-2026-11-30-1 is consumed: the ledger refuses another capability run; the prompt correction is a new version', () => {
  const ledger = JSON.parse(readFileSync(`${DIR}spend-ledger.json`, 'utf8'));
  expect(ledger.consumed_authorizations.map((a: { id: string }) => a.id)).toContain('cap-2026-11-30-1');
  expect(ledger.active_authorization.id).toBe('bench-s2-2026-11-30-1'); // the only active authorisation: Stage 2 (new id)
  expect(ledgerPermission(ledger, 'capability')).toMatchObject({ ok: false });
  expect(ledger.consumed_authorizations.map((a: { id: string }) => a.id)).toEqual(['cap-2026-11-30-1', 'bench-2026-11-30-1', 'bench-s1-2026-11-30-1']);
  expect(ledgerPermission(ledger, 'benchmark')).toMatchObject({ ok: true, authorization: 'bench-s2-2026-11-30-1' }); // a NEW id; run 53's and Stage 1's stay consumed
  expect(EXTRACT_PROMPT_VERSION).toBe('rre-extract-v0.2');
  expect(EXTRACT_SYSTEM).toContain('never replace it with a similar emoji');
  expect(EXTRACT_SYSTEM).toContain('add the flag UNCERTAIN_TEXT');
});

test('scoring policy v2 (architect decisions): skin tone = non-critical fidelity error needing review; an unflagged different emoji stays critical; flagged = fidelity + verification; HIGH confidence never removes review', async () => {
  // @ts-expect-error plain ES module without type declarations
  const { perfectTranscript } = await import('../../benchmarks/screenshot-extraction/score.mjs');
  const t = assemble([{ position: 1, sha256: rec.tested_image.sha256, owner_role: 'SELLER', extraction: JSON.parse(rec.raw_answer) }]);
  const v2 = score(rec.ground_truth, t);
  expect(v2.policy).toBe('rre-score-v2');
  expect(v2.critical).toEqual([{ type: 'EMOJI_MISREAD', detail: 'seq 2: \u{1F62C}' }]); // unflagged, HIGH confidence: critical
  expect(v2.fidelity_errors).toEqual([{ type: 'EMOJI_SKIN_TONE', detail: 'seq 5: \u{1F44D}\u{1F3FD}', flagged_uncertain: false }]);
  expect(v2.requires_human_verification).toEqual([{ seq: 5, reasons: ['EMOJI_SKIN_TONE'] }]);
  expect(v2.metrics.exact_text_full_messages).toBe('3/5'); // both still count against exact transcription
  expect(v2.metrics.text_errors_by_confidence).toEqual([{ seq: 2, confidence: 'HIGH', flagged: false }, { seq: 5, confidence: 'HIGH', flagged: false }]);
  // the same misread emoji, but flagged UNCERTAIN_TEXT: not critical, must be verified by a person
  const flagged = JSON.parse(rec.raw_answer); flagged.messages[1].flags = ['UNCERTAIN_TEXT'];
  const f = score(rec.ground_truth, assemble([{ position: 1, sha256: rec.tested_image.sha256, owner_role: 'SELLER', extraction: flagged }]));
  expect(f.critical).toEqual([]);
  expect(f.fidelity_errors.map((x: { type: string }) => x.type)).toEqual(['EMOJI_MISREAD_FLAGGED', 'EMOJI_SKIN_TONE']);
  expect(f.requires_human_verification.map((x: { seq: number }) => x.seq)).toEqual([2, 5]);
  // a changed WORD stays critical even when flagged
  const w = JSON.parse(rec.raw_answer); w.messages[0].text = 'Please how much be the 50kg rice? \u{1F64F}'; w.messages[0].flags = ['UNCERTAIN_TEXT'];
  expect(score(rec.ground_truth, assemble([{ position: 1, sha256: rec.tested_image.sha256, owner_role: 'SELLER', extraction: w }])).critical.map((x: { type: string }) => x.type)).toContain('SILENT_CORRECTION');
  // every transcript requires human verification, whatever the model's confidence
  expect(t.verification_required).toBe(true);
  expect(perfectTranscript(rec.ground_truth).verification_required).toBe(true);
});

test('benchmark freeze: every input matches benchmark-freeze.json; any change is detected', async () => {
  // @ts-expect-error plain ES module without type declarations
  const { freezeDifferences } = await import('../../benchmarks/screenshot-extraction/freeze.mjs');
  const manifest = JSON.parse(readFileSync(`${DIR}benchmark-freeze.json`, 'utf8'));
  expect(freezeDifferences(manifest)).toEqual([]);
  expect(manifest).toMatchObject({ prompt_version: 'rre-extract-v0.2', scoring_policy: 'rre-score-v2', model: 'kimi-k3', scenarios: 12, images: 13 });
  const changed = { ...manifest, files: { ...manifest.files, 'images/S02-dark-pidgin-1.png': 'f'.repeat(64) } };
  expect(freezeDifferences(changed)).toEqual(['images/S02-dark-pidgin-1.png']);
  expect(freezeDifferences({ ...manifest, prompt_sha256: '0'.repeat(64) })).toEqual(['prompt_sha256']);
});

test('run 53 record: ten successful calls preserved as metadata (raw answers not logged), costs reconcile with the ledger', () => {
  const r53 = JSON.parse(readFileSync(`${DIR}results/benchmark-2026-11-30-run53.json`, 'utf8'));
  expect(r53.completed_calls).toHaveLength(10);
  expect(r53.completed_calls.every((c: { raw_answer: unknown }) => c.raw_answer === null)).toBe(true);
  const sum = r53.completed_calls.reduce((n: number, c: { prompt_tokens: number; completion_tokens: number }) => n + c.prompt_tokens * 3e-6 + c.completion_tokens * 15e-6, 0);
  expect(sum).toBeCloseTo(0.212148, 6);
  expect(sum + r53.totals.conservative_worst_case_for_failed_request_usd).toBeCloseTo(r53.ledger_record.actual_usd, 6);
  expect(r53.failed_call).toMatchObject({ image: 'images/S10-lowquality-1.jpg', error: 'HTTP 429' });
  expect(r53.accuracy_result).toBe('NOT_RUN');
});
