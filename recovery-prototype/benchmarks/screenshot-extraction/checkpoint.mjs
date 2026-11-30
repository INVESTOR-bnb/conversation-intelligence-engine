// Checkpoint records: one per completed (or failed) paid request, written BEFORE the next request starts, to two
// channels: the job log (synchronous write; GitHub keeps partial logs of failed, cancelled and timed-out jobs) and a
// JSONL file uploaded as a workflow artifact by an always() step. Offline recovery and scoring read either channel.
import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CHECKPOINT_SCHEMA = 'rre-vision-checkpoint/1';
export const LINE_PREFIX = 'RRE_CHECKPOINT ';
const sha = (s) => createHash('sha256').update(s).digest('hex');

/**
 * Fingerprint of the frozen INPUTS that determine a response (prompt text and schema, model, scoring policy, every image
 * and ground-truth hash). Harness code is deliberately excluded, so a harness fix does not invalidate preserved answers
 * produced from identical inputs; any change to an input does.
 */
export function inputsFingerprint(freeze = JSON.parse(readFileSync(join(HERE, 'benchmark-freeze.json'), 'utf8'))) {
  const inputs = Object.fromEntries(Object.entries(freeze.files).filter(([f]) => f.startsWith('images/') || f.startsWith('scenarios/')).sort());
  return sha(JSON.stringify({ prompt_version: freeze.prompt_version, prompt_sha256: freeze.prompt_sha256, scoring_policy: freeze.scoring_policy, model: freeze.model, inputs }));
}

/** Writes one record to stdout (synchronously) and appends it to the checkpoint file with fsync. */
export function writeCheckpoint(record, file) {
  const line = JSON.stringify({ schema: CHECKPOINT_SCHEMA, ...record });
  writeSync(1, `${LINE_PREFIX}${line}\n`);
  if (file) {
    const fd = openSync(file, 'a');
    try { writeSync(fd, `${line}\n`); fsyncSync(fd); } finally { closeSync(fd); }
  }
  return line;
}

/** Records from a downloaded job log (timestamps allowed before the prefix) or from a JSONL artifact. */
export function parseCheckpoints(text) {
  const out = [];
  for (const raw of String(text).split('\n')) {
    const i = raw.indexOf(LINE_PREFIX);
    const body = i >= 0 ? raw.slice(i + LINE_PREFIX.length) : raw.trim().startsWith('{') ? raw.trim() : null;
    if (!body) continue;
    try { const r = JSON.parse(body); if (r?.schema === CHECKPOINT_SCHEMA) out.push(r); } catch { /* not a record */ }
  }
  return out;
}

/** Valid, de-duplicated SUCCESS records for the given fingerprint; others are reported, never merged. */
export function usableCheckpoints(records, fingerprint) {
  const byImage = new Map(); const rejected = [];
  for (const r of records) {
    if (r.status !== 'OK') continue;
    if (r.inputs_fingerprint !== fingerprint) { rejected.push({ image: r.image, reason: 'inputs fingerprint differs' }); continue; }
    if (typeof r.raw_answer !== 'string' || typeof r.image_sha256 !== 'string') { rejected.push({ image: r.image, reason: 'incomplete record' }); continue; }
    if (!byImage.has(r.image)) byImage.set(r.image, r);
  }
  return { byImage, rejected };
}
