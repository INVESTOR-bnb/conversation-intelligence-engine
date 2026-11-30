// Deterministic assembly of per-image extractions into one transcript — TypeScript port of the FROZEN
// benchmarks/screenshot-extraction/merge.mjs (identical overlap, duplicate and speaker rules; a unit test replays
// benchmark runs 58 + 60 through both and requires identical output), plus two RRE additions that run AFTER the
// frozen assembly and never remove anything:
//   - POSSIBLE_GAP on the first message of an image that did not overlap the previous one and starts under a
//     different date label, or is cut off at the top (messages may be missing in between);
//   - a placeholder message (kind UNREADABLE_SCREENSHOT) for an image that could not be read; the business must type
//     or remove it before confirming.
// Since the run-71 validation, NEW drafts (buildDraftTranscript) use the conservative reconstruction in reconcile.ts
// instead of the frozen exact-text overlap rule; assemble() is kept unchanged as the frozen benchmark reference.
import type { ExtractedMessage, Extraction } from './prompt.ts';
import { reconstruct } from './reconcile.ts';

export type OwnerRole = 'SELLER' | 'PROSPECT' | 'UNKNOWN';
export type Speaker = 'SELLER' | 'PROSPECT' | 'SYSTEM' | 'UNCLEAR' | 'OTHER';
type Src = { position: number; box: number[] | null };
type Work = ExtractedMessage & { sources: Src[] };
export interface TranscriptMessage {
  seq: number; speaker: Speaker; side: string; sender_label: string | null; kind: string; text: string; time_raw: string | null;
  date_label: string | null; quoted: { sender_label: string | null; text: string } | null; flags: string[]; sources: Src[];
  confidence: string; speaker_not_sure?: boolean; added_by_business?: boolean;
  /** Both readings when two screenshots disagree about this bubble (READING_CONFLICT). */
  readings?: { position: number; text: string; kind: string }[];
  /** Messages that may be the same message (DUPLICATE_CANDIDATE / READING_CONFLICT) share a group until resolved. */
  review_group?: string; review_resolved?: boolean;
}
export interface Transcript {
  schema: 'rre-transcript/1'; screenshot_owner_role: OwnerRole; chat_type: string; verification_required: true;
  images: { position: number; sha256: string; owner_role: OwnerRole; theme: string; readable: string }[];
  messages: TranscriptMessage[]; notes: string[];
  /** The screenshot positions (upload numbers) in the order this draft was built from. */
  screenshot_order?: number[];
  /** Evidence that a screenshot belongs before an earlier one; confirmation is blocked until resolved. */
  order_conflicts?: { position: number; before: number }[];
  /** The business states the order is right despite order_conflicts. */
  order_confirmed?: boolean;
}
export interface ImageInput { position: number; sha256: string; owner_role: OwnerRole; extraction: Extraction | null }

const same = (a: ExtractedMessage, b: ExtractedMessage) => a.side === b.side && a.text === b.text && (a.time_raw ?? null) === (b.time_raw ?? null) && a.kind === b.kind;

export function speakerFor(side: string, ownerRole: string, chatType: string, senderLabel: string | null): Speaker {
  if (side === 'CENTER') return 'SYSTEM';
  if (side === 'UNCLEAR' || !['SELLER', 'PROSPECT'].includes(ownerRole)) return 'UNCLEAR';
  if (side === 'RIGHT') return ownerRole as Speaker;
  if (chatType === 'GROUP') return senderLabel ? 'OTHER' : 'UNCLEAR';
  if (chatType !== 'ONE_TO_ONE') return 'UNCLEAR';
  return ownerRole === 'SELLER' ? 'PROSPECT' : 'SELLER';
}

/** Largest k ≥ 2 such that the last k of a equal the first k of b; 0 if none. */
export function boundaryOverlap(a: ExtractedMessage[], b: ExtractedMessage[]): number {
  for (let k = Math.min(a.length, b.length); k >= 2; k--) {
    let ok = true;
    for (let i = 0; i < k; i++) if (!same(a[a.length - k + i], b[i])) { ok = false; break; }
    if (ok) return k;
  }
  return 0;
}

/** The frozen assembly, unchanged in behaviour. Only images with an extraction take part. */
export function assemble(images: ImageInput[]): Transcript {
  const owners = [...new Set(images.map((i) => i.owner_role))];
  const mixed = owners.length !== 1;
  const owner: OwnerRole = mixed ? 'UNKNOWN' : owners[0];
  const chatTypes = [...new Set(images.map((i) => i.extraction?.chat_type ?? 'UNCLEAR'))];
  const chatType = chatTypes.length === 1 ? chatTypes[0] : 'UNCLEAR';
  const notes: string[] = [];
  if (mixed) notes.push('Screenshots declare different owners; mixed ownership is not supported, so every speaker is UNCLEAR.');
  if (owner === 'UNKNOWN' && !mixed) notes.push('Screenshot owner not declared: every speaker is UNCLEAR.');
  const out: Work[] = [];
  let prev: Work[] | null = null;
  for (const img of images) {
    const msgs: Work[] = (img.extraction?.messages ?? []).map((m) => ({ ...m, sources: [{ position: img.position, box: m.box ?? null }] }));
    let start = 0;
    if (prev) {
      const k = boundaryOverlap(prev, msgs);
      if (k) {
        for (let i = 0; i < k; i++) {
          const target = out[out.length - k + i];
          target.sources.push(msgs[i].sources[0]);
          if (!target.flags.includes('DUPLICATE_OVERLAP')) target.flags.push('DUPLICATE_OVERLAP');
        }
        start = k;
      }
    }
    for (const m of msgs.slice(start)) out.push({ ...m, flags: [...(m.flags ?? [])] });
    prev = msgs;
  }
  for (let i = 0; i < out.length; i++) for (let j = 0; j < i; j++) {
    if (same(out[i], out[j])) for (const x of [out[i], out[j]]) if (!x.flags.includes('POSSIBLE_DUPLICATE')) x.flags.push('POSSIBLE_DUPLICATE');
  }
  return finish(images, out, { owner, chatType, mixed, notes });
}

