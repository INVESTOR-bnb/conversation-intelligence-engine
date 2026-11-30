// Stage 3A — conservative reconstruction of one conversation from several screenshots (architect review of run 71).
//
// Replaces the frozen exact-text overlap rule for NEW drafts (the frozen assemble() in merge.ts stays unchanged as the
// benchmark reference). Principles:
//   * Evidence is never rewritten. Comparison uses a separate deterministic representation (comparisonText): Unicode
//     NFC, visual line breaks and other whitespace collapsed, presentation-only characters removed, typographic quotes
//     unified. Letters, case, digits, currency signs, punctuation that carries meaning, emojis, skin tones and ZWJ
//     sequences are untouched, so amounts, negations, names and emojis can never compare equal when they differ.
//   * Visible date separators ("Today", "Yesterday", dates) that the reader returned as SYSTEM rows are chronological
//     metadata: they become the date_label of the next message, never a statement.
//   * Two screenshots are joined only by a proven overlap: a contiguous run (end of the transcript so far = start of
//     the next screenshot) where speaker side, kind and time agree pairwise and the text agrees for at least two
//     pairs and for the majority. A pair whose readings differ (same side, kind and time, similar text) is kept as
//     ONE message with BOTH readings and the READING_CONFLICT flag; nothing is chosen automatically.
//   * Similarity never deletes anything. After assembly, a safety pass compares every pair of messages that come from
//     different screenshots: equal comparison text → DUPLICATE_CANDIDATE; a similar or partial (cut-off) reading →
//     READING_CONFLICT. Related messages share a review_group. Both copies stay until the business resolves the group;
//     client_confirm_transcript refuses while any group is unresolved.
//   * Equal messages on the SAME screenshot are two bubbles (a screenshot cannot show one bubble twice): genuine
//     repeats are kept and only marked POSSIBLE_DUPLICATE (informational, never blocking).
import type { ExtractedMessage, Extraction } from './prompt.ts';

export type Src = { position: number; box: number[] | null };
export type Reading = { position: number; text: string; kind: string };
export interface Candidate extends ExtractedMessage {
  sources: Src[];
  readings?: Reading[];
  review_group?: string;
}
type Work = Candidate & { _first?: boolean; _last?: boolean };
export type Relation = 'EXACT' | 'TIME_PARTIAL' | 'CONFLICT' | 'DIFFERENT';
/** Inside a proven overlap only: same side and visible time at the same position, but the words disagree too much to
 * be called similar ("Ok"/"No", "Paid"/"Unpaid", "10m"/"1m"). Never merged: both readings stay as separate messages,
 * linked for the business's decision. */
type OverlapRelation = Relation | 'POSITIONAL';

export const REVIEW_FLAGS = ['DUPLICATE_CANDIDATE', 'READING_CONFLICT'] as const;
export const CONFLICT_SIMILARITY = 0.85;
export const FRAGMENT_SIMILARITY = 0.8;
export const MIN_FRAGMENT_CHARS = 8;
const EVIDENCE_FLAGS = ['EDITED', 'FORWARDED', 'UNCERTAIN_TEXT', 'ILLEGIBLE_PART'];

// ---------------------------------------------------------------- comparison representation (never stored)
const PRESENTATION = /[​⁠﻿︎️]/g; // zero-width space, word joiner, BOM, variation selectors
const SPACES = /[\s   -   　]+/gu;
/** Deterministic text used ONLY to compare readings. Never written back into a message. */
export function comparisonText(s: string | null | undefined): string {
  return String(s ?? '').normalize('NFC').replace(PRESENTATION, '')
    .replace(/[‘’‛]/g, "'").replace(/[“”‟]/g, '"').replace(/…/g, '...')
    .replace(SPACES, ' ').trim();
}
/** Looser key used only to DETECT a possible misreading (case, emoji, punctuation); it can only raise a conflict. */
const looseText = (s: string) => comparisonText(s).toLowerCase().replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}‍]/gu, '')
  .replace(/[^\p{L}\p{N}₦$€£]+/gu, '');
const chars = (s: string) => Array.from(s);
function lev(a: string[], b: string[]): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
export function similarity(a: string, b: string): number {
  const x = chars(a); const y = chars(b); const n = Math.max(x.length, y.length);
  if (!n) return 1;
  const bound = 1 - Math.abs(x.length - y.length) / n; // edit distance is at least the length difference
  if (bound < CONFLICT_SIMILARITY) return bound; // cannot reach the conflict bar: skip the quadratic computation
  return 1 - lev(x, y) / n;
}

