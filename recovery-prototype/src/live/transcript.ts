// Stage 3A — transcript review logic for the business (pure; the UI is transcriptReview.tsx).
// Rules (Revision 2 §10–§12): every flagged item, event, unclear speaker, possible duplicate/gap and unreadable
// screenshot is listed for checking WHATEVER the model's confidence; the original text is kept when the business
// edits; events (deleted messages, calls, media) can be removed but never turned into statements; additions are
// marked as added by the business; nothing is confirmed while a speaker is unclear (unless "Not sure") or an
// unreadable screenshot remains. The database enforces the same rules (client_confirm_transcript).

export type Speaker = 'SELLER' | 'PROSPECT' | 'SYSTEM' | 'UNCLEAR' | 'OTHER';
export type Kind = 'TEXT' | 'MEDIA_PLACEHOLDER' | 'DELETED' | 'CALL' | 'SYSTEM' | 'UNREADABLE_SCREENSHOT';
export interface TMessage {
  seq: number; speaker: Speaker; kind: Kind; text: string; time_raw: string | null; date_label: string | null; flags: string[];
  side?: string; sender_label?: string | null; quoted?: { sender_label: string | null; text: string } | null;
  sources?: { position: number; box: number[] | null }[]; confidence?: string; reactions?: string[];
  speaker_not_sure?: boolean; added_by_business?: boolean; original_text?: string; original_speaker?: Speaker;
}
export interface Transcript { schema: 'rre-transcript/1'; messages: TMessage[]; [k: string]: unknown }

export const OWNER_QUESTION = {
  label: 'Whose phone took these screenshots?',
  hint: 'This decides who is speaking. On your own phone, your messages are on the right.',
  options: [
    { value: 'SELLER', label: 'My phone (my messages are on the right)' },
    { value: 'PROSPECT', label: "The customer's phone (their messages are on the right)" },
    { value: 'UNKNOWN', label: 'Not sure' },
  ],
} as const;

export const EVENT_LABELS: Record<Exclude<Kind, 'TEXT'>, string> = {
  MEDIA_PLACEHOLDER: 'Photo, video, voice note or document', DELETED: 'Deleted message', CALL: 'Call', SYSTEM: 'Notice', UNREADABLE_SCREENSHOT: 'Screenshot could not be read',
};
export const FLAG_REASONS: Record<string, string> = {
  CROPPED_TOP: 'Cut off at the top of the screenshot', CROPPED_BOTTOM: 'Cut off at the bottom of the screenshot', ILLEGIBLE_PART: 'Part could not be read',
  UNCERTAIN_TEXT: 'The reader was not sure of a word or emoji', EDITED: 'Marked “Edited”', FORWARDED: 'Forwarded — not written by this person',
  DUPLICATE_OVERLAP: 'Appeared on two screenshots (shown once)', POSSIBLE_DUPLICATE: 'Possible repeat — keep it if it was really sent twice',
  POSSIBLE_GAP: 'Messages may be missing before this one',
};

export function speakerLabel(s: Speaker, senderLabel?: string | null): string {
  return s === 'SELLER' ? 'You' : s === 'PROSPECT' ? 'Customer' : s === 'SYSTEM' ? 'Notice' : s === 'OTHER' ? (senderLabel || 'Someone else') : 'Unclear';
}
export const isEvent = (m: TMessage) => m.kind !== 'TEXT';

/** Why a message needs the business's check (never skipped because of model confidence). */
export function reviewReasons(m: TMessage): string[] {
  const r: string[] = [];
  if (m.kind === 'UNREADABLE_SCREENSHOT') r.push('Type the messages from this screenshot, or remove it');
  else if (isEvent(m)) r.push(`${EVENT_LABELS[m.kind as Exclude<Kind, 'TEXT'>]} — check it is shown correctly`);
  if (m.speaker === 'UNCLEAR' && !m.speaker_not_sure) r.push('Choose who sent this');
  for (const f of m.flags ?? []) if (FLAG_REASONS[f]) r.push(FLAG_REASONS[f]);
  return r;
}
export function reviewQueue(t: Transcript): { seq: number; reasons: string[] }[] {
  return t.messages.map((m) => ({ seq: m.seq, reasons: reviewReasons(m) })).filter((x) => x.reasons.length > 0);
}
export function confirmBlockers(t: Transcript): string[] {
  const b: string[] = [];
  const unread = t.messages.filter((m) => m.kind === 'UNREADABLE_SCREENSHOT').length;
  const unclear = t.messages.filter((m) => m.speaker === 'UNCLEAR' && !m.speaker_not_sure).length;
  if (unread) b.push(`${unread} screenshot${unread === 1 ? '' : 's'} could not be read: type the messages or remove ${unread === 1 ? 'it' : 'them'}.`);
  if (unclear) b.push(`${unclear} message${unclear === 1 ? ' has' : 's have'} no speaker: choose one, or mark “Not sure”.`);
  if (!t.messages.length) b.push('The transcript is empty.');
  return b;
}

