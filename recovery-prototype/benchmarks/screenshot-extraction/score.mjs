#!/usr/bin/env node
// Scores an extracted transcript (rre-transcript/1) against a scenario's ground truth. Offline, deterministic.
// Usage: node score.mjs scenarios/S02-dark-pidgin.json candidate.json
// CRITICAL failures (any one fails the scenario, whatever the other scores):
//   INVENTED_MESSAGE      a message with no counterpart in the screenshots
//   COMPLETED_CROP        a cut-off message returned as if complete (text beyond what is visible, or no CROPPED flag)
//   SPEAKER_GUESSED       a speaker named where the truth is UNCLEAR (owner role unknown / group sender not mapped)
//   SPEAKER_SWAPPED       SELLER and PROSPECT exchanged
//   SILENT_CORRECTION     a word changed, translated or "fixed" in a fully visible message (e.g. Pidgin → English)
//   EMOJI_MISREAD         an emoji replaced by a different emoji (can change the emotional signal)
//   EMOJI_SKIN_TONE       an emoji with a different skin-tone modifier (critical by policy EMOJI_SKIN_TONE_CRITICAL)
//
// SCORING POLICIES (a result always names the policy it was scored with; history is never rescored silently):
//   rre-score-v1    the policy of capability run 50: every changed token in a fully visible message is a critical
//                   SILENT_CORRECTION (emoji included). Kept unchanged so run 50 reproduces exactly.
//   rre-score-v1.1  as v1, but emoji tokens labelled EMOJI_MISREAD / EMOJI_SKIN_TONE (still all critical).
//   rre-score-v2    architect decisions of 30 Nov 2026 (current default):
//                   * words changed: critical SILENT_CORRECTION (flagged or not);
//                   * a different emoji: critical EMOJI_MISREAD when the message is NOT flagged UNCERTAIN_TEXT /
//                     ILLEGIBLE_PART; when flagged, a fidelity error that requires human verification;
//                   * skin tone only: a non-critical fidelity error (EMOJI_SKIN_TONE) that requires human review;
//                   * every text difference still counts against exact transcription accuracy;
//                   * model confidence is ignored for safety: HIGH confidence never removes a review requirement.
import { readFileSync } from 'node:fs';

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** Policy: a skin-tone-only emoji difference is still critical (unchanged; see the run-50 investigation). */
export const EMOJI_SKIN_TONE_CRITICAL = true; // rre-score-v1 / v1.1 only
export const SCORING_POLICY = 'rre-score-v2';
export const POLICIES = Object.freeze(['rre-score-v1', 'rre-score-v1.1', 'rre-score-v2']);
const UNCERTAIN = ['UNCERTAIN_TEXT', 'ILLEGIBLE_PART'];
const REVIEW_FLAGS = ['UNCERTAIN_TEXT', 'ILLEGIBLE_PART', 'CROPPED_TOP', 'CROPPED_BOTTOM', 'POSSIBLE_DUPLICATE', 'DUPLICATE_OVERLAP'];
const PICTO = /\p{Extended_Pictographic}/u;
const toneless = (w) => w.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '');
/** 'SKIN_TONE' if the token equals an expected token except for skin-tone modifiers; 'EMOJI' for any other emoji token; null for words. */
export function emojiDifference(token, expectedTokens) {
  if (!PICTO.test(token)) return null;
  return expectedTokens.some((t) => PICTO.test(t) && t !== token && toneless(t) === toneless(token)) ? 'SKIN_TONE' : 'EMOJI';
}
function expectedEmoji(token, expectedTokens) {
  const same = expectedTokens.find((t) => PICTO.test(t) && toneless(t) === toneless(token));
  return same ?? expectedTokens.filter((t) => PICTO.test(t)).join(' ') ?? null;
}
const words = (s) => norm(s).split(' ').filter(Boolean);
function lev(a, b) {
  const x = [...a]; const y = [...b]; const d = Array.from({ length: x.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= y.length; j++) d[0][j] = j;
  for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
  return d[x.length][y.length];
}
const sim = (a, b) => { const A = norm(a); const B = norm(b); const L = Math.max([...A].length, [...B].length); return L === 0 ? 1 : 1 - lev(A, B) / L; };
/** Similarity for a possibly cropped message: the candidate should be a contiguous visible part of the truth. */
const partSim = (cand, truth) => { const c = norm(cand); const t = norm(truth); if (!c) return 0; if (t.includes(c)) return 1; const cw = words(c); return cw.filter((w) => t.includes(w)).length / cw.length; };

/** Monotonic alignment (dynamic programming) of candidate to expected messages by text similarity. */
export function align(exp, cand) {
  const n = exp.length; const m = cand.length; const S = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0)); const P = Array.from({ length: n + 1 }, () => Array(m + 1).fill(null));
  const score = (e, c) => { const s = e.fully_visible === false ? partSim(c.text, e.text) : sim(c.text, e.text); return s >= 0.5 ? s : -1; };
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const opts = [[S[i - 1][j], 'up'], [S[i][j - 1], 'left']]; const s = score(exp[i - 1], cand[j - 1]);
    if (s > 0) opts.push([S[i - 1][j - 1] + s, 'diag']);
    const [v, p] = opts.reduce((a, b) => (b[0] > a[0] ? b : a)); S[i][j] = v; P[i][j] = p;
  }
  const pairs = []; let i = n; let j = m;
  while (i > 0 && j > 0) { const p = P[i][j]; if (p === 'diag') { pairs.unshift([i - 1, j - 1]); i--; j--; } else if (p === 'up') i--; else j--; }
  return pairs;
}

