#!/usr/bin/env node
// Recovers checkpoint records from a downloaded job log or the run's artifact (JSONL) into
// results/checkpoints/<authorisation>-run<run_id>.jsonl, keeping only records whose inputs fingerprint matches the
// current frozen inputs (others are listed and dropped). Offline; no network. Usage: node recover.mjs <file> [...]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inputsFingerprint, parseCheckpoints } from './checkpoint.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export function recover(texts, { fingerprint = inputsFingerprint(), outDir = join(HERE, 'results', 'checkpoints') } = {}) {
  const records = texts.flatMap((t) => parseCheckpoints(t));
  const keep = records.filter((r) => r.inputs_fingerprint === fingerprint);
  const dropped = records.filter((r) => r.inputs_fingerprint !== fingerprint).map((r) => ({ image: r.image, reason: 'inputs fingerprint differs' }));
  const groups = new Map();
  for (const r of keep) { const k = `${r.authorization}-run${r.run_id}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
  mkdirSync(outDir, { recursive: true });
  const files = [];
  for (const [k, rs] of groups) {
    const seen = new Set(); const uniq = rs.filter((r) => { const id = `${r.image}|${r.status}|${r.request_id}|${r.at}`; if (seen.has(id)) return false; seen.add(id); return true; });
    const f = join(outDir, `${k}.jsonl`); writeFileSync(f, uniq.map((r) => JSON.stringify(r)).join('\n') + '\n'); files.push({ file: f, records: uniq.length });
  }
  return { records: records.length, kept: keep.length, dropped, files };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = process.argv.slice(2);
  if (!fs.length) { console.error('usage: node recover.mjs <job log|artifact jsonl> [...]'); process.exit(2); }
  console.log(JSON.stringify(recover(fs.map((f) => readFileSync(f, 'utf8'))), null, 2));
}