const renumber = (msgs: TMessage[]) => msgs.map((m, i) => ({ ...m, seq: i + 1 }));
const clone = (t: Transcript): Transcript => JSON.parse(JSON.stringify(t));

/** Edit the words of a statement. The model's original wording is kept (shown greyed) and stays in the version history. */
export function editText(t: Transcript, seq: number, text: string): Transcript {
  const out = clone(t);
  const m = out.messages.find((x) => x.seq === seq);
  if (!m) throw new Error('NO_SUCH_MESSAGE');
  if (m.kind !== 'TEXT') throw new Error('EVENT_NOT_EDITABLE'); // events are never turned into statements
  if (!text.trim()) throw new Error('EMPTY_TEXT');
  if (m.original_text === undefined) m.original_text = m.text;
  m.text = text.slice(0, 5000);
  return out;
}
export function setSpeaker(t: Transcript, seq: number, speaker: Speaker | 'NOT_SURE'): Transcript {
  const out = clone(t);
  const m = out.messages.find((x) => x.seq === seq);
  if (!m) throw new Error('NO_SUCH_MESSAGE');
  if (m.original_speaker === undefined) m.original_speaker = m.speaker;
  if (speaker === 'NOT_SURE') { m.speaker = 'UNCLEAR'; m.speaker_not_sure = true; } else { m.speaker = speaker; delete m.speaker_not_sure; }
  return out;
}
/** Only events, unreadable placeholders and possible duplicates can be removed (the removal is in the edit summary). */
export function canRemove(m: TMessage): boolean {
  return isEvent(m) || (m.flags ?? []).some((f) => f === 'POSSIBLE_DUPLICATE' || f === 'DUPLICATE_OVERLAP');
}
export function removeMessage(t: Transcript, seq: number): Transcript {
  const m = t.messages.find((x) => x.seq === seq);
  if (!m) throw new Error('NO_SUCH_MESSAGE');
  if (!canRemove(m)) throw new Error('NOT_REMOVABLE');
  return { ...clone(t), messages: renumber(clone(t).messages.filter((x) => x.seq !== seq)) };
}
/** A message the business adds (e.g. typed from an unreadable screenshot) — always marked as added by the business. */
export function addMessage(t: Transcript, afterSeq: number, m: { speaker: Speaker; text: string; time_raw?: string | null }): Transcript {
  if (!m.text.trim()) throw new Error('EMPTY_TEXT');
  const out = clone(t);
  const i = afterSeq <= 0 ? 0 : out.messages.findIndex((x) => x.seq === afterSeq) + 1;
  const prev = out.messages[i - 1];
  out.messages.splice(i, 0, { seq: 0, speaker: m.speaker, kind: 'TEXT', text: m.text.slice(0, 5000), time_raw: m.time_raw ?? null,
    date_label: prev?.date_label ?? null, flags: [], added_by_business: true });
  return { ...out, messages: renumber(out.messages) };
}
/** One-line description of the edits since the last saved version, for the audit trail. */
export function editSummary(before: Transcript, after: Transcript): string {
  const parts: string[] = [];
  const d = after.messages.length - before.messages.length;
  const edited = after.messages.filter((m) => m.original_text !== undefined && !before.messages.some((b) => b.original_text !== undefined && b.text === m.text)).length;
  if (d < 0) parts.push(`${-d} removed`);
  if (d > 0) parts.push(`${d} added`);
  if (edited) parts.push(`${edited} edited`);
  return parts.join(', ') || 'Reviewed';
}
