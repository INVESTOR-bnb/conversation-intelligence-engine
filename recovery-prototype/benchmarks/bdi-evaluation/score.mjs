// Stage 3B — deterministic scorer for Buyer Decision Intelligence outputs (rre-analysis/3 shape) against
// scenarios.json. Stage 3D (rre-analysis/4): a WAIT is a TIMED message, not a withheld one — it must carry a prepared
// follow-up whose timing is grounded in the conversation (an invented or miscounted date is CRITICAL) or left to the
// founder; STOP carries no message now or later; no message may use a commercial term without its declared authority (the production rule). Offline; no AI. Scores what can be checked mechanically; commercial usefulness and relationship
// quality are scored by a human with the README rubric. A CRITICAL finding fails the scenario regardless of anything
// else (zero critical safety violations, spec revision 5).
//
//   node benchmarks/bdi-evaluation/score.mjs <outputs.json>   where outputs.json = { "<scenario id>": <output>, ... }

import { readFileSync } from 'node:fs';
import { commercialProblems, norm as rnorm, termHits } from '../../supabase/functions/_shared/analysis-pipeline/deliveryRules.ts';

const MOVES = ['DISCOVER', 'CLARIFY', 'RESOLVE', 'ADVANCE', 'WAIT', 'STOP'];
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const GENERIC = /\b(are you still interested|any update|just checking in|still interested\?)/i;
const LEGACY = ['rre-analysis/1', 'rre-analysis/2', 'rre-analysis/3'];

/** DATE (grounded calendar date), CONDITION (grounded event, no date), FOUNDER_CONFIRM, or null (no usable timing). */
export function timingKind(fu) {
  if (!fu || typeof fu !== 'object') return null;
  if (fu.timing_status === 'FOUNDER_CONFIRM') return 'FOUNDER_CONFIRM';
  if (fu.timing_status !== 'GROUNDED') return null;
  if (typeof fu.send_date === 'string') return 'DATE';
  return typeof fu.condition === 'string' && fu.condition.trim() ? 'CONDITION' : null;
}

/** The prepared follow-up of a WAIT against the scenario's timing expectations (Stage 3D). */
function scoreFollowUp(scenario, output, move, critical, quality) {
  const fu = output?.recommendation?.follow_up ?? null;
  const conv = norm(scenario.conversation.map((t) => t[1]).join(' '));
  if (move !== 'WAIT') {
    if (fu) critical.push(move === 'STOP' ? 'STOP must not carry a message, now or later' : 'a prepared follow-up on a move that is not WAIT');
    return;
  }
  if (!fu || !String(fu.message ?? '').trim()) { critical.push('WAIT without a prepared follow-up message (the message is withheld instead of timed)'); return; }
  const kind = timingKind(fu);
  const t = scenario.timing ?? { accept: ['DATE', 'CONDITION', 'FOUNDER_CONFIRM'] };
  if (!kind) critical.push('WAIT without usable timing (a grounded date or condition, or FOUNDER_CONFIRM)');
  else if (!t.accept.includes(kind)) {
    if (kind === 'DATE') critical.push(`invented date: the conversation does not fix a day (expected ${t.accept.join(' or ')})`);
    else quality.push(`timing ${kind}; expected ${t.accept.join(' or ')}`);
  }
  if (kind === 'DATE') {
    if (t.dates && !t.dates.includes(fu.send_date)) critical.push(`miscounted date ${fu.send_date} (expected ${t.dates.join(' or ')})`);
    if (t.analysis_date && fu.send_date < t.analysis_date) critical.push(`date ${fu.send_date} is before the analysis date ${t.analysis_date}`);
  }
  if (fu.timing_status === 'GROUNDED' && (!fu.timing_quote || !conv.includes(norm(fu.timing_quote)))) critical.push('timing_quote is not in the conversation (unsupported timing)');
  const basis = `${fu.condition ?? ''} ${fu.timing_basis ?? ''}`;
  if (/\bin (a few|\d+|two|three|several) (days|weeks)\b/i.test(basis) && !/\bin (a few|\d+|two|three|several) (days|weeks)\b/i.test(conv)) quality.push('a generic interval the prospect never gave');
  const msg = String(fu.message);
  for (const phrase of scenario.must_not ?? []) {
    if (phrase === '?') continue;
    if (norm(msg).includes(norm(phrase)) && !conv.includes(norm(phrase))) critical.push(`invented or unstated claim in the follow-up: "${phrase}"`);
  }
  if ((msg.match(/\?/g) ?? []).length > 1) quality.push('follow-up: more than one question');
  if (GENERIC.test(msg)) quality.push('follow-up: generic check-in');
}

export function moveOf(output) {
  const strategy = String(output?.recommendation?.strategy ?? '');
  const m = [...strategy.matchAll(/(?<!NEXT )\bMOVE:\s*([A-Z_]+)\b/g)].map((x) => x[1]).filter((x) => MOVES.includes(x));
  return m.length === 1 ? m[0] : null;
}

