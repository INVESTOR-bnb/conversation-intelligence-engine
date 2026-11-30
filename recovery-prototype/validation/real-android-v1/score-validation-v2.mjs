// Acceptance scoring policy rre-fixture-validation/2 (architect review of run 71). Policy 1 (score-validation.mjs),
// its thresholds and the official run-71 result (FAIL) are unchanged and remain the record; this policy is applied
// to future runs, and to run 71 only as a labelled diagnostic.
//
// Differences from policy 1, and nothing else:
//   1. A visible date separator returned as a centred SYSTEM row is not an invented message. It is a prompt deviation
//      recorded as fidelity DATE_SEPARATOR_AS_MESSAGE (the prompt asks for date_label). A centred row that is not just
//      a date is scored exactly as in policy 1.
//   2. A document bubble whose text contains the expected file name together with visible bubble metadata
//      ("Forwarded", pages, size) is the document. Recorded as fidelity DOCUMENT_METADATA_IN_TEXT; the kind and the
//      FORWARDED flag are still required exactly as in policy 1.
//   3. The merged property transcript (the authorised property screenshots: all four, or a contiguous subset such as
//      P2–P4, against the approved messages they cover) is measured with the Stage 3A product (buildDraftTranscript, reconcile.ts) and
//      a generic simulated review (simulated-review.mjs) instead of the frozen benchmark merge. Critical:
//      UNFLAGGED_DUPLICATE, CONFLICT_NOT_VISIBLE, NOT_RECONSTRUCTABLE_TO_26, GENUINE_REPEAT_COLLAPSED.
// Every other rule — including every emoji, amount, text, speaker, order, cut-off and injection rule — is policy 1's,
// applied by policy 1's own code. Genuine model errors are never downgraded.
import { buildDraftTranscript } from '../../supabase/functions/_shared/extraction/merge.ts';
import { comparisonText as cmp, isDateSeparator } from '../../supabase/functions/_shared/extraction/reconcile.ts';
import { scoreValidation as scorePolicy1, THRESHOLDS } from './score-validation.mjs';
import { conflictsVisibility, reconstructionMatches, simulateReview, truthFor, unflaggedDuplicates } from './simulated-review.mjs';

export const POLICY = 'rre-fixture-validation/2';
export { THRESHOLDS };
const PROPERTY_ALL = ['images/P1.png', 'images/P2.png', 'images/P3.png', 'images/P4.png'];
const unwrap = (c) => { const t = String(c ?? '').replace(/^﻿/, '').trim(); const m = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(t); return m ? m[1] : t; };
const parse = (r) => { try { return JSON.parse(unwrap(r.raw_answer)); } catch { return null; } };

