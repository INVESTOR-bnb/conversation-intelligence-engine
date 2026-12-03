// Stage 3B — deterministic checks of the ANALYST's answer, run BEFORE the paid reviewer call. They mirror rules of
// the database contract (private.analysis_output_problems) using the same wording, so an answer the contract would
// reject stops here without paying for a review. They never change the answer (no relabelling) and never accept
// anything the contract would refuse: the database stays the authoritative completion gate. Where a rule needs
// data the pipeline does not hold (the structured transcript), the check here is deliberately conservative: it
// flags only what is certainly wrong and leaves ambiguous cases to the database.

import type { LoadedEvidence } from './evidence.ts';
import { commercialProblems, fullDate, timingQuoteProblems, type Speaker } from './deliveryRules.ts';

type J = Record<string, unknown>;
const obj = (v: unknown): J | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
/** private.ac_norm: collapse whitespace, trim. */
export const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

export const MOVES = ['DISCOVER', 'CLARIFY', 'RESOLVE', 'ADVANCE', 'WAIT', 'STOP'] as const;

// A confirmed screenshot transcript as rendered by private.render_transcript: one entry per message, each starting
// on a new line with "[n] LABEL". Message text can contain line breaks, so entries run until the next entry start.
const TRANSCRIPT_HEAD = /^RRE confirmed transcript v\d+ /;
const ENTRY = /^\[(\d+)\] (CUSTOMER|BUSINESS|SYSTEM|OTHER PERSON(?: \([^)\n]*\))?|UNCLEAR SPEAKER)(?= ·|$)/gm;
export function transcriptEntries(body: string): { speaker: 'PROSPECT' | 'SELLER' | 'OTHER'; text: string }[] | null {
  if (!TRANSCRIPT_HEAD.test(body)) return null;
  const starts = [...body.matchAll(ENTRY)];
  return starts.map((m, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index! : body.length;
    let seg = body.slice(m.index! + m[0].length, end);
    // a reply preview quotes someone else: drop it from this speaker's words
    seg = seg.replace(/ · replying to [^:\n]*: "[^"]*"/, '');
    return { speaker: m[2] === 'CUSTOMER' ? 'PROSPECT' : m[2] === 'BUSINESS' ? 'SELLER' : 'OTHER', text: norm(seg) };
  });
}

/**
 * Stage 3D-2 — a confirmed transcript entry as the database stores it: speaker, the chat date/time shown with it
 * (date_label + time_raw) and its text, recovered from the rendered line. Mirrors what private.cd_quote_speakers and
 * private.cd_written_date read from case_transcripts.
 */
export function transcriptDetail(body: string): { speaker: Speaker; when: string; text: string }[] | null {
  if (!TRANSCRIPT_HEAD.test(body)) return null;
  const starts = [...body.matchAll(ENTRY)];
  return starts.map((m, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index! : body.length;
    const seg = body.slice(m.index! + m[0].length, end).replace(/ · replying to [^:\n]*: "[^"]*"/, '');
    const when = /^ · (.*?)(?= · |$)/m.exec(seg)?.[1] ?? '';
    let text = '';
    const q = seg.indexOf(' · "');
    if (q >= 0) text = seg.slice(q + 4).replace(/ · reactions: [^\n]*\s*$/, '').replace(/\s+$/, '').replace(/"$/, '');
    else text = /screenshot shows: "([\s\S]*)"\)/.exec(seg)?.[1] ?? /unreadable screenshot \(([\s\S]*)\)/.exec(seg)?.[1] ?? '';
    return { speaker: (m[2] === 'CUSTOMER' ? 'PROSPECT' : m[2] === 'BUSINESS' ? 'SELLER' : 'OTHER') as Speaker, when, text };
  });
}

/** private.cd_quote_speakers: who wrote the evidence containing the quote (normalised whitespace, case-sensitive). */
export function quoteSpeakers(evidence: LoadedEvidence, quote: string): Set<Speaker> {
  const q = norm(quote);
  const out = new Set<Speaker>();
  if (!q) return out;
  for (const m of evidence.messages) {
    if (!norm(m.body).includes(q)) continue;
    const entries = transcriptDetail(m.body);
    if (entries) { for (const e of entries) if (norm(e.text).includes(q)) out.add(e.speaker); }
    else if (m.kind === 'RECOVERY_SENT') out.add('SELLER');
    else if (m.kind === 'PROSPECT_RESPONSE') out.add('PROSPECT');
    else out.add('UNKNOWN');
  }
  return out;
}

