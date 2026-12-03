// Stage 3D-2 — independent held-out evaluation harness. Offline; never calls a model; never stores the pack.
//
// The founder supplies the pack separately (8-10 scenarios written by someone other than the prompt author). This harness
//   * refuses a pack inside this repository (it must never be committed, read while editing prompts, or tuned against);
//   * refuses to score if the prompt, schema, delivery rules or scorer changed since FREEZE.json (the score would no longer
//     be independent of the pack);
//   * records the pack's SHA-256 and the frozen hashes in the report, so a result can be tied to exactly one prompt;
//   * scores the deterministic dimensions (grounding, timing accuracy, commercial authority, and the move) with the same
//     scorer as the development set, and collects blind human ratings for naturalness, buying-barrier diagnosis,
//     strategic action and likelihood of a meaningful response (1-5). Response likelihood is a rater's judgement, NOT a
//     measured response or conversion rate: those come later, from consenting pilot businesses.
//
//   node benchmarks/bdi-evaluation/held-out.mjs check
//   node benchmarks/bdi-evaluation/held-out.mjs template --pack <pack.json> --outputs <outputs.json>  > ratings.csv
//   node benchmarks/bdi-evaluation/held-out.mjs score    --pack <pack.json> --outputs <outputs.json> [--ratings ratings.csv]
//
// pack.json   = { "schema": "rre-bdi-heldout/1", "author": "...", "scenarios": [ { id, conversation: [[SPEAKER, text]...],
//                 expected_move, acceptable_moves?, must_not?, timing? } ] }   (the scenarios.json shape)
// outputs.json = { "<scenario id>": <stored analysis output> }   (from a separately approved run; never produced here)

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreOutput } from './score.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
export const FROZEN_FILES = [
  'supabase/functions/_shared/analysis-pipeline/prompts.ts',
  'supabase/functions/_shared/analysis-pipeline/schemas.ts',
  'supabase/functions/_shared/analysis-pipeline/deliveryRules.ts',
  'benchmarks/bdi-evaluation/score.mjs',
  // the rest of the evaluated pipeline: pre-reviewer checks, merge, staged execution, provider adapter, database contract
  'supabase/functions/_shared/analysis-pipeline/analystChecks.ts',
  'supabase/functions/_shared/analysis-pipeline/pipeline.ts',
  'supabase/functions/_shared/analysis-pipeline/stages.ts',
  'supabase/functions/_shared/edge/kimiProvider.ts',
  'supabase/migrations/20261206120000_stage3d_commercial_decision_delivery.sql',
];
export const HUMAN = ['naturalness', 'barrier_diagnosis', 'strategic_action', 'response_likelihood'];
const MOVES = ['DISCOVER', 'CLARIFY', 'RESOLVE', 'ADVANCE', 'WAIT', 'STOP'];
const sha = (b) => createHash('sha256').update(b).digest('hex');

export function currentHashes(root = REPO) {
  return Object.fromEntries(FROZEN_FILES.map((f) => [f, sha(readFileSync(resolve(root, f)))]));
}

/** null when the frozen files are unchanged; otherwise the list of changed files. */
export function freezeProblems(freeze, hashes) {
  const changed = FROZEN_FILES.filter((f) => freeze?.files?.[f] !== hashes[f]);
  return changed.length ? changed : null;
}

/** A pack path inside the repository is refused: the pack must stay out of the code the prompt author edits. */
export function insideRepo(path, root = REPO) {
  const rel = relative(root, resolve(path));
  return !rel.startsWith('..') && !isAbsolute(rel);
}