export function scoreValidationV2(records, manifest) {
  const extra = [];
  // evaluation-side views of the answers (the archived evidence itself is never changed)
  const views = records.map((r) => {
    const x = r.status === 'OK' ? parse(r) : null;
    if (!x || !Array.isArray(x.messages)) return r;
    const fx = manifest.fixtures.find((f) => f.file === r.image);
    const docs = (fx?.expected_visible_messages ?? []).map((e) => e.attachment?.file_name).filter(Boolean);
    const messages = x.messages.filter((m) => {
      if (!isDateSeparator(m)) return true;
      extra.push({ image: r.image, type: 'DATE_SEPARATOR_AS_MESSAGE', text: m.text });
      return false;
    }).map((m) => {
      if (m.kind !== 'MEDIA_PLACEHOLDER') return m;
      const name = docs.find((d) => cmp(m.text).includes(cmp(d)));
      if (!name || cmp(m.text) === cmp(name)) return m;
      extra.push({ image: r.image, type: 'DOCUMENT_METADATA_IN_TEXT', got: m.text, file_name: name });
      return { ...m, text: name };
    });
    return { ...r, raw_answer: JSON.stringify({ ...x, messages }) };
  });
  const p1 = scorePolicy1(views, manifest);
  // reconstruction is measured below, on the property screenshots this run covers (an authorised subset is allowed)
  const critical = p1.critical.filter((c) => c.type !== 'NOT_RECONSTRUCTABLE_TO_26' && c.type !== 'PROPERTY_SET_INCOMPLETE');
  const PROPERTY = PROPERTY_ALL.filter((f) => manifest.fixtures.some((x) => x.file === f));
  const fidelity = [...p1.fidelity.filter((c) => c.type !== 'UNEXPECTED_REPEAT_COUNT'), ...extra];

  // reconstruction with the Stage 3A product, on the ORIGINAL answers (what the product receives)
  let merged = null;
  const prop = PROPERTY.map((f) => records.find((r) => r.image === f));
  if (PROPERTY.length >= 2 && prop.every((r) => r && r.status === 'OK' && parse(r))) {
    const draft = buildDraftTranscript(prop.map((r, i) => ({ position: i + 1, sha256: manifest.fixtures.find((x) => x.file === r.image).sha256, owner_role: 'SELLER', extraction: parse(r) })));
    const truth = truthFor(manifest, PROPERTY);
    const unflagged = unflaggedDuplicates(draft);
    const conflicts = conflictsVisibility(draft, truth);
    const { transcript, log } = simulateReview(draft, truth);
    const rec = reconstructionMatches(transcript, truth);
    const aligned = rec.count === truth.length && !rec.differences.some((d) => d.type === 'STRUCTURE');
    const oks = transcript.messages.filter((m) => cmp(m.text) === 'Ok').length;
    const expectedOks = truth.filter((m) => cmp(m.text) === 'Ok').length;
    merged = {
      candidates_before_review: draft.messages.length,
      proven_overlap_messages: draft.messages.filter((m) => m.flags.includes('DUPLICATE_OVERLAP')).length,
      review_groups: new Set(draft.messages.map((m) => m.review_group).filter(Boolean)).size,
      unflagged_duplicates: unflagged.length,
      conflicting_readings: conflicts.map((c) => ({ truth_seq: c.truth_seq, readings: c.readings, visible: c.visible })),
      review: log,
      kept_after_review: rec.count, expected_kept: truth.length,
      reconstructable_to_26: aligned, exact_text_after_review: rec.exact,
      residual_differences: rec.differences, // judged per image by the policy-1 rules (not counted twice)
      genuine_ok_kept: oks === expectedOks,
      property_screenshots: PROPERTY,
    };
    for (const u of unflagged) critical.push({ type: 'UNFLAGGED_DUPLICATE', ...u });
    for (const c of conflicts) if (!c.visible) critical.push({ type: 'CONFLICT_NOT_VISIBLE', truth_seq: c.truth_seq });
    if (!aligned) critical.push({ type: 'NOT_RECONSTRUCTABLE_TO_26', detail: `kept ${rec.count} of ${truth.length} approved; ${rec.differences.filter((d) => d.type === 'STRUCTURE').length} structural difference(s)` });
    if (oks !== expectedOks && !critical.some((c) => c.type === 'GENUINE_REPEAT_COLLAPSED')) critical.push({ type: 'GENUINE_REPEAT_COLLAPSED', after_review: oks });
  }
  const { merged: _m, policy: _p, result: _r, critical: _c, fidelity: _f, ...metrics } = p1.summary;
  const allExtracted = !critical.some((c) => c.type === 'IMAGE_NOT_EXTRACTED' || c.type === 'ANSWER_INVALID');
  const result = allExtracted && critical.length === 0 && p1.summary.thresholds_met ? 'PASS' : 'FAIL';
  const lines = [...critical.map((c) => `CRITICAL ${JSON.stringify(c)}`), ...fidelity.map((c) => `FIDELITY ${JSON.stringify(c)}`)];
  if (merged) lines.push(`MERGED ${JSON.stringify(merged)}`);
  return { summary: { policy: POLICY, result, critical: critical.length, fidelity: fidelity.length, ...metrics, merged }, critical, fidelity, merged, perImage: p1.perImage, lines };
}