/**
 * private.cd_written_date: the day the quoted words were written, only when every occurrence carries the same full chat
 * date (a confirmed-transcript date label, or the timestamp that starts the line of a pasted chat). Otherwise null.
 */
export function writtenDate(evidence: LoadedEvidence, quote: string): string | null {
  const q = norm(quote).toLowerCase();
  const dates: string[] = [];
  let unknown = false;
  for (const m of evidence.messages) {
    if (!norm(m.body).toLowerCase().includes(q)) continue;
    const entries = transcriptDetail(m.body);
    const hits = entries
      ? entries.filter((e) => norm(e.text).toLowerCase().includes(q)).map((e) => fullDate(e.when))
      : m.kind === 'PASTED_CONVERSATION'
        ? m.body.split('\n').filter((l) => norm(l).toLowerCase().includes(q)).map((l) => fullDate(l))
        : [null];
    if (hits.length === 0) unknown = true;
    for (const d of hits) { if (d) dates.push(d); else unknown = true; }
  }
  return unknown || dates.length === 0 || new Set(dates).size !== 1 ? null : dates[0];
}

const FOLLOW_UP_KEYS = ['message', 'send_date', 'send_time', 'condition', 'timing_basis', 'timing_quote', 'timing_status'];

/** private.cd_date: a real calendar date written YYYY-MM-DD, else null. */
export function realDate(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}
/** The local calendar date (YYYY-MM-DD) of an instant in an IANA time zone. */
export function localDate(ms: number, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/**
 * Stage 3D (rre-analysis/4) — the prepared follow-up of a WAIT, before the review (the verdict is not known yet, so a
 * WAIT is judged as if the review will uphold it). Same rules and wording as private.cd_output_problems.
 */
export function followUpProblems(status: string, body: J, evidence: LoadedEvidence, ctx?: { nowMs: number; timeZone?: string }): string[] {
  const p: string[] = [];
  const rec = obj(body.recommendation);
  const type = obj(rec?.next_action)?.type;
  const fu = obj(rec?.follow_up);
  const wait = status === 'COMPLETE' && type === 'WAIT';
  if (rec && rec.follow_up !== undefined && rec.follow_up !== null && !fu) p.push('recommendation.follow_up must be an object or null');
  if (fu && !wait) p.push('recommendation.follow_up is only for MOVE: WAIT (a message prepared for later); STOP and every other move carry none');
  if (wait && !fu) p.push('MOVE: WAIT needs recommendation.follow_up: the prepared message and when to send it (date, or an event-based condition)');
  const corpus = evidence.messages.map((m) => norm(m.body).toLowerCase()).join(' ');
  if (fu) {
    const extra = Object.keys(fu).filter((k) => !FOLLOW_UP_KEYS.includes(k));
    if (extra.length > 0) p.push(`recommendation.follow_up: unexpected keys ${extra.join(', ')}`);
    const msg = typeof fu.message === 'string' ? fu.message : '';
    if (!text(fu.message, 1000) || msg.trim() === 'UNKNOWN') p.push('recommendation.follow_up.message is required (1-1000 characters)');
    else if ((msg.match(/\?/g) ?? []).length > 1) p.push('recommendation.follow_up.message asks more than one question');
    const st = fu.timing_status;
    if (st !== 'GROUNDED' && st !== 'FOUNDER_CONFIRM') p.push('recommendation.follow_up.timing_status must be GROUNDED or FOUNDER_CONFIRM');
    if (!text(fu.timing_basis, 500)) p.push('recommendation.follow_up.timing_basis is required: why this time, or what the founder must confirm (1-500 characters)');
    const date = typeof fu.send_date === 'string' ? realDate(fu.send_date) : null;
    if (fu.send_date != null && !date) p.push('recommendation.follow_up.send_date must be a real date YYYY-MM-DD or null');
    if (typeof fu.send_time === 'string') {
      if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(fu.send_time)) p.push('recommendation.follow_up.send_time must be HH:MM (24 h) or null');
      if (typeof fu.send_date !== 'string') p.push('recommendation.follow_up.send_time needs a send_date');
    }
    if (typeof fu.condition === 'string' && !text(fu.condition, 300)) p.push('recommendation.follow_up.condition must be 1-300 characters or null');
    if (st === 'FOUNDER_CONFIRM' && (typeof fu.send_date === 'string' || typeof fu.send_time === 'string')) {
      p.push('a timing the conversation does not fix is never guessed: FOUNDER_CONFIRM leaves send_date and send_time empty');
    }
    if (st === 'GROUNDED') {
      if (typeof fu.send_date !== 'string' && !text(fu.condition, 300)) p.push('GROUNDED timing needs a send_date or an event-based condition');
      if (!text(fu.timing_quote, 500)) p.push('GROUNDED timing needs timing_quote: the words in the conversation that fix the time');
      else if (!corpus.includes(norm(fu.timing_quote as string).toLowerCase())) p.push('recommendation.follow_up.timing_quote does not appear in the conversation');
      if (date && text(fu.timing_quote, 500) && corpus.includes(norm(fu.timing_quote as string).toLowerCase())) {
        p.push(...timingQuoteProblems(fu.timing_quote as string, date, writtenDate(evidence, fu.timing_quote as string)));
      }
      if (date && ctx) {
        const tz = ctx.timeZone ?? 'Africa/Lagos';
        const today = localDate(ctx.nowMs, tz);
        if (date < today) p.push(`recommendation.follow_up.send_date ${date} is before the analysis date in the business time zone (${tz})`);
      }
    }
  }
  const na = obj(rec?.next_action);
  const outgoing = `${fu && typeof fu.message === 'string' ? fu.message : ''} ${
    (type === 'SEND_MESSAGE' || type === 'ASK_DIAGNOSTIC_QUESTION') && typeof na?.text === 'string' ? na.text : ''}`;
  // commercial authority: every term in an outgoing message declared, and committed to only with verified seller authority
  p.push(...commercialProblems(rec?.commercial_terms, outgoing, (q) => quoteSpeakers(evidence, q),
    (q) => { const n = norm(q); return n.length > 0 && evidence.messages.some((m) => norm(m.body).includes(n)); }));
  return p;
}