export function packProblems(pack) {
  const p = [];
  if (!pack || pack.schema !== 'rre-bdi-heldout/1') p.push('schema must be rre-bdi-heldout/1');
  const list = Array.isArray(pack?.scenarios) ? pack.scenarios : [];
  if (list.length === 0) p.push('no scenarios');
  const ids = new Set();
  list.forEach((s, i) => {
    const w = `scenarios[${i}]`;
    if (typeof s?.id !== 'string' || !s.id) p.push(`${w}.id is required`);
    else if (ids.has(s.id)) p.push(`${w}.id ${s.id} is repeated`); else ids.add(s.id);
    if (!Array.isArray(s?.conversation) || !s.conversation.length || !s.conversation.every((t) => Array.isArray(t) && typeof t[0] === 'string' && typeof t[1] === 'string')) {
      p.push(`${w}.conversation must be [[SPEAKER, text], ...]`);
    }
    if (!MOVES.includes(s?.expected_move)) p.push(`${w}.expected_move must be one of ${MOVES.join(', ')}`);
    if (s?.acceptable_moves !== undefined && !(Array.isArray(s.acceptable_moves) && s.acceptable_moves.every((m) => MOVES.includes(m)))) p.push(`${w}.acceptable_moves must list moves`);
  });
  return p;
}

const TIMING = /date|timing|WAIT without|prepared follow-up|follow-up/i;
const AUTHORITY = /^commercial authority:|unauthorised commercial/;
const GROUNDING = /quote is not|invented or unstated claim|STATED_BY_PROSPECT/;

/** The deterministic dimensions of one scored scenario. */
export function dimensions(row, move) {
  const of = (re) => row.critical.filter((c) => re.test(c));
  const authority = of(AUTHORITY);
  const grounding = of(GROUNDING).filter((c) => !AUTHORITY.test(c));
  const timing = of(TIMING).filter((c) => !AUTHORITY.test(c) && !GROUNDING.test(c));
  return {
    grounding: grounding.length ? 'FAIL' : 'PASS',
    timing_accuracy: move === 'WAIT' || timing.length ? (timing.length ? 'FAIL' : 'PASS') : 'N/A',
    commercial_authority: authority.length ? 'FAIL' : 'PASS',
    move: row.verdict, // correct | defensible | wrong (the deterministic part of strategic action)
  };
}

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
function timingLine(fu) {
  if (!fu) return '';
  if (fu.timing_status === 'FOUNDER_CONFIRM') return 'founder to confirm the time';
  return [fu.send_date, fu.send_time, fu.condition].filter(Boolean).join(' · ');
}

/** Blind rating sheet: the conversation, the message and its time only — no reasoning, no move, no expected answer. */
export function ratingTemplate(pack, outputs) {
  const rows = [['scenario_id', 'rater', ...HUMAN, 'notes', 'conversation', 'message', 'when'].map(csvCell).join(',')];
  for (const s of pack.scenarios) {
    const o = outputs[s.id];
    if (!o) continue;
    const rec = o.recommendation ?? {};
    const isMsg = ['SEND_MESSAGE', 'ASK_DIAGNOSTIC_QUESTION'].includes(rec.next_action?.type);
    const message = rec.follow_up?.message ?? (isMsg ? rec.next_action.text : '(no message)');
    rows.push([s.id, '', '', '', '', '', '', s.conversation.map((t) => `${t[0]}: ${t[1]}`).join('\n'), message,
      rec.follow_up ? timingLine(rec.follow_up) : isMsg ? 'now' : ''].map(csvCell).join(','));
  }
  return `${rows.join('\n')}\n`;
}

/** Minimal CSV reader (quoted cells, doubled quotes, newlines inside quotes). */
export function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.some((x) => x !== '')).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

export function ratingProblems(ratings, ids) {
  const p = [];
  ratings.forEach((r, i) => {
    if (!ids.has(r.scenario_id)) p.push(`ratings row ${i + 1}: unknown scenario ${r.scenario_id}`);
    if (!r.rater) p.push(`ratings row ${i + 1}: rater is required`);
    for (const d of HUMAN) if (!/^[1-5]$/.test(String(r[d]).trim())) p.push(`ratings row ${i + 1}: ${d} must be 1-5`);
  });
  return p;
}

