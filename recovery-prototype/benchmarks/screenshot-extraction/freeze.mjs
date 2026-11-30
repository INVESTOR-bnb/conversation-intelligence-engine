#!/usr/bin/env node
// Freeze manifest for the 13-image benchmark: SHA-256 of every input that determines the result (prompt text and
// schema, images, ground truth, assembly, scoring, validation, harness). The harness refuses a benchmark run if any
// file differs from benchmark-freeze.json. Regenerate only deliberately: node freeze.mjs --write (a reviewed commit).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXTRACT_PROMPT_VERSION, EXTRACT_SCHEMA, EXTRACT_SYSTEM, extractUser } from './prompt.mjs';
import { SCORING_POLICY } from './score.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const sha = (b) => createHash('sha256').update(b).digest('hex');
export const FROZEN_CODE = ['freeze.mjs', 'ratelimit.mjs', 'checkpoint.mjs', 'score-offline.mjs', 'recover.mjs', 'prompt.mjs', 'score.mjs', 'merge.mjs', 'imageCheck.mjs', 'kimi-harness.mjs', 'runGuard.mjs', 'render.mjs', 'scenarios.mjs', 'benchmark-set.json', 'transcript.schema.json'];

export function buildFreeze() {
  const set = JSON.parse(readFileSync(join(HERE, 'benchmark-set.json'), 'utf8')).scenarios;
  const files = {};
  for (const f of FROZEN_CODE) files[f] = sha(readFileSync(join(HERE, f)));
  let images = 0;
  for (const id of set) {
    const truthFile = `scenarios/${id}.json`;
    files[truthFile] = sha(readFileSync(join(HERE, truthFile)));
    for (const im of JSON.parse(readFileSync(join(HERE, truthFile), 'utf8')).images) { files[im.file] = sha(readFileSync(join(HERE, im.file))); images++; }
  }
  return {
    schema: 'rre-benchmark-freeze/1', prompt_version: EXTRACT_PROMPT_VERSION, scoring_policy: SCORING_POLICY, model: 'kimi-k3',
    prompt_sha256: sha(JSON.stringify({ system: EXTRACT_SYSTEM, schema: EXTRACT_SCHEMA, user: extractUser('{position}') })),
    scenarios: set.length, images, files,
  };
}

/** Differences between the committed manifest and the files as they are now (empty = frozen). */
export function freezeDifferences(manifest = JSON.parse(readFileSync(join(HERE, 'benchmark-freeze.json'), 'utf8'))) {
  const now = buildFreeze(); const diffs = [];
  for (const k of ['prompt_version', 'scoring_policy', 'model', 'prompt_sha256', 'scenarios', 'images']) if (manifest[k] !== now[k]) diffs.push(k);
  for (const f of new Set([...Object.keys(manifest.files ?? {}), ...Object.keys(now.files)])) if (manifest.files?.[f] !== now.files[f]) diffs.push(f);
  return diffs;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === '--write') { writeFileSync(join(HERE, 'benchmark-freeze.json'), JSON.stringify(buildFreeze(), null, 2) + '\n'); console.log('wrote benchmark-freeze.json'); }
  else { const d = freezeDifferences(); console.log(d.length ? `NOT FROZEN: ${d.join(', ')}` : 'frozen: every input matches benchmark-freeze.json'); process.exitCode = d.length ? 1 : 0; }
}