export function analystContractProblems(status: string, body: J, evidence: LoadedEvidence, ctx?: { nowMs: number; timeZone?: string }): string[] {
  const p: string[] = [];
  const messages = new Map(evidence.messages.map((m) => [m.id, m.body]));
  const observations = arr(body.observations).map(obj);
  const hypotheses = arr(body.hypotheses).map(obj);
  const obsIds = observations.map((o) => o?.id);
  const hypIds = hypotheses.map((h) => h?.id);
  if (obsIds.some((i) => typeof i !== 'string' || !/^O[0-9]{1,3}$/.test(i)) || new Set(obsIds).size !== obsIds.length) {
    p.push('observation ids must be unique and look like O1, O2, ...');
  }
  if (hypIds.some((i) => typeof i !== 'string' || !/^H[0-9]{1,3}$/.test(i)) || new Set(hypIds).size !== hypIds.length) {
    p.push('hypothesis ids must be unique and look like H1, H2, ...');
  }
  const byId = new Map(observations.filter(Boolean).map((o) => [o!.id as string, o!]));

  // observations: quotes exist in the cited message; transcript quotes belong to the claimed speaker
  observations.forEach((o, i) => {
    if (!o) return;
    arr(o.evidence).forEach((e0, j) => {
      const e = obj(e0);
      if (e?.type !== 'MESSAGE' || typeof e.message_id !== 'string') return;
      const b = messages.get(e.message_id);
      if (b === undefined) { p.push(`observations[${i}].evidence[${j}]: message is not part of this analysis's evidence`); return; }
      if (!text(e.quote, 500)) { p.push(`observations[${i}].evidence[${j}]: a message reference needs a quote (1-500 characters)`); return; }
      const q = norm(e.quote as string);
      if (!norm(b).includes(q)) { p.push(`observations[${i}].evidence[${j}]: quote does not appear in the cited message`); return; }
      const entries = transcriptEntries(b);
      if (!entries || (o.actor !== 'PROSPECT' && o.actor !== 'SELLER')) return;
      const own = entries.some((x) => x.speaker === o.actor && x.text.includes(q));
      const other = entries.some((x) => x.speaker !== o.actor && x.text.includes(q));
      if (!own && other) {
        p.push(`observations[${i}].evidence[${j}]: the quote is not inside one ${o.actor === 'PROSPECT' ? 'CUSTOMER' : 'BUSINESS'} message of the transcript (actor ${o.actor})`);
      }
    });
  });

  // hypotheses (same rules and wording as the database contract)
  hypotheses.forEach((h, i) => {
    if (!h) return;
    const w = `hypotheses[${i}]`;
    const sup = arr(h.supporting_observations).filter((x): x is string => typeof x === 'string');
    const con = arr(h.contradicting_observations).filter((x): x is string => typeof x === 'string');
    const comp = arr(h.competing_hypotheses).filter((x): x is string => typeof x === 'string');
    if (sup.length === 0) p.push(`${w} rests on no observation; record it as an unknown instead`);
    if ([...sup, ...con].some((x) => !byId.has(x))) p.push(`${w} refers to an observation that does not exist`);
    if (comp.some((x) => !hypIds.includes(x) || x === h.id)) p.push(`${w}.competing_hypotheses must name other hypotheses`);
    if (h.basis === 'STATED_BY_PROSPECT') {
      const quoted = sup.some((s) => { const o = byId.get(s); return o?.actor === 'PROSPECT' && arr(o.evidence).some((e) => text(obj(e)?.quote, 500)); });
      if (!quoted) p.push(`${w} is not directly supported by a quoted prospect statement; label it HYPOTHESIS`);
    } else if (h.basis === 'HYPOTHESIS') {
      if (comp.length === 0) p.push(`${w} is a hypothesis and must name at least one competing hypothesis`);
      if (h.confidence === 'HIGH') p.push(`${w}: an unstated psychological hypothesis cannot be HIGH confidence`);
    } else {
      p.push(`${w}.basis must be STATED_BY_PROSPECT or HYPOTHESIS`);
    }
    if (h.confidence === 'HIGH' && con.length > 0) p.push(`${w}: HIGH confidence is impossible while observations contradict it`);
  });

  // one move, consistent with the recommendation (rre-analysis/3)
  const rec = obj(body.recommendation);
  const na = obj(rec?.next_action);
  const strategy = typeof rec?.strategy === 'string' ? rec.strategy : '';
  const type = na?.type; const pursue = rec?.pursue; const msg = typeof na?.text === 'string' ? na.text : '';
  if (status === 'COMPLETE' && strategy !== 'UNKNOWN') {
    const moves = [...strategy.matchAll(/(?<!NEXT )\bMOVE:\s*([A-Z_]+)\b/g)].map((m) => m[1]);
    if (moves.length !== 1 || !(MOVES as readonly string[]).includes(moves[0])) {
      p.push('recommendation.strategy must name exactly one MOVE: DISCOVER, CLARIFY, RESOLVE, ADVANCE, WAIT or STOP');
    } else {
      const m = moves[0];
      if (m === 'STOP' && (pursue !== 'DO_NOT_PURSUE' || type !== 'STOP_CONTACT')) p.push('MOVE: STOP needs DO_NOT_PURSUE and STOP_CONTACT');
      else if (m === 'WAIT' && type !== 'WAIT') p.push('MOVE: WAIT needs WAIT as the next action');
      else if ((m === 'DISCOVER' || m === 'CLARIFY') && (!['ASK_DIAGNOSTIC_QUESTION', 'SEND_MESSAGE'].includes(type as string) || !msg.includes('?'))) p.push(`MOVE: ${m} needs one question as the next action`);
      else if ((m === 'RESOLVE' || m === 'ADVANCE') && type !== 'SEND_MESSAGE') p.push(`MOVE: ${m} needs SEND_MESSAGE as the next action`);
      if (type === 'STOP_CONTACT' && m !== 'STOP') p.push('STOP_CONTACT needs MOVE: STOP');
      if (type === 'WAIT' && m !== 'WAIT') p.push('a WAIT next action needs MOVE: WAIT');
      if (['DISCOVER', 'CLARIFY', 'RESOLVE', 'ADVANCE'].includes(m) && (msg.match(/\?/g) ?? []).length > 1) p.push('the message asks more than one question');
    }
  }
  return [...p, ...followUpProblems(status, body, evidence, ctx)];
}
