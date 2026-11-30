#!/usr/bin/env node
// Offline scorer for ARCHIVED validation answers (no network, no provider, no ledger change). Scores a checkpoint file
// with policy 1 or policy 2 over the fixtures the file contains. Historical results are never rewritten: this prints a
// diagnostic; the official result of a run is the one its own workflow printed and the ledger recorded.
//   node validation/real-android-v1/score-archive.mjs <checkpoints.jsonl> [--policy 1|2]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POLICY_1, POLICY_2, scoreWith } from './run-validation.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export function scoreArchive(file, policy) {
  const manifest = JSON.parse(readFileSync(join(HERE, 'fixtures-manifest.json'), 'utf8'));
  const records = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const images = manifest.fixtures.map((f) => f.file).filter((f) => records.some((r) => r.image === f));
  return scoreWith(policy, records, manifest, images);
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2];
  const p = process.argv.indexOf('--policy');
  const policy = p > 0 && process.argv[p + 1] === '2' ? POLICY_2 : POLICY_1;
  if (!file) { console.error('usage: score-archive.mjs <checkpoints.jsonl> [--policy 1|2]'); process.exit(2); }
  const r = scoreArchive(file, policy);
  console.log(`DIAGNOSTIC (not an official result) ${JSON.stringify(r.summary)}`);
  for (const l of r.lines) console.log(l);
}
