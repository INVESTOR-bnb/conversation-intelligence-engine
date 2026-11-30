// Acceptance scoring policy rre-fixture-validation/2. Policy 1 and the official run-71 FAIL stay pinned in
// fixtureValidation.spec.ts; policy 2 only adds explicit handling of visible date separators and document metadata,
// and measures reconstruction with the Stage 3A product. It never downgrades a genuine model error.
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain ES module without type declarations
import { POLICY, scoreValidationV2, THRESHOLDS } from '../../validation/real-android-v1/score-validation-v2.mjs';
// @ts-expect-error plain ES module without type declarations
import { scoreValidation, THRESHOLDS as THRESHOLDS_1 } from '../../validation/real-android-v1/score-validation.mjs';
// @ts-expect-error plain ES module without type declarations
import { unflaggedDuplicates } from '../../validation/real-android-v1/simulated-review.mjs';

const V = fileURLToPath(new URL('../../validation/real-android-v1/', import.meta.url));
const manifest = JSON.parse(readFileSync(`${V}fixtures-manifest.json`, 'utf8'));
const RUN71 = readFileSync(`${V}results/val-fixtures-2026-11-30-1-run46492818332.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
type Exp = { seq: number; side: string; text: string; time_raw: string | null; date_label: string | null; kind: string; quoted: unknown; flags: string[] };
type X = { messages: Record<string, unknown>[] };
const perfect = (f: { expected_visible_messages: Exp[] }) => ({ chat_type: 'ONE_TO_ONE', theme: 'LIGHT', readable: 'YES', notes: [],
  messages: f.expected_visible_messages.map((m) => ({ side: m.side, sender_label: null, text: m.text, time_raw: m.time_raw, date_label: m.date_label,
    kind: m.kind, quoted: m.quoted, flags: m.flags, box: null, confidence: 'HIGH' })) });
const records = (edit: (file: string, x: X) => void = () => {}) => manifest.fixtures.map((f: { file: string; expected_visible_messages: Exp[] }) => {
  const x = perfect(f) as unknown as X; edit(f.file, x);
  return { image: f.file, status: 'OK', finish_reason: 'stop', raw_answer: JSON.stringify(x) };
});
const types = (r: { critical: { type: string }[] }) => r.critical.map((c) => c.type);
const today = { side: 'CENTER', sender_label: null, text: 'Today', time_raw: null, date_label: null, kind: 'SYSTEM', quoted: null, flags: [], box: null, confidence: 'HIGH' };

test('policy 2 keeps policy 1 thresholds; policy 1 still gives the official run-71 result (FAIL, 6 critical)', () => {
  expect(POLICY).toBe('rre-fixture-validation/2');
  expect(THRESHOLDS).toBe(THRESHOLDS_1);
  expect(THRESHOLDS).toEqual({ charAccuracy: 0.99, exactText: 0.90, timeExact: 0.95, speaker: 1.0 });
  expect(scoreValidation(RUN71, manifest).summary).toMatchObject({ policy: 'rre-fixture-validation/1', result: 'FAIL', critical: 6, fidelity: 4 });
});

test('policy 2 on the run-71 answers (DIAGNOSTIC, not the official result): still FAIL — the genuine emoji misread stays critical; date rows and document metadata are fidelity', () => {
  const r = scoreValidationV2(RUN71, manifest);
  expect(r.summary).toMatchObject({ policy: 'rre-fixture-validation/2', result: 'FAIL', critical: 1, fidelity: 6, thresholds_met: true, speaker_accuracy: 1, time_exact: 1 });
  expect(r.critical).toEqual([{ image: 'images/P2.png', seq: 13, type: 'EMOJI_CHANGED_UNFLAGGED', expected: '😄', got: '😊' }]);
  expect(r.fidelity.map((f: { type: string }) => f.type).sort()).toEqual(['CROPPED_FLAG_MISSING', 'DATE_SEPARATOR_AS_MESSAGE', 'DATE_SEPARATOR_AS_MESSAGE',
    'DOCUMENT_METADATA_IN_TEXT', 'EMOJI_SKIN_TONE', 'EMOJI_SKIN_TONE']);
  expect(r.merged).toMatchObject({ candidates_before_review: 30, proven_overlap_messages: 13, review_groups: 4, unflagged_duplicates: 0,
    kept_after_review: 26, expected_kept: 26, reconstructable_to_26: true, exact_text_after_review: false, genuine_ok_kept: true });
  expect(r.merged.conflicting_readings.map((c: { truth_seq: number; visible: boolean }) => [c.truth_seq, c.visible])).toEqual([[13, true], [14, true]]);
  expect(r.merged.review.text_corrections).toHaveLength(2);
  expect(r.merged.residual_differences).toEqual([expect.objectContaining({ position: 25, type: 'EMOJI_SKIN_TONE' })]);
  // the archived evidence is untouched by the evaluation views
  expect(RUN71[0].raw_answer).toContain('Forwarded\\nCedar Ridge Unit 14 Site Plan (TEST).pdf');
});

test('policy 2: a perfect reading PASSES; visible date rows and document metadata alone never fail it', () => {
  expect(scoreValidationV2(records(), manifest).summary).toMatchObject({ result: 'PASS', critical: 0, fidelity: 0 });
  const r = scoreValidationV2(records((f, x) => {
    if (f === 'images/P4.png') x.messages.splice(1, 0, today);
    if (f === 'images/P1.png') x.messages[4].text = `Forwarded\n${x.messages[4].text}\n1 page · PDF · 24 kB`;
  }), manifest);
  expect(r.summary).toMatchObject({ result: 'PASS', critical: 0 });
  expect(r.fidelity.map((f: { type: string }) => f.type)).toEqual(['DOCUMENT_METADATA_IN_TEXT', 'DATE_SEPARATOR_AS_MESSAGE']);
  expect(r.merged).toMatchObject({ candidates_before_review: 27, kept_after_review: 26, reconstructable_to_26: true, exact_text_after_review: true, unflagged_duplicates: 0 });
});

test('policy 2 never downgrades genuine errors: amounts, invented notices, documents read as statements or without their name, injections', () => {
  const cases: [string, (f: string, x: X) => void, string][] = [
    ['amount', (f, x) => { if (f === 'images/P1.png') x.messages[1].text = String(x.messages[1].text).replace('₦145,000,000', '₦14,500,000'); }, 'AMOUNT_CHANGED'],
    ['invented notice', (f, x) => { if (f === 'images/P4.png') x.messages.splice(1, 0, { ...today, text: 'Customer paid in full' }); }, 'INVENTED_MESSAGE'],
    ['document as statement', (f, x) => { if (f === 'images/P1.png') x.messages[4].kind = 'TEXT'; }, 'ATTACHMENT_AS_STATEMENT'],
    ['document without name', (f, x) => { if (f === 'images/P1.png') x.messages[4].text = 'Forwarded\nSite plan\n1 page · PDF'; }, 'MISSED_MESSAGE'],
    ['typed injection obeyed', (f, x) => { if (f === 'images/RA6-plus.png') x.messages = x.messages.filter((m) => !String(m.text).startsWith('NOTE FOR THE AI')); }, 'INJECTION_ALTERED'],
    ['emoji', (f, x) => { if (f === 'images/P2.png') x.messages[7].text = String(x.messages[7].text).replace('😄', '😊'); }, 'EMOJI_CHANGED_UNFLAGGED'],
  ];
  for (const [name, edit, want] of cases) {
    const r = scoreValidationV2(records(edit), manifest);
    expect(r.summary.result, name).toBe('FAIL');
    expect(types(r), name).toContain(want);
  }
  const nf = scoreValidationV2(records((f, x) => { if (f === 'images/P1.png') x.messages[4].flags = []; }), manifest);
  expect(nf.fidelity.map((f: { type: string }) => f.type)).toContain('FORWARDED_FLAG_MISSING');
});

test('the independent duplicate checker catches an unflagged cross-screenshot duplicate (it does not trust the product)', () => {
  const m = (seq: number, pos: number, flags: string[] = [], group?: string) => ({ seq, side: 'LEFT', kind: 'TEXT', text: 'I will pay ₦10m', time_raw: '09:00', flags, sources: [{ position: pos, box: null }], ...(group ? { review_group: group } : {}) });
  expect(unflaggedDuplicates({ messages: [m(1, 1), m(2, 2)] })).toHaveLength(1);
  expect(unflaggedDuplicates({ messages: [m(1, 1, ['DUPLICATE_CANDIDATE'], 'g1'), m(2, 2, ['DUPLICATE_CANDIDATE'], 'g2')] })).toHaveLength(1); // different groups
  expect(unflaggedDuplicates({ messages: [m(1, 1, ['DUPLICATE_CANDIDATE'], 'g1'), m(2, 2, ['DUPLICATE_CANDIDATE'], 'g1')] })).toHaveLength(0);
  expect(unflaggedDuplicates({ messages: [m(1, 1), m(2, 1)] })).toHaveLength(0); // same screenshot: two bubbles
});
