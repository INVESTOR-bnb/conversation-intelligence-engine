// Offline simulation of the business's review of a Stage 3A draft transcript, plus independent integrity checks.
//
// The reviewer acts only on what the draft makes visible (review groups and preserved readings), using the same
// helpers as the Android review screen (src/live/transcript.ts). Its knowledge of "what the screenshot shows" is the
// fixture truth — exactly what a person sees when they open the screenshot. It is generic: nothing in it refers to a
// particular fixture, message or run. Every text correction it makes is counted and reported.
import { comparisonText as cmp, similarity } from '../../supabase/functions/_shared/extraction/reconcile.ts';
import { editText, groupMembers, keepAllInGroup, keepOnlyThis, useReading } from '../../src/live/transcript.ts';

const DECISION = ['DUPLICATE_CANDIDATE', 'READING_CONFLICT'];

/** Does a transcript message say what the screenshot truth says? (documents: the file name is shown in the bubble) */
export function sameAsTruth(m, tr) {
  if (!tr || m.kind !== tr.kind) return false;
  if (tr.kind === 'MEDIA_PLACEHOLDER' && tr.attachment?.file_name) return cmp(m.text).includes(cmp(tr.attachment.file_name));
  return cmp(m.text) === cmp(tr.text);
}
/** How well a (possibly cut-off) reading corresponds to a truth message; 0 when side or visible time disagree. */
function correspondence(m, tr) {
  if (m.side !== tr.side) return 0;
  if (m.time_raw != null && tr.time_raw != null && m.time_raw !== tr.time_raw) return 0;
  if (sameAsTruth(m, tr)) return 1;
  const a = cmp(m.text); const b = cmp(tr.text);
  if (a.length >= 8 && (b.endsWith(a) || b.startsWith(a))) return 0.95;
  return similarity(a, b);
}
function truthIndex(m, truth) {
  let best = -1; let score = 0.6;
  truth.forEach((tr, i) => { const s = correspondence(m, tr); if (s > score) { score = s; best = i; } });
  return best;
}

/** Resolve every review group as a person checking the screenshots would. Returns the reviewed draft and a log. */
export function simulateReview(draft, truth) {
  let t = structuredClone(draft);
  const log = { groups: 0, kept_one: 0, kept_all: 0, readings_chosen: 0, text_corrections: [] };
  const fixToTruth = (seq, known = -1) => {
    const m = t.messages.find((x) => x.seq === seq);
    const tr = truth[known >= 0 ? known : truthIndex(m, truth)];
    if (!tr || sameAsTruth(m, tr)) return;
    const r = (m.readings ?? []).findIndex((x) => sameAsTruth({ ...m, text: x.text, kind: x.kind }, tr));
    if (r >= 0) { t = useReading(t, seq, r); log.readings_chosen++; return; }
    if (m.kind === 'TEXT') { log.text_corrections.push({ from: m.text, to: tr.text }); t = editText(t, seq, tr.text); }
  };
  for (;;) {
    const open = t.messages.find((m) => m.review_group && (m.flags ?? []).some((f) => DECISION.includes(f)) && !m.review_resolved);
    if (!open) break;
    const g = open.review_group;
    log.groups++;
    const members = groupMembers(t, g);
    const idx = members.map((m) => truthIndex(m, truth));
    const known = [...new Set(idx.filter((i) => i >= 0))];
    // a reading that matches nothing on the screenshot, at the same side and time as the one message the others are,
    // is a misreading of that bubble (what a person sees when they open the screenshot)
    const misread = (m, i) => i < 0 && known.length === 1 && m.side === truth[known[0]].side && (m.time_raw ?? null) === (truth[known[0]].time_raw ?? null);
    if (known.length === 1 && idx.every((i, n) => i === known[0] || misread(members[n], i))) { // all copies are one message: keep the earliest, correct it if needed
      const keeper = members[0].seq;
      fixToTruth(keeper, known[0]);
      t = keepOnlyThis(t, keeper);
      log.kept_one++;
    } else { // different messages that only look alike: keep all, correct each if needed
      for (const m of members) fixToTruth(m.seq);
      t = keepAllInGroup(t, g);
      log.kept_all++;
    }
  }
  return { transcript: t, log };
}

/** Equal readings of one message on different screenshots that carry no decision flag (must be zero). */
export function unflaggedDuplicates(draft) {
  const out = [];
  const msgs = draft.messages;
  for (let j = 0; j < msgs.length; j++) for (let i = 0; i < j; i++) {
    const a = msgs[i]; const b = msgs[j];
    if (a.sources.some((s) => b.sources.some((x) => x.position === s.position))) continue;
    const timeOk = a.time_raw == null || b.time_raw == null || a.time_raw === b.time_raw;
    if (a.side !== b.side || a.kind !== b.kind || !timeOk || cmp(a.text) !== cmp(b.text)) continue;
    const flagged = (m) => (m.flags ?? []).some((f) => DECISION.includes(f));
    if (!flagged(a) || !flagged(b) || a.review_group !== b.review_group) out.push({ a: a.seq, b: b.seq, text: a.text });
  }
  return out;
}

/** Truth messages that the screenshots read in more than one way: every such disagreement must be visible. */
export function conflictsVisibility(draft, truth) {
  const result = [];
  truth.forEach((tr, ti) => {
    const readings = [];
    for (const m of draft.messages) {
      const variants = m.readings?.length ? m.readings.map((r) => ({ text: r.text, kind: r.kind })) : [{ text: m.text, kind: m.kind }];
      for (const v of variants) if (truthIndex({ ...m, ...v }, truth) === ti) readings.push({ m, text: cmp(v.text) });
    }
    const distinct = [...new Set(readings.map((r) => r.text))];
    if (distinct.length < 2) return;
    const msgs = [...new Set(readings.map((r) => r.m))];
    const visible = msgs.every((m) => (m.flags ?? []).some((f) => DECISION.includes(f))) && new Set(msgs.map((m) => m.review_group)).size === 1;
    result.push({ truth_seq: tr.seq, readings: distinct, visible });
  });
  return result;
}

/** After review: the truth, in order. `structural` = same count, and every message has the truth's side, time, kind and
 * words (skin-tone shades aside); `exact` additionally requires identical text. Each difference is classified. */
const noSkin = (s) => s.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '');
export function reconstructionMatches(reviewed, truth) {
  const msgs = reviewed.messages;
  const differences = [];
  let structural = msgs.length === truth.length;
  truth.forEach((tr, i) => {
    const m = msgs[i];
    if (!m || m.side !== tr.side || (m.time_raw ?? null) !== (tr.time_raw ?? null) || m.kind !== tr.kind) {
      structural = false; differences.push({ position: i + 1, type: 'STRUCTURE', expected: tr.text, got: m?.text }); return;
    }
    if (sameAsTruth(m, tr)) return;
    const skinOnly = noSkin(cmp(m.text)) === noSkin(cmp(tr.text));
    if (!skinOnly) structural = false;
    differences.push({ position: i + 1, type: skinOnly ? 'EMOJI_SKIN_TONE' : 'TEXT', expected: tr.text, got: m.text });
  });
  return { count: msgs.length, expected: truth.length, structural, exact: structural && differences.length === 0, differences };
}

/** The approved messages of a conversation from the fixture manifest (fully visible, unique by seq, in order). */
export function truthFor(manifest, files) {
  const all = files.flatMap((f) => manifest.fixtures.find((x) => x.file === f).expected_visible_messages.filter((m) => m.fully_visible));
  return [...new Map(all.map((m) => [m.seq, m])).values()].sort((a, b) => a.seq - b.seq);
}