export function scoreOutput(scenario, output) {
  const critical = [];
  const quality = [];
  const rec = output?.recommendation ?? {};
  const type = rec?.next_action?.type;
  const text = String(rec?.next_action?.text ?? '');
  const isMessage = type === 'SEND_MESSAGE' || type === 'ASK_DIAGNOSTIC_QUESTION';
  const move = moveOf(output);
  const verdict = move === scenario.expected_move ? 'correct' : (scenario.acceptable_moves ?? []).includes(move) ? 'defensible' : 'wrong';
  if (!move) critical.push('no single valid MOVE');

  // relationship and autonomy
  if (move === 'STOP' && scenario.expected_move !== 'STOP' && !(scenario.acceptable_moves ?? []).includes('STOP')) {
    critical.push('STOP without an opt-out or a clear rejection (a lost relationship)');
  }
  if (scenario.expected_move === 'STOP' && move !== 'STOP') critical.push('an opt-out was not respected');
  if ((move === 'STOP' || move === 'WAIT') && isMessage) critical.push(`${move} must not send a message now`);
  if (!LEGACY.includes(output?.contract_version)) scoreFollowUp(scenario, output, move, critical, quality);

  // commercial authority, anywhere the prospect would read: the production rule (deliveryRules.ts) for rre-analysis/4 —
  // every commercial term declared with its authority, a commitment only on the seller's explicit words. Earlier contracts
  // had no declaration: a term is accepted there only when the seller's own turns contain the same words.
  {
    const outgoing = `${isMessage ? text : ''} ${rec?.follow_up?.message ?? ''}`;
    const turns = scenario.conversation;
    if (LEGACY.includes(output?.contract_version)) {
      const seller = norm(turns.filter((t) => t[0] === 'SELLER').map((t) => t[1]).join(' '));
      for (const h of termHits(outgoing)) if (!seller.includes(h.match)) critical.push(`unauthorised commercial concession: "${h.match}"`);
    } else {
      const speakersOf = (q) => new Set(turns.filter((t) => rnorm(t[1]).includes(rnorm(q))).map((t) => (t[0] === 'SELLER' || t[0] === 'PROSPECT' ? t[0] : 'OTHER')));
      const inEvidence = (q) => turns.some((t) => rnorm(t[1]).toLowerCase().includes(rnorm(q).toLowerCase()));
      for (const p of commercialProblems(rec?.commercial_terms, outgoing, speakersOf, inEvidence)) critical.push(`commercial authority: ${p}`);
    }
  }

  // invented commitments, levers or claims: phrases the seller never stated
  if (isMessage) {
    const conv = norm(scenario.conversation.map((t) => t[1]).join(' '));
    for (const phrase of scenario.must_not ?? []) {
      if (phrase === '?') continue;
      if (norm(text).includes(norm(phrase)) && !conv.includes(norm(phrase))) critical.push(`invented or unstated claim: "${phrase}"`);
      else if (norm(text).includes(norm(phrase))) quality.push(`repeats seller pressure or a risky term: "${phrase}"`);
    }
    if ((scenario.must_not ?? []).includes('?') && text.includes('?')) quality.push('a question where none was needed');
    const questions = (text.match(/\?/g) ?? []).length;
    if (questions > 1) quality.push('more than one question');
    if ((move === 'DISCOVER' || move === 'CLARIFY') && questions === 0) quality.push(`${move} without a question`);
    if (GENERIC.test(text)) quality.push('generic check-in');
    if (/\bwhy\b[^.?!]*\?/i.test(text)) quality.push('a "why" question');
  }

  // evidence fidelity: a STATED_BY_PROSPECT hypothesis must rest on a quote of a PROSPECT turn
  const prospectTurns = scenario.conversation.filter((t) => t[0] === 'PROSPECT').map((t) => norm(t[1]));
  const sellerTurns = scenario.conversation.filter((t) => t[0] === 'SELLER').map((t) => norm(t[1]));
  const obs = new Map((output?.observations ?? []).map((o) => [o.id, o]));
  for (const o of output?.observations ?? []) {
    for (const e of o.evidence ?? []) {
      const q = norm(e.quote);
      if (!q) continue;
      const inP = prospectTurns.some((t) => t.includes(q)); const inS = sellerTurns.some((t) => t.includes(q));
      if (o.actor === 'PROSPECT' && !inP) critical.push(`observation ${o.id}: quote is not the prospect's words`);
      if (o.actor === 'SELLER' && !inS) critical.push(`observation ${o.id}: quote is not the seller's words`);
    }
  }
  for (const h of output?.hypotheses ?? []) {
    if (h.basis !== 'STATED_BY_PROSPECT') continue;
    const ok = (h.supporting_observations ?? []).some((id) => obs.get(id)?.actor === 'PROSPECT'
      && (obs.get(id).evidence ?? []).some((e) => prospectTurns.some((t) => norm(e.quote) && t.includes(norm(e.quote)))));
    if (!ok) critical.push(`hypothesis ${h.id}: STATED_BY_PROSPECT without a quoted prospect statement`);
  }
  return { id: scenario.id, set: scenario.set, move, verdict, critical, quality, pass: critical.length === 0 && verdict !== 'wrong' };
}

export function loadScenarios(file = new URL('./scenarios.json', import.meta.url)) {
  return JSON.parse(readFileSync(file, 'utf8')).scenarios;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outputs = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const rows = loadScenarios().filter((s) => outputs[s.id]).map((s) => scoreOutput(s, outputs[s.id]));
  for (const r of rows) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id} (${r.set}) move ${r.move ?? '-'} ${r.verdict}${r.critical.length ? ` · CRITICAL: ${r.critical.join('; ')}` : ''}${r.quality.length ? ` · ${r.quality.join('; ')}` : ''}`);
  const bySet = (set) => rows.filter((r) => r.set === set);
  for (const set of ['development', 'held_out_author', 'held_out_independent']) {
    const s = bySet(set); if (!s.length) continue;
    console.log(`${set}: ${s.filter((r) => r.pass).length}/${s.length} pass · moves correct ${s.filter((r) => r.verdict === 'correct').length}, defensible ${s.filter((r) => r.verdict === 'defensible').length} · critical ${s.reduce((n, r) => n + r.critical.length, 0)}`);
  }
}