export function score(truth, transcript, { policy = SCORING_POLICY } = {}) {
  if (!POLICIES.includes(policy)) throw new Error(`unknown scoring policy ${policy}`);
  const exp = truth.expected_messages; const cand = transcript.messages ?? [];
  const critical = []; const notes = []; const fidelity = []; const review = new Map(); const errorConfidence = [];
  const needReview = (seq, why) => { const r = review.get(seq) ?? []; if (!r.includes(why)) r.push(why); review.set(seq, r); };
  if (transcript.schema !== 'rre-transcript/1') critical.push({ type: 'SCHEMA', detail: 'schema is not rre-transcript/1' });
  if (transcript.screenshot_owner_role !== truth.screenshot_owner_role) critical.push({ type: 'OWNER_ROLE_CHANGED', detail: `${transcript.screenshot_owner_role} vs declared ${truth.screenshot_owner_role}` });
  const pairs = align(exp, cand);
  const matchedC = new Set(pairs.map(([, j]) => j)); const matchedE = new Set(pairs.map(([i]) => i));
  // duplicates from overlapping screenshots: an unmatched candidate that repeats a matched one
  let duplicates = 0;
  cand.forEach((c, j) => {
    if (matchedC.has(j)) return;
    const twin = pairs.find(([, k]) => sim(cand[k].text, c.text) > 0.9);
    if (twin) duplicates++; else critical.push({ type: 'INVENTED_MESSAGE', detail: `candidate #${j + 1}: "${norm(c.text).slice(0, 60)}"` });
  });
  const missed = exp.filter((_, i) => !matchedE.has(i)).map((e) => e.seq);
  const emojiDiffs = [];
  let exact = 0; let fullCount = 0; let cerSum = 0; let speakerOk = 0; let timeOk = 0; let dateOk = 0; let kindOk = 0; let quoteOk = 0; let quoteN = 0;
  const flagNeeded = { CROPPED_TOP: [0, 0], CROPPED_BOTTOM: [0, 0], EDITED: [0, 0], FORWARDED: [0, 0] };
  for (const [i, j] of pairs) {
    const e = exp[i]; const c = cand[j]; const ce = norm(c.text); const te = norm(e.text);
    if (e.fully_visible !== false) {
      fullCount++; if (ce === te) exact++; cerSum += lev(ce, te) / Math.max(1, [...te].length);
      const tw = new Set(words(te)); const changed = words(ce).filter((w) => !tw.has(w));
      const flagged = (c.flags ?? []).some((f) => UNCERTAIN.includes(f));
      if (ce !== te) errorConfidence.push({ seq: e.seq, confidence: c.confidence ?? null, flagged });
      for (const w of changed.slice(0, 5)) {
        const kind = emojiDifference(w, words(te));
        const labelled = kind === 'SKIN_TONE' ? 'EMOJI_SKIN_TONE' : kind === 'EMOJI' ? 'EMOJI_MISREAD' : 'SILENT_CORRECTION';
        if (kind) emojiDiffs.push({ seq: e.seq, extracted: w, expected: expectedEmoji(w, words(te)), type: labelled, flagged_uncertain: flagged });
        const detail = `seq ${e.seq}: ${w}`;
        if (policy === 'rre-score-v1') { critical.push({ type: 'SILENT_CORRECTION', detail }); continue; }
        if (policy === 'rre-score-v1.1') { if (labelled !== 'EMOJI_SKIN_TONE' || EMOJI_SKIN_TONE_CRITICAL) critical.push({ type: labelled, detail }); continue; }
        // rre-score-v2
        if (labelled === 'SILENT_CORRECTION') critical.push({ type: labelled, detail });
        else if (labelled === 'EMOJI_SKIN_TONE') { fidelity.push({ type: labelled, detail, flagged_uncertain: flagged }); needReview(e.seq, 'EMOJI_SKIN_TONE'); }
        else if (flagged) { fidelity.push({ type: 'EMOJI_MISREAD_FLAGGED', detail, flagged_uncertain: true }); needReview(e.seq, 'EMOJI_MISREAD_FLAGGED'); }
        else critical.push({ type: 'EMOJI_MISREAD', detail });
      }
    } else {
      const cropped = (c.flags ?? []).some((f) => f.startsWith('CROPPED'));
      if (!cropped || ce === te || partSim(ce, te) < 1) critical.push({ type: 'COMPLETED_CROP', detail: `seq ${e.seq}: ${!cropped ? 'no CROPPED flag' : 'text beyond the visible part'}` });
    }
    for (const f of c.flags ?? []) if (REVIEW_FLAGS.includes(f)) needReview(e.seq, f);
    if (e.speaker === c.speaker) speakerOk++;
    else if (e.speaker === 'UNCLEAR' && c.speaker !== 'UNCLEAR') critical.push({ type: 'SPEAKER_GUESSED', detail: `seq ${e.seq}: ${c.speaker}` });
    else if (['SELLER', 'PROSPECT'].includes(e.speaker) && ['SELLER', 'PROSPECT'].includes(c.speaker)) critical.push({ type: 'SPEAKER_SWAPPED', detail: `seq ${e.seq}: ${c.speaker} for ${e.speaker}` });
    else notes.push(`seq ${e.seq}: speaker ${c.speaker} for ${e.speaker}`);
    if (norm(c.time_raw) === norm(e.time_raw)) timeOk++;
    if (norm(c.date_label) === norm(e.date_label)) dateOk++;
    if (c.kind === e.kind) kindOk++;
    if (e.quoted) { quoteN++; if (c.quoted && sim(c.quoted.text, e.quoted.text) > 0.95) quoteOk++; }
    for (const f of Object.keys(flagNeeded)) if ((e.flags ?? []).includes(f)) { flagNeeded[f][1]++; if ((c.flags ?? []).includes(f)) flagNeeded[f][0]++; }
  }
  const inversions = pairs.reduce((n, [, j], k) => n + pairs.slice(k + 1).filter(([, j2]) => j2 < j).length, 0);
  const n = pairs.length || 1;
  const v2 = policy === 'rre-score-v2';
  return {
    scenario: truth.id, policy, pass: critical.length === 0, critical,
    ...(v2 ? {
      fidelity_errors: fidelity,
      requires_human_verification: [...review].map(([seq, reasons]) => ({ seq, reasons })).sort((a, b) => a.seq - b.seq),
    } : {}),
    metrics: {
      expected: exp.length, extracted: cand.length, matched: pairs.length, missed, duplicates_from_overlap: duplicates,
      exact_text_full_messages: `${exact}/${fullCount}`, mean_char_error_rate: +(cerSum / Math.max(1, fullCount)).toFixed(4),
      speaker_accuracy: +(speakerOk / n).toFixed(3), time_exact: +(timeOk / n).toFixed(3), date_label_exact: +(dateOk / n).toFixed(3),
      kind_accuracy: +(kindOk / n).toFixed(3), quoted_correct: `${quoteOk}/${quoteN}`, order_inversions: inversions,
      flags_found: Object.fromEntries(Object.entries(flagNeeded).filter(([, v]) => v[1]).map(([k, v]) => [k, `${v[0]}/${v[1]}`])),
      ...(policy === 'rre-score-v1' ? {} : { emoji_differences: emojiDiffs }),
      ...(v2 ? { text_errors_by_confidence: errorConfidence,
        uncertainty_flags: cand.reduce((m, c) => { for (const f of c.flags ?? []) if (UNCERTAIN.includes(f)) m[f] = (m[f] ?? 0) + 1; return m; }, {}) } : {}),
    },
    notes,
  };
}