// ---------------------------------------------------------------- date separators
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
const ORD = '(st|nd|rd|th)?';
const DATE_RE = new RegExp(`^(today|yesterday|(mon|tues|wednes|thurs|fri|satur|sun)day|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}`
  + `|\\d{1,2}${ORD} ${MONTH},? \\d{4}|${MONTH} \\d{1,2}${ORD},? \\d{4}|\\d{1,2}${ORD} ${MONTH}|${MONTH} \\d{1,2}${ORD})$`, 'i');
/** A centred notice that is only a visible date separator (not a statement, not another kind of notice). */
export function isDateSeparator(m: Pick<ExtractedMessage, 'kind' | 'side' | 'text'>): boolean {
  return m.kind === 'SYSTEM' && (m.side === 'CENTER' || m.side == null) && DATE_RE.test(comparisonText(m.text));
}

// ---------------------------------------------------------------- relation between two readings
const readingTexts = (m: Candidate) => (m.readings?.length ? m.readings.map((r) => r.text) : [m.text]).map(comparisonText);
/**
 * EXACT: same side, kind, comparison text and time. TIME_PARTIAL: the same but one time not visible.
 * CONFLICT: same side and visible time, and the readings plausibly describe one bubble read differently (similar
 * text, or equal apart from case/emoji/punctuation, or the same text read as a different kind). Otherwise DIFFERENT.
 */
export function relation(a: Candidate, b: Candidate): Relation {
  if (a.side !== b.side) return 'DIFFERENT';
  const ta = readingTexts(a); const tb = readingTexts(b);
  const at = a.time_raw ?? null; const bt = b.time_raw ?? null;
  const equalText = ta.some((x) => tb.includes(x));
  if (equalText && a.kind === b.kind) {
    if (at === bt) return 'EXACT';
    if (at === null || bt === null) return 'TIME_PARTIAL';
    return 'DIFFERENT';
  }
  if (at === null || at !== bt) return 'DIFFERENT';
  if (equalText) return 'CONFLICT'; // same words read as a different kind
  const la = looseText(ta[0]); const lb = looseText(tb[0]);
  if ((la === lb && (la.length > 0 || ta[0].length <= 8)) || similarity(ta[0], tb[0]) >= CONFLICT_SIMILARITY) return 'CONFLICT';
  return 'DIFFERENT';
}

/** A cut-off reading (first/last bubble of a screenshot) that is the visible part of another message. */
function fragmentRelation(frag: Work, full: Work): Relation {
  if (frag.side !== full.side || frag.kind !== full.kind) return 'DIFFERENT';
  const ft = frag.time_raw ?? null; const Ft = full.time_raw ?? null;
  if (ft !== null && Ft !== null && ft !== Ft) return 'DIFFERENT';
  const f = chars(comparisonText(frag.text)); const F = chars(comparisonText(full.text));
  if (f.length < MIN_FRAGMENT_CHARS || f.length >= F.length) return 'DIFFERENT';
  const top = frag._first || frag.flags?.includes('CROPPED_TOP');
  const bottom = frag._last || frag.flags?.includes('CROPPED_BOTTOM');
  for (const [on, part] of [[top, F.slice(F.length - f.length)], [bottom, F.slice(0, f.length)]] as const) {
    if (!on) continue;
    if (part.join('') === f.join('')) return 'EXACT';
    if (1 - lev(f, part) / f.length >= FRAGMENT_SIMILARITY) return 'CONFLICT';
  }
  return 'DIFFERENT';
}

const addFlag = (m: { flags: string[] }, f: string) => { if (!m.flags.includes(f)) m.flags.push(f); };

const samePosition = (a: Candidate, b: Candidate) => a.side === b.side && a.time_raw != null && a.time_raw === b.time_raw;
const agrees = (r: OverlapRelation | undefined) => r === 'EXACT' || r === 'TIME_PARTIAL';

/**
 * Longest proven overlap between the end of the transcript so far and the start of the next screenshot: a contiguous
 * run where every pair agrees, differs only in a similar reading (CONFLICT), or — anchored by an agreeing neighbour —
 * sits at the same position with the same side and time (POSITIONAL). At least two pairs and the majority must agree.
 * Timestamps alone never prove anything: a POSITIONAL pair needs agreeing pairs around it.
 */
