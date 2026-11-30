// PROPOSAL MODEL — offline only; not runtime code. Models the server-side state machine of an extraction job
// (architect correction 2) so that closing Chrome, losing the network or suspending the browser can neither lose a
// completed checkpoint nor cause a duplicate paid request. Each method corresponds to ONE database transaction of
// the proposed SQL (conditional UPDATE … WHERE state = … RETURNING), so the same guarantees hold in Postgres.
//
// Invariants:
//   I1 a paid request is sent only by the invocation that won the atomic claim of that (image, attempt);
//   I2 at most one CLAIMED image per job and per provider at any time;
//   I3 DONE is terminal for an attempt; a DONE image is never claimed again;
//   I4 a claim older than the TTL becomes INTERRUPTED with its worst case HELD — never re-sent automatically;
//   I5 TTL > the function's hard wall-clock limit, so a live invocation cannot outlive its own claim;
//   I6 only the founder's explicit retry creates a new attempt (with a new reservation).

export class ExtractionStore {
  constructor({ ttlMs = 180_000 } = {}) { this.ttlMs = ttlMs; this.jobs = new Map(); this.byKey = new Map(); this.sends = []; this.seq = 0; }

  request(caseId, idempotencyKey, positions) {
    const k = `${caseId}:${idempotencyKey}`;
    if (this.byKey.has(k)) return this.byKey.get(k); // same key → same job (double tap, replay)
    if ([...this.jobs.values()].some((j) => j.caseId === caseId && j.status === 'ACTIVE')) return { refused: 'JOB_ALREADY_ACTIVE' };
    const id = `job-${++this.seq}`;
    const job = { id, caseId, status: 'ACTIVE', images: positions.map((position) => ({ position, attempt: 1, state: 'PENDING', claimedBy: null, claimedAt: null, held: false, answer: null })) };
    this.jobs.set(id, job); this.byKey.set(k, { jobId: id });
    return { jobId: id };
  }

  /** advance(): expire stale claims, then claim the next PENDING image. Returns {send} only to the claim winner. */
  claim(jobId, invocation, now) {
    const job = this.jobs.get(jobId);
    for (const im of job.images) if (im.state === 'CLAIMED' && now - im.claimedAt > this.ttlMs) { im.state = 'INTERRUPTED'; im.held = true; im.claimedBy = null; }
    if (job.images.some((im) => im.state === 'CLAIMED')) return { busy: true, state: this.view(jobId) };
    const next = job.images.find((im) => im.state === 'PENDING');
    if (!next) return { state: this.view(jobId) };
    next.state = 'CLAIMED'; next.claimedBy = invocation; next.claimedAt = now;
    return { send: { position: next.position, attempt: next.attempt } };
  }

  /** The invocation that won the claim sends the paid request (counted here for the tests). */
  send(jobId, invocation, position, attempt) {
    const im = this.jobs.get(jobId).images.find((x) => x.position === position);
    if (im.state !== 'CLAIMED' || im.claimedBy !== invocation || im.attempt !== attempt) throw new Error('send without a winning claim');
    this.sends.push({ jobId, position, attempt, invocation });
  }

  /** Answer + spend settlement in ONE transaction; accepted only from the claim holder of that attempt. */
  record(jobId, invocation, position, attempt, outcome) {
    const im = this.jobs.get(jobId).images.find((x) => x.position === position);
    if (im.attempt !== attempt || im.claimedBy !== invocation || im.state !== 'CLAIMED') return { ignored: true };
    im.state = outcome.ok ? 'DONE' : 'FAILED'; im.answer = outcome.ok ? outcome.answer : null; im.held = !outcome.ok && outcome.sent; im.claimedBy = null;
    return { ok: true };
  }

  /** Founder-only, explicit: one new attempt for an INTERRUPTED or FAILED image. */
  retry(jobId, position) {
    const im = this.jobs.get(jobId).images.find((x) => x.position === position);
    if (!['INTERRUPTED', 'FAILED'].includes(im.state) || im.attempt >= 2) return { refused: 'NOT_RETRYABLE' };
    im.attempt += 1; im.state = 'PENDING'; // the held worst case of attempt 1 stays held until reconciled
    return { ok: true };
  }

  view(jobId) { return this.jobs.get(jobId).images.map((im) => ({ position: im.position, attempt: im.attempt, state: im.state, held: im.held })); }
}