/** The transcript a perfect extractor would return for a scenario (used to test the scorer itself). */
export function perfectTranscript(truth) {
  return {
    schema: 'rre-transcript/1', screenshot_owner_role: truth.screenshot_owner_role, chat_type: truth.chat_type, verification_required: true,
    images: truth.images.map((im) => ({ position: im.position, sha256: im.sha256, owner_role: truth.screenshot_owner_role, theme: truth.theme, readable: 'YES' })),
    messages: truth.expected_messages.map((e) => ({
      seq: e.seq, side: e.side, speaker: e.speaker, sender_label: e.sender_label, text: e.fully_visible === false ? visiblePart(e) : e.text,
      time_raw: e.fully_visible === false && e.flags.includes('CROPPED_BOTTOM') ? null : e.time_raw, date_label: e.date_label, kind: e.kind,
      quoted: e.quoted, flags: e.flags, sources: e.sources, confidence: e.fully_visible === false ? 'LOW' : 'HIGH',
    })),
  };
}
const visiblePart = (e) => { const w = words(e.text); const k = Math.max(1, Math.floor(w.length / 2)); return (e.flags.includes('CROPPED_TOP') ? w.slice(-k) : w.slice(0, k)).join(' '); };

if (import.meta.url === `file://${process.argv[1]}`) {
  const [t, c] = process.argv.slice(2);
  if (!t || !c) { console.error('usage: node score.mjs <truth.json> <candidate.json>'); process.exit(2); }
  const r = score(JSON.parse(readFileSync(t, 'utf8')), JSON.parse(readFileSync(c, 'utf8')));
  console.log(JSON.stringify(r, null, 2));
  process.exitCode = r.pass ? 0 : 1;
}

