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
  const r = score(rec.ground_truth, t);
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
  expect(ledger.authorizations).toEqual({});
  expect(ledgerPermission(ledger, 'capability')).toMatchObject({ ok: false });
  expect(ledgerPermission(ledger, 'benchmark')).toMatchObject({ ok: false, reason: 'no authorisation id for benchmark in the ledger' });
  expect(EXTRACT_PROMPT_VERSION).toBe('rre-extract-v0.2');
  expect(EXTRACT_SYSTEM).toContain('never replace it with a similar emoji');
  expect(EXTRACT_SYSTEM).toContain('add the flag UNCERTAIN_TEXT');
});