function context(images: ImageInput[]) {
  const owners = [...new Set(images.map((i) => i.owner_role))];
  const mixed = owners.length !== 1;
  const owner: OwnerRole = mixed ? 'UNKNOWN' : owners[0];
  const chatTypes = [...new Set(images.map((i) => i.extraction?.chat_type ?? 'UNCLEAR'))];
  const chatType = chatTypes.length === 1 ? chatTypes[0] : 'UNCLEAR';
  const notes: string[] = [];
  if (mixed) notes.push('Screenshots declare different owners; mixed ownership is not supported, so every speaker is UNCLEAR.');
  if (owner === 'UNKNOWN' && !mixed) notes.push('Screenshot owner not declared: every speaker is UNCLEAR.');
  return { owner, chatType, mixed, notes };
}

function finish(images: ImageInput[], out: (ExtractedMessage & { sources: Src[] })[], c: { owner: OwnerRole; chatType: string; mixed: boolean; notes: string[] },
  propagateDates = true): Transcript {
  let date: string | null = null;
  const messages = out.map((m, i) => {
    if (m.date_label || !propagateDates) date = m.date_label ?? null;
    const { box: _box, ...rest } = m;
    return { ...rest, seq: i + 1, date_label: m.date_label ?? date, speaker: c.mixed ? 'UNCLEAR' as Speaker : speakerFor(m.side, c.owner, c.chatType, m.sender_label ?? null) };
  });
  return {
    schema: 'rre-transcript/1', screenshot_owner_role: c.owner, chat_type: c.chatType, verification_required: true,
    images: images.map((i) => ({ position: i.position, sha256: i.sha256, owner_role: i.owner_role, theme: i.extraction?.theme ?? 'UNCLEAR', readable: i.extraction?.readable ?? 'NO' })),
    messages: messages as TranscriptMessage[], notes: c.notes,
  };
}

/** Conservative assembly used for new drafts (reconcile.ts): proven overlaps only, every possible duplicate visible. */
export function assembleConservative(images: ImageInput[]): Transcript {
  const c = context(images);
  const r = reconstruct(images.map((i) => ({ position: i.position, extraction: i.extraction })));
  c.notes.push(...r.notes);
  const t = finish(images, r.messages, c, false); // dates were assigned per screenshot by reconstruct()
  return { ...t, order_conflicts: r.order_conflicts };
}

/**
 * The transcript RRE stores as draft v1: conservative assembly of the readable images, then POSSIBLE_GAP flags and
 * placeholders for unreadable images, in screenshot order. Empty TEXT messages are kept as "[unreadable]" with
 * ILLEGIBLE_PART (never dropped).
 */
export function buildDraftTranscript(images: ImageInput[]): Transcript {
  const readable = images.filter((i) => i.extraction);
  const t = assembleConservative(readable.length ? readable : images.slice(0, 1).map((i) => ({ ...i, extraction: { chat_type: 'UNCLEAR', theme: 'UNCLEAR', readable: 'NO', messages: [], notes: [] } as Extraction })));
  // POSSIBLE_GAP: first message of image n+1 that is not an overlap continuation
  for (let n = 1; n < readable.length; n++) {
    const pos = readable[n].position;
    const first = t.messages.find((m) => m.sources[0]?.position === pos);
    if (!first) continue;
    const continued = first.sources.length > 1; // part of a proven overlap
    const prevLast = [...t.messages].reverse().find((m) => m.sources[0]?.position === readable[n - 1].position);
    const dateChanged = prevLast && first.date_label !== prevLast.date_label;
    if (!continued && (dateChanged || first.flags.includes('CROPPED_TOP')) && !first.flags.includes('POSSIBLE_GAP')) first.flags.push('POSSIBLE_GAP');
  }
  for (const m of t.messages) {
    if (m.kind === 'TEXT' && m.text.trim() === '') { m.text = '[unreadable]'; if (!m.flags.includes('ILLEGIBLE_PART')) m.flags.push('ILLEGIBLE_PART'); }
  }
  // placeholders for unreadable images, placed by screenshot order
  const unreadable = images.filter((i) => !i.extraction).map((i) => i.position);
  if (unreadable.length) {
    const all: TranscriptMessage[] = [];
    const byPos = (p: number) => t.messages.filter((m) => m.sources[0]?.position === p);
    for (const img of images) {
      if (img.extraction) all.push(...byPos(img.position));
      else all.push({ seq: 0, speaker: 'UNCLEAR', side: 'UNCLEAR', sender_label: null, kind: 'UNREADABLE_SCREENSHOT', text: `Screenshot ${img.position} could not be read`,
        time_raw: null, date_label: null, quoted: null, flags: [], sources: [{ position: img.position, box: null }], confidence: 'LOW' });
    }
    t.messages = all.map((m, i) => ({ ...m, seq: i + 1 }));
    t.images = images.map((i) => t.images.find((x) => x.position === i.position) ?? { position: i.position, sha256: i.sha256, owner_role: i.owner_role, theme: 'UNCLEAR', readable: 'NO' });
    t.notes.push(`Screenshot(s) ${unreadable.join(', ')} could not be read: type the messages or remove the placeholder before confirming.`);
  }
  if (t.messages.length > 500) throw new Error('TRANSCRIPT_TOO_LONG');
  t.screenshot_order = images.map((i) => i.position);
  t.order_conflicts ??= [];
  return t;
}
