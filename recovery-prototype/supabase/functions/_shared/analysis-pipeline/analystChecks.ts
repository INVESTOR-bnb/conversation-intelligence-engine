// Stage 3B — deterministic checks of the ANALYST's answer, run BEFORE the paid reviewer call. They mirror rules of
// the database contract (private.analysis_output_problems) using the same wording, so an answer the contract would
// reject stops here without paying for a review. They never change the answer (no relabelling) and never accept
// anything the contract would refuse: the database stays the authoritative completion gate. Where a rule needs
// data the pipeline does not hold (the structured transcript), the check here is deliberately conservative: it
// flags only what is certainly wrong and leaves ambiguous cases to the database.

import type { LoadedEvidence } from './evidence.ts';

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

export function analystContractProblems(status: string, body: J, evidence: LoadedEvidence): string[] {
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
  return p;
}