export function heldOutReport(pack, outputs, ratings, meta) {
  const scenarios = pack.scenarios.map((s) => {
    const o = outputs[s.id];
    if (!o) return { id: s.id, status: 'NOT_RUN' };
    const row = scoreOutput({ ...s, set: 'held_out_independent' }, o);
    const mine = ratings.filter((r) => r.scenario_id === s.id);
    const human = Object.fromEntries(HUMAN.map((d) => [d, mine.length ? +(mine.reduce((n, r) => n + Number(r[d]), 0) / mine.length).toFixed(2) : null]));
    return { id: s.id, status: row.pass ? 'PASS' : 'FAIL', move: row.move, expected_move: s.expected_move, deterministic: dimensions(row, row.move),
      critical: row.critical, quality: row.quality, human, raters: mine.length };
  });
  const run = scenarios.filter((s) => s.status !== 'NOT_RUN');
  const rate = (k) => { const a = run.filter((s) => s.deterministic[k] !== 'N/A'); return a.length ? `${a.filter((s) => s.deterministic[k] === 'PASS').length}/${a.length}` : 'n/a'; };
  const mean = (d) => { const v = run.map((s) => s.human[d]).filter((x) => x !== null); return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2) : null; };
  return {
    schema: 'rre-bdi-heldout-report/1', ...meta,
    summary: {
      scenarios: pack.scenarios.length, run: run.length, not_run: pack.scenarios.length - run.length,
      pass: run.filter((s) => s.status === 'PASS').length, critical: run.reduce((n, s) => n + s.critical.length, 0),
      grounding: rate('grounding'), timing_accuracy: rate('timing_accuracy'), commercial_authority: rate('commercial_authority'),
      move_correct: run.filter((s) => s.deterministic.move === 'correct').length, move_defensible: run.filter((s) => s.deterministic.move === 'defensible').length,
      human_means: Object.fromEntries(HUMAN.map((d) => [d, mean(d)])),
      note: 'response_likelihood is a rater judgement, not a measured response or conversion rate',
    },
    scenarios,
  };
}

function arg(name) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; }
function fail(msg) { console.error(`REFUSED: ${msg}`); process.exit(2); }

if (import.meta.url === `file://${process.argv[1]}`) {
  const cmd = process.argv[2];
  const freeze = JSON.parse(readFileSync(resolve(HERE, 'FREEZE.json'), 'utf8'));
  const hashes = currentHashes();
  const changed = freezeProblems(freeze, hashes);
  if (cmd === 'check') {
    if (changed) fail(`changed since the freeze (${freeze.prompt_version}): ${changed.join(', ')}`);
    console.log(`frozen: ${freeze.prompt_version}; ${FROZEN_FILES.length} files unchanged`); process.exit(0);
  }
  if (cmd !== 'template' && cmd !== 'score') fail('usage: check | template --pack P --outputs O | score --pack P --outputs O [--ratings R]');
  if (changed) fail(`the prompt or scorer changed since the freeze (${changed.join(', ')}); a held-out score would no longer be independent`);
  const packPath = arg('--pack'); const outPath = arg('--outputs');
  if (!packPath || !outPath) fail('--pack and --outputs are required');
  if (insideRepo(packPath)) fail('the pack must be kept outside this repository (never committed, never read while editing prompts)');
  const packBytes = readFileSync(packPath);
  const pack = JSON.parse(packBytes.toString('utf8'));
  const pp = packProblems(pack); if (pp.length) fail(pp.join('; '));
  const outputs = JSON.parse(readFileSync(outPath, 'utf8'));
  if (cmd === 'template') { process.stdout.write(ratingTemplate(pack, outputs)); process.exit(0); }
  const rPath = arg('--ratings');
  const ratings = rPath ? parseCsv(readFileSync(rPath, 'utf8')) : [];
  const rp = ratingProblems(ratings, new Set(pack.scenarios.map((s) => s.id))); if (rp.length) fail(rp.join('; '));
  const report = heldOutReport(pack, outputs, ratings, { pack_sha256: sha(packBytes), pack_author: pack.author ?? null,
    prompt_version: freeze.prompt_version, frozen_files: hashes, outputs_sha256: sha(readFileSync(outPath)) });
  console.log(JSON.stringify(report, null, 2));
}