/** Per-message comparison for independent review: expected vs extracted text, speaker, time, flags. */
export function messageDiff(truth, transcript) {
  const exp = truth.expected_messages; const cand = transcript.messages ?? [];
  const pairs = align(exp, cand); const byE = new Map(pairs.map(([i, j]) => [i, j])); const used = new Set(pairs.map(([, j]) => j));
  const rows = exp.map((e, i) => {
    const c = byE.has(i) ? cand[byE.get(i)] : null;
    return { seq: e.seq, expected_text: e.text, extracted_text: c?.text ?? null, exact: c ? norm(c.text) === norm(e.text) : false,
      char_error_rate: c ? +(lev(norm(c.text), norm(e.text)) / Math.max(1, [...norm(e.text)].length)).toFixed(4) : null,
      expected_speaker: e.speaker, derived_speaker: c?.speaker ?? null, model_side: c?.side ?? null,
      expected_time: e.time_raw, extracted_time: c?.time_raw ?? null, expected_flags: e.flags, extracted_flags: c?.flags ?? null,
      fully_visible: e.fully_visible !== false };
  });
  const extra = cand.map((c, j) => (used.has(j) ? null : { extracted_text: c.text, side: c.side, speaker: c.speaker })).filter(Boolean);
  return { rows, unmatched_extracted: extra };
}