export function provenOverlap(out: Candidate[], msgs: Candidate[]): { k: number; relations: OverlapRelation[] } {
  for (let k = Math.min(out.length, msgs.length); k >= 2; k--) {
    const relations: OverlapRelation[] = [];
    let agree = 0;
    let ok = true;
    for (let i = 0; i < k; i++) {
      const a = out[out.length - k + i]; const b = msgs[i];
      let r: OverlapRelation = relation(a, b);
      if (r === 'DIFFERENT' && samePosition(a, b)) r = 'POSITIONAL';
      if (r === 'DIFFERENT') { ok = false; break; }
      relations.push(r);
      if (agrees(r)) agree++;
    }
    if (!ok || agree < 2 || agree * 2 < k) continue;
    if (relations.every((r, i) => r !== 'POSITIONAL' || agrees(relations[i - 1]) || agrees(relations[i + 1]))) return { k, relations };
  }
  return { k: 0, relations: [] };
}

export interface ImageExtraction { position: number; extraction: Extraction | null }
export interface OrderConflict { position: number; before: number }
export interface Reconstruction {
  messages: Candidate[]; notes: string[]; date_separators: { position: number; label: string }[];
  /** Evidence that a screenshot belongs before an earlier one: its END repeats the START of that screenshot. */
  order_conflicts: OrderConflict[];
}

/** Ordering evidence only — never a guess: screenshot j (later in the order) ends with a proven overlap of the start of
 * screenshot i (earlier), while i's end does not overlap j's start. */
export function orderConflicts(lists: { position: number; messages: Candidate[] }[]): OrderConflict[] {
  const out: OrderConflict[] = [];
  for (let j = 0; j < lists.length; j++) for (let i = 0; i < j; i++) {
    const a = lists[i]; const b = lists[j];
    if (provenOverlap(b.messages, a.messages).k >= 2 && provenOverlap(a.messages, b.messages).k === 0) out.push({ position: b.position, before: a.position });
  }
  return out;
}

