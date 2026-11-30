#!/usr/bin/env node
// Scores every scenario whose images all have a preserved, fingerprint-valid answer; never a PASS while any scenario
// is missing. Usage: node score-offline.mjs <checkpoints.jsonl|log> [more files...]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputsFingerprint, parseCheckpoints, usableCheckpoints } from './checkpoint.mjs';
import { assemble } from './merge.mjs';
import { validateExtraction } from './prompt.mjs';
import { messageDiff, score, SCORING_POLICY } from './score.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const unwrap = (c) => { const t = String(c ?? '').replace(/^﻿/, '').trim(); const m = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(t); return m ? m[1] : t; };

export function scoreCheckpoints(records, { fingerprint = inputsFingerprint(), scenarios = JSON.parse(readFileSync(join(HERE, 'benchmark-set.json'), 'utf8')).scenarios } = {}) {
  const { byImage, rejected } = usableCheckpoints(records, fingerprint);
  const results = []; let critical = 0; let fidelity = 0; let review = 0; let missing = 0; let invalid = 0;
  for (const id of scenarios) {
    const truth = JSON.parse(readFileSync(join(HERE, 'scenarios', `${id}.json`), 'utf8'));
    const recs = truth.images.map((im) => byImage.get(im.file));
    if (recs.some((r) => !r || r.image_sha256 !== truth.images.find((x) => x.file === r.image).sha256)) { missing++; results.push({ scenario: id, status: 'MISSING', images_preserved: recs.filter(Boolean).length, images_total: truth.images.length }); continue; }
    const parsed = recs.map((r) => { try { const x = JSON.parse(unwrap(r.raw_answer)); return validateExtraction(x).length ? null : x; } catch { return null; } });
    if (parsed.some((x) => !x)) { invalid++; results.push({ scenario: id, status: 'UNSCORED_INVALID_ANSWER' }); continue; }
    const transcript = assemble(truth.images.map((im, i) => ({ position: im.position, sha256: im.sha256, owner_role: truth.screenshot_owner_role, extraction: parsed[i] })));
    const s = score(truth, transcript, { policy: SCORING_POLICY });
    critical += s.critical.length; fidelity += (s.fidelity_errors ?? []).length; review += (s.requires_human_verification ?? []).length;
    results.push({ scenario: id, status: s.pass ? 'PASS' : 'FAIL', score: s, transcript, diff: messageDiff(truth, transcript),
      images: recs.map((r) => ({ image: r.image, run: r.run_id, seconds: r.seconds, prompt_tokens: r.prompt_tokens, completion_tokens: r.completion_tokens, cost_usd: r.cost_usd, request_id: r.request_id })) });
  }
  const accuracy = critical > 0 || invalid > 0 ? 'FAIL' : missing > 0 ? 'INCOMPLETE' : 'PASS';
  return { scoring_policy: SCORING_POLICY, inputs_fingerprint: fingerprint, accuracy_result: accuracy, scenarios_total: scenarios.length,
    scenarios_scored: results.filter((r) => r.score).length, scenarios_missing: missing, scenarios_invalid: invalid,
    critical_failures: critical, fidelity_errors: fidelity, messages_requiring_review: review, rejected_records: rejected, results };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error('usage: node score-offline.mjs <checkpoints.jsonl|job log> [...]'); process.exit(2); }
  const r = scoreCheckpoints(files.flatMap((f) => parseCheckpoints(readFileSync(f, 'utf8'))));
  console.log(JSON.stringify(r, null, 2));
}