/** Conservative reconstruction. Input extractions are never modified. */
export function reconstruct(images: ImageExtraction[]): Reconstruction {
  const out: Work[] = [];
  const notes: string[] = [];
  const dateSeparators: { position: number; label: string }[] = [];
  const forced: [Work, Work, string][] = []; // POSITIONAL pairs: kept separate, linked for decision
  const lists: { position: number; messages: Candidate[] }[] = [];
  for (const img of images) {
    const msgs: Work[] = [];
    let pendingDate: string | null = null;
    for (const raw of img.extraction?.messages ?? []) {
      if (isDateSeparator(raw)) { pendingDate = raw.text.trim(); dateSeparators.push({ position: img.position, label: pendingDate }); continue; }
      const m: Work = { ...structuredClone(raw), flags: [...(raw.flags ?? [])], sources: [{ position: img.position, box: raw.box ?? null }] };
      if (pendingDate && !m.date_label) m.date_label = pendingDate;
      pendingDate = null;
      msgs.push(m);
    }
    if (msgs.length) { msgs[0]._first = true; msgs[msgs.length - 1]._last = true; }
    lists.push({ position: img.position, messages: structuredClone(msgs) });
    const { k, relations } = provenOverlap(out, msgs);
    const inserts: [Work, Work][] = [];
    for (let i = 0; i < k; i++) {
      const target = out[out.length - k + i]; const m = msgs[i];
      const src = m.sources[0];
      if (relations[i] === 'POSITIONAL') {
        if (!m.date_label) m.date_label = target.date_label ?? null;
        inserts.push([target, m]);
        // the visible part of a cut-off bubble is the same message; anything else is a conflicting reading
        forced.push([target, m, fragmentRelation(m, target) === 'EXACT' ? 'DUPLICATE_CANDIDATE' : 'READING_CONFLICT']);
        continue;
      }
      if (relations[i] === 'CONFLICT' || target.readings) {
        target.readings ??= [{ position: target.sources[0].position, text: target.text, kind: target.kind }];
        target.readings.push({ position: src.position, text: m.text, kind: m.kind });
      }
      target.sources.push(src);
      if (relations[i] === 'CONFLICT') addFlag(target, 'READING_CONFLICT');
      else addFlag(target, 'DUPLICATE_OVERLAP');
      if (relations[i] === 'TIME_PARTIAL' && target.time_raw == null) target.time_raw = m.time_raw;
      if (!target.date_label && m.date_label) target.date_label = m.date_label;
      for (const f of m.flags) if (EVIDENCE_FLAGS.includes(f)) addFlag(target, f);
    }
    // chronological metadata: overlap messages take only labels this screenshot shows explicitly (above); after the
    // overlap a date carries forward. A screenshot without a proven overlap starts with an unknown date (never guessed
    // from another screenshot) until it shows its own separator.
    let carry: string | null = k > 0 ? out[out.length - 1].date_label ?? null : null;
    for (const m of msgs.slice(k)) { if (m.date_label) carry = m.date_label; else m.date_label = carry; }
    for (const [target, m] of inserts.reverse()) out.splice(out.indexOf(target) + 1, 0, m); // right after its counterpart
    out.push(...msgs.slice(k));
  }

  // safety pass: every possible duplicate or conflicting reading across screenshots becomes visible
  const parent = out.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const link = (i: number, j: number, flag: string) => { addFlag(out[i], flag); addFlag(out[j], flag); parent[find(j)] = find(i); };
  const disjoint = (a: Work, b: Work) => a.sources.every((s) => !b.sources.some((t) => t.position === s.position));
  for (const [x, y, flag] of forced) link(out.indexOf(x), out.indexOf(y), flag);
  // neighbours of a message on each screenshot that shows it (screenshot order of that screenshot's bubbles)
  const shown = new Map<number, Work[]>();
  for (const m of out) for (const s of m.sources) shown.set(s.position, [...(shown.get(s.position) ?? []), m]);
  const near = (m: Work, pos: number, d: -1 | 1) => { const l = shown.get(pos) ?? []; return l[l.indexOf(m) + d]; };
  const sameMessage = (x?: Work, y?: Work) => !!x && !!y && (x === y || ['EXACT', 'TIME_PARTIAL'].includes(relation(x, y)));
  /** A severe misreading: same side and visible time on two screenshots, and the bubble before or after it is the same
   * message on both screenshots. Timestamps alone never link two messages. */
  const anchored = (a: Work, b: Work) => samePosition(a, b) && a.sources.some((sa) => b.sources.some((sb) =>
    sameMessage(near(a, sa.position, -1), near(b, sb.position, -1)) || sameMessage(near(a, sa.position, 1), near(b, sb.position, 1))));
  for (let j = 0; j < out.length; j++) for (let i = 0; i < j; i++) {
    const a = out[i]; const b = out[j];
    if (!disjoint(a, b)) {
      if (relation(a, b) === 'EXACT') { addFlag(a, 'POSSIBLE_DUPLICATE'); addFlag(b, 'POSSIBLE_DUPLICATE'); } // genuine repeat on one screenshot
      continue;
    }
    const r = relation(a, b);
    if (r === 'EXACT' || r === 'TIME_PARTIAL') { link(i, j, 'DUPLICATE_CANDIDATE'); continue; }
    if (r === 'CONFLICT') { link(i, j, 'READING_CONFLICT'); continue; }
    const fr = [fragmentRelation(b, a), fragmentRelation(a, b)].find((x) => x !== 'DIFFERENT');
    if (fr === 'EXACT') link(i, j, 'DUPLICATE_CANDIDATE');
    else if (fr === 'CONFLICT' || anchored(a, b)) link(i, j, 'READING_CONFLICT');
  }
  const groupOf = new Map<number, string>();
  out.forEach((m, i) => {
    if (!REVIEW_FLAGS.some((f) => m.flags.includes(f))) return;
    const root = find(i);
    if (!groupOf.has(root)) groupOf.set(root, `g${groupOf.size + 1}`);
    m.review_group = groupOf.get(root);
  });
  if (groupOf.size) notes.push(`${groupOf.size} possible duplicate(s) or conflicting reading(s) across screenshots: the business must resolve each before confirming.`);
  if (images.length > 1 && out.some((m) => m.flags.includes('DUPLICATE_CANDIDATE')) && !out.some((m) => m.sources.length > 1)) {
    notes.push('No overlap between consecutive screenshots could be proven: they may be out of order or not overlapping.');
  }
  const order = orderConflicts(lists);
  for (const c of order) notes.push(`Screenshot ${c.position} seems to come before screenshot ${c.before}: its end repeats the start of screenshot ${c.before}. Check the order.`);
  return { messages: out.map(({ _first: _f, _last: _l, ...m }) => m), notes, date_separators: dateSeparators, order_conflicts: order };
}
