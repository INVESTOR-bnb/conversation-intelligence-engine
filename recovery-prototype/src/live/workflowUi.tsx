// V0 commercial workflow screens (live mode). Each action calls one existing, server-checked
// database function or the founder-only analyze-case Edge Function; nothing here decides access.
// Founder: run analysis → decide (approve / edit / RED) → follow the case. Business: read the
// approved message only → send it themselves → record replies and the outcome.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Card, ClassificationBadge, ConfirmBox, CopyButton, EmptyState, ErrorBanner, Field, formatDate, formatMoney, Notice, ScreenHeader } from '../components/ui';
import type { Classification } from '../domain/types';
import { analysisState, parseAnalysisOutput, type AnalysisRow, type AnalysisState, type RestrictionRow } from './analysis';
import { businessInstruction, NEUTRAL_DEAL_SITUATION } from '../domain/businessInstruction';
import { useAuth } from './auth';
import { clientStatusLabel } from './cases';
import { navigate } from './router';
import {
  actionErrorMessage, analysisRunMessage, SCREENSHOT_TEXT, approvalType, canRunAnalysis, DECISION_LIMITS, decisionStart, JOB_ACTIVE, jobStatusText, latestJob, OUTCOME_LABELS, OUTCOME_STATES,
  SEND_ONLY_IF_NO_REPLY, SPEND_GATE_TEXT, spendGate, TIMING_LIMITS, timingStart, timingText, validateDecision, validateOutcome, whatsappLink, type AnalysisJob, type TimingStart, type Decision, type DecisionErrors, type OutcomeErrors, type OutcomeInput, type OutcomeState, type SpendGate,
} from './workflow';

const today = () => new Date().toISOString().slice(0, 10);

// ---------------------------------------------------------------- founder: run the analysis

/**
 * Starts ONE analysis through the analyze-case Edge Function, with the founder's own session.
 * The button is offered only when the case can be analysed AND founder_ai_spend_summary() confirms
 * spending is enabled; while that is loading, unreadable or off, no active button is shown.
 * The database enforces the same switch on every run; this only avoids offering a refused run.
 */
export function FounderRunAnalysis({ caseId, workflowState, conversationSource = 'TEXT', evidenceVersion, onDone }: { caseId: string; workflowState: string; conversationSource?: 'TEXT' | 'SCREENSHOTS'; evidenceVersion?: number; onDone: () => void }) {
  const { supabase } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ tone: 'info' | 'warn'; text: string } | null>(null);
  const [gate, setGate] = useState<SpendGate>('loading');
  const inFlight = useRef(false); // a second tap before the first request returns sends nothing
  const screenshotsOnly = conversationSource === 'SCREENSHOTS';
  // Stage 3A: a screenshot case is analysable once the business has confirmed its transcript. Before the Stage 3A
  // database is deployed the state cannot be read ('legacy'), and the pre-3A safeguard message stays.
  const [transcript, setTranscript] = useState<'loading' | 'legacy' | 'unconfirmed' | 'confirmed'>('loading');
  useEffect(() => {
    if (!screenshotsOnly) return;
    let active = true;
    void supabase.rpc('client_transcript_state', { p_case_id: caseId }).then((r) => {
      if (!active) return;
      setTranscript(r.error ? 'legacy' : (r.data as { confirmed?: unknown })?.confirmed ? 'confirmed' : 'unconfirmed');
    }, () => { if (active) setTranscript('legacy'); });
    return () => { active = false; };
  }, [supabase, caseId, screenshotsOnly, workflowState, evidenceVersion]); // a confirmation bumps the evidence version, not the state
  const analysable = canRunAnalysis(workflowState) && (!screenshotsOnly || transcript === 'confirmed');

  const checkGate = useCallback(async () => {
    setGate('loading');
    try {
      const r = await supabase.rpc('founder_ai_spend_summary');
      setGate(spendGate({ data: r.data, error: r.error }));
    } catch {
      setGate('unavailable');
    }
  }, [supabase]);

  useEffect(() => {
    if (analysable) void checkGate();
  }, [analysable, checkGate]);

  if (screenshotsOnly && canRunAnalysis(workflowState) && transcript !== 'confirmed') {
    if (transcript === 'loading') return null;
    const legacy = transcript === 'legacy';
    return (
      <Card title="Analysis">
        <div data-testid="run-analysis" data-gate={legacy ? 'screenshots-only' : 'transcript-not-confirmed'}>
          <Notice tone="warn"><span data-testid="run-analysis-screenshots">{legacy ? SCREENSHOT_TEXT.founderBlocked : SCREENSHOT_TEXT.founderNeedsConfirmation}</span></Notice>
        </div>
      </Card>
    );
  }
  if (!analysable && !result) return null;

  const run = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setConfirming(false);
    setRunning(true);
    setResult(null);
    let body: { outcome?: string; code?: string } | null = null;
    const { data, error } = await supabase.functions.invoke('analyze-case', { body: { case_id: caseId } });
    if (!error) body = data as typeof body;
    else {
      const ctx = (error as { context?: Response }).context;
      if (ctx && typeof ctx.json === 'function') {
        try { body = await ctx.json(); } catch { body = null; }
      }
    }
    setRunning(false);
    inFlight.current = false;
    setResult(body?.outcome && body.code ? analysisRunMessage(body.outcome, body.code)
      : { tone: 'warn', text: 'Could not reach the analysis service. Check your connection; if this persists, the case state shows whether anything started.' });
    onDone();
    void checkGate();
  };

  return (
    <Card title="Analysis">
      <div data-testid="run-analysis" data-gate={analysable ? gate : 'not-analysable'}>
        {result && <Notice tone={result.tone}><span data-testid="run-analysis-result">{result.text}</span></Notice>}
        {analysable && gate !== 'enabled' && !running && (
          <p className="muted" role="status" data-testid="run-analysis-gate">{SPEND_GATE_TEXT[gate]}</p>
        )}
        {analysable && gate === 'enabled' && !running && !confirming && (
          <Button block onClick={() => setConfirming(true)}>Run paid analysis</Button>
        )}
        {analysable && gate === 'enabled' && confirming && (
          <ConfirmBox title="Run one paid analysis of this case?"
            body={<p className="muted small" data-testid="paid-confirm-text">This will run one paid AI analysis and one independent AI review. The total permitted cost is capped at $1. The server will refuse the run if any spending or safety check fails. Nothing will be sent to the prospect.</p>}
            confirmLabel="Run paid analysis" onConfirm={() => void run()} onCancel={() => setConfirming(false)} />
        )}
        {running && <p className="muted" role="status" data-testid="analysis-running">Starting the analysis…</p>}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- founder: the staged analysis (Stage 3C)

/**
 * The newest staged analysis of this case: queued → analysing → reviewing → completed, or interrupted / failed. The work
 * runs on the server (database-driven): this card only reads the state (founder_analysis_jobs, never content) and follows
 * an active job. When the database allows it, the founder may start a reviewer-only recovery (a new paid review with its
 * own reservation, reusing the analyst's answer; the evidence must be unchanged). Nothing is ever retried automatically.
 * Renders nothing when there is no staged analysis (or before Stage 3C is deployed).
 */
export function FounderAnalysisJobs({ caseId, onChange }: { caseId: string; onChange: () => void }) {
  const { supabase } = useAuth();
  const [job, setJob] = useState<AnalysisJob | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seen = useRef<string | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await supabase.rpc('founder_analysis_jobs', { p_case_id: caseId });
      setJob(r.error ? null : latestJob(r.data));
    } catch { setJob(null); }
  }, [supabase, caseId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!job) return;
    const key = `${job.analysis_id}:${job.ui_state}`;
    if (seen.current && seen.current !== key && !JOB_ACTIVE.includes(job.ui_state)) onChange(); // finished: refresh the case
    seen.current = key;
    if (!JOB_ACTIVE.includes(job.ui_state)) return;
    const t = window.setTimeout(() => void load(), 8000);
    return () => window.clearTimeout(t);
  }, [job, load, onChange]);
  if (!job) return null;
  const status = jobStatusText(job);
  const retry = async () => {
    setConfirming(false);
    setBusy(true);
    setError(null);
    const r = await supabase.rpc('founder_retry_review', { p_analysis_id: job.analysis_id });
    setBusy(false);
    if (r.error) {
      const m = /^([A-Z_]+):/.exec(r.error.message ?? '')?.[1] ?? '';
      setError(m === 'SPENDING_DISABLED' ? 'AI spending is switched off: the review was not started.'
        : m === 'STALE_EVIDENCE' ? 'The evidence changed since the analysis: a review-only recovery is not possible. Run a new analysis instead.'
        : m === 'BUDGET_EXCEEDED' || m === 'RATE_LIMITED' || m === 'RESERVATION_TOO_LARGE' ? 'A spending limit refused the review; it was not started.'
        : 'The review could not be started. Reload the page to see the current state.');
      void load(); // nothing changed: keep the message on screen
      return;
    }
    onChange(); // a new analysis version exists: refresh the case
  };
  return (
    <Card title="Analysis progress">
      <div data-testid="analysis-job" data-state={job.ui_state}>
        <Notice tone={status.tone}><span data-testid="analysis-job-status">{status.text}</span></Notice>
        {error && <Notice tone="warn"><span data-testid="analysis-job-error">{error}</span></Notice>}
        {job.retry_review_allowed && !confirming && !busy && (
          <Button block onClick={() => setConfirming(true)}>Retry the review only</Button>
        )}
        {job.retry_review_allowed && confirming && (
          <ConfirmBox title="Run the independent review again?"
            body={<p className="muted small" data-testid="retry-review-text">This reuses the analyst's answer from v{job.version} (that request is not repeated) and runs one paid AI review with its own spending reservation, capped at $1. The evidence must be unchanged. Nothing will be sent to the prospect.</p>}
            confirmLabel="Run the review" onConfirm={() => void retry()} onCancel={() => setConfirming(false)} />
        )}
        {busy && <p className="muted" role="status">Starting the review…</p>}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- founder: the decision

interface DecisionData { latest: AnalysisRow | null; state: AnalysisState; restrictions: RestrictionRow[]; verifyNotice: string | null; draft: string | null; timing: TimingStart }

/** Approve, edit or mark RED (founder_approve), or request a re-analysis. Only while the case awaits review. */
export function FounderDecision({ caseId, evidenceVersion, onDone }: { caseId: string; evidenceVersion: number; onDone: () => void }) {
  const { supabase } = useAuth();
  const [data, setData] = useState<DecisionData | null>(null);
  const [form, setForm] = useState<Decision | null>(null);
  const [errors, setErrors] = useState<DecisionErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const [a, r] = await Promise.all([
        supabase.from('analyses').select('id, version, status, evidence_version, evidence_manifest, output, ai_classification, ai_proposed_message, error, model, prompt_version, created_at, completed_at')
          .eq('case_id', caseId).order('version', { ascending: false }),
        supabase.from('contact_restrictions').select('id, kind, source, status, note, created_at').eq('case_id', caseId),
      ]);
      if (!active) return;
      if (a.error || r.error) { setError('Could not load the analysis for a decision.'); return; }
      const rows = (a.data ?? []) as AnalysisRow[];
      const restrictions = (r.data ?? []) as RestrictionRow[];
      const { state, latest } = analysisState(rows, evidenceVersion);
      const output = latest ? parseAnalysisOutput(latest.output) : null;
      // A missing or withheld draft is not a rejected prospect (decisionStart, workflow.ts).
      const start = decisionStart(state, latest, output, restrictions);
      // Stage 3D: a WAIT's proposed sending time (founder reviews and approves it with the message)
      const timing = timingStart(start.classification === 'RED' ? null : output, today());
      setData({ latest, state, restrictions, verifyNotice: start.notice, draft: start.message || null, timing });
      setForm({ classification: start.classification, message: start.message,
        sendDate: timing.sendDate, sendTime: timing.sendTime, condition: timing.condition });
    })();
    return () => { active = false; };
  }, [supabase, caseId, evidenceVersion]);

  if (error) return <ErrorBanner message={error} />;
  if (!data || !form) return null;
  const decidable = data.latest && (data.state === 'READY' || data.state === 'INSUFFICIENT');
  const restricted = data.restrictions.some((x) => x.status === 'ACTIVE');

  const setCls = (c: Classification) => setForm((f) => f && ({ ...f, classification: c,
    message: c === 'RED' ? '' : f.message || (data.draft ?? '') }));

  const review = () => {
    const e = validateDecision(form, restricted, { timingRequired: data.timing.required, today: today() });
    setErrors(e);
    if (Object.keys(e).length === 0) setConfirming(true);
  };

  const approve = async () => {
    if (!data.latest || !form.classification) return;
    setBusy(true);
    setError(null);
    const message = form.classification === 'RED' ? null : form.message.trim();
    const red = form.classification === 'RED';
    const { error: err } = await supabase.rpc('founder_approve', {
      p_case_id: caseId, p_analysis_id: data.latest.id, p_expected_evidence_version: evidenceVersion,
      // Stage 3D: the legacy mandatory texts get a fixed neutral situation and the deterministic instruction (never analysis)
      p_classification: form.classification, p_deal_situation: NEUTRAL_DEAL_SITUATION,
      p_next_action: businessInstruction({ classification: form.classification, send_date: form.sendDate, send_condition: form.condition }),
      p_approved_message: message,
      p_approval_type: approvalType(form.classification, message, data.latest.ai_classification, data.latest.ai_proposed_message),
      // Stage 3D: the approved sending time (business time zone); RED carries none
      p_send_date: red ? null : form.sendDate?.trim() || null, p_send_time: red ? null : form.sendTime?.trim() || null,
      p_send_condition: red ? null : form.condition?.trim() || null,
    });
    setBusy(false);
    setConfirming(false);
    if (err) setError(actionErrorMessage(err));
    else onDone();
  };

  const reanalyse = async () => {
    setBusy(true);
    const { error: err } = await supabase.rpc('founder_request_reanalysis', { p_case_id: caseId });
    setBusy(false);
    if (err) setError(actionErrorMessage(err));
    else onDone();
  };

  return (
    <Card title="Your decision">
      <div data-testid="founder-decision">
        <ErrorBanner message={error} />
        {!decidable ? (
          <>
            <p className="muted">There is no current analysis to decide on. Request a re-analysis to analyse the latest evidence.</p>
            <Button variant="secondary" block disabled={busy} onClick={() => void reanalyse()}>Request re-analysis</Button>
          </>
        ) : (
          <>
            <p className="muted small">The business sees only the approved message, its sending time and a fixed instruction generated from your decision. Never the analysis. The classification is for your decision; the business screen does not show GREEN or YELLOW.</p>
            <fieldset className="field">
              <legend className="field-label">Classification</legend>
              <div className="btn-row" role="radiogroup" aria-label="Classification">
                {(['GREEN', 'YELLOW', 'RED'] as Classification[]).map((c) => (
                  <label key={c} className="radio">
                    <input type="radio" name="classification" value={c} checked={form.classification === c} disabled={restricted && c !== 'RED'} onChange={() => setCls(c)} />
                    <ClassificationBadge value={c} />
                  </label>
                ))}
              </div>
              {errors.classification && <p className="field-err" role="alert">{errors.classification}</p>}
              {restricted && <Notice tone="warn">Contact is restricted: only RED is possible.</Notice>}
            </fieldset>
            {data.verifyNotice && form.classification !== 'RED' && <Notice tone="warn"><span data-testid="decision-verify-notice">{data.verifyNotice}</span></Notice>}
            {form.classification !== 'RED' && (
              <Field label="Message the business will send" hint={`Edit freely. At most ${DECISION_LIMITS.message} characters.`} error={errors.message}>
                {(id, d) => <textarea id={id} aria-describedby={d} rows={6} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />}
              </Field>
            )}
            {form.classification !== 'RED' && (
              <fieldset className="field" data-testid="decision-timing">
                <legend className="field-label">When to send{data.timing.required ? ' (required: this recommendation waits)' : ' (optional)'}</legend>
                {data.timing.expired && (
                  <Notice tone="warn"><span data-testid="decision-timing-expired">The proposed date ({data.timing.expired}) has passed. Confirm a new sending time; nothing was changed for you.</span></Notice>
                )}
                {data.timing.required && !data.timing.basis && !data.timing.expired && (
                  <Notice tone="warn"><span data-testid="decision-timing-basis">This recommendation waits, but no sending time was prepared: you decide when (a date or the event to wait for).</span></Notice>
                )}
                {data.timing.basis && (
                  <Notice tone={data.timing.founderMustChoose ? 'warn' : 'info'}>
                    <span data-testid="decision-timing-basis">
                      {data.timing.founderMustChoose ? 'The conversation does not fix the time: you decide. ' : 'Proposed from the conversation (check it): '}
                      {data.timing.basis}
                    </span>
                  </Notice>
                )}
                <p className="muted small">The business's local date and time. Leave the date empty and describe the event instead when there is no fixed day.</p>
                <Field label="Date" error={errors.sendDate}>
                  {(id, d) => <input id={id} aria-describedby={d} type="date" value={form.sendDate ?? ''} onChange={(e) => setForm({ ...form, sendDate: e.target.value })} />}
                </Field>
                <Field label="Time (optional)" error={errors.sendTime}>
                  {(id, d) => <input id={id} aria-describedby={d} type="time" value={form.sendTime ?? ''} onChange={(e) => setForm({ ...form, sendTime: e.target.value })} />}
                </Field>
                <Field label="Or when this happens" hint={`For example "after the lawyer finishes the search". At most ${TIMING_LIMITS.condition} characters.`} error={errors.condition}>
                  {(id, d) => <input id={id} aria-describedby={d} type="text" maxLength={TIMING_LIMITS.condition + 50} value={form.condition ?? ''} onChange={(e) => setForm({ ...form, condition: e.target.value })} />}
                </Field>
              </fieldset>
            )}
            {!confirming && (
              <div className="btn-row">
                <Button disabled={busy} onClick={review}>{form.classification === 'RED' ? 'Mark RED' : 'Approve'}</Button>
                <Button variant="ghost" disabled={busy} onClick={() => void reanalyse()}>Request re-analysis</Button>
              </div>
            )}
            {confirming && form.classification && (
              <ConfirmBox title="Release this to the business?" confirmLabel={busy ? 'Releasing…' : 'Release'} onConfirm={() => void approve()} onCancel={() => setConfirming(false)}
                body={(
                  <div data-testid="decision-preview">
                    <p className="muted small">The business will see exactly this:</p>
                    <p data-testid="decision-preview-instruction"><strong>What to do:</strong> {businessInstruction({ classification: form.classification, send_date: form.sendDate, send_condition: form.condition })}</p>
                    {form.classification !== 'RED' && <pre className="message-card">{form.message.trim()}</pre>}
                    {form.classification !== 'RED' && timingText({ send_date: form.sendDate, send_time: form.sendTime, send_condition: form.condition?.trim() }) && (
                      <p data-testid="decision-preview-timing"><strong>Send:</strong> {timingText({ send_date: form.sendDate, send_time: form.sendTime, send_condition: form.condition?.trim() })}. {SEND_ONLY_IF_NO_REPLY}</p>
                    )}
                  </div>
                )} />
            )}
          </>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- founder: what happened after release

interface TimelineData {
  messages: { kind: string; body: string; attempt: number | null; sent_exactly: boolean | null; created_at: string }[];
  released: { classification: Classification; approved_message: string | null; published_at: string } | null;
  outcome: { state: string; deal_value: number | null; amount_paid: number | null; payment_date: string | null; note: string | null; recorded_by_role: string; created_at: string } | null;
}

/** The released recommendation, what the business sent, the prospect's replies and the outcome (founder-only tables). */
export function FounderCaseTimeline({ caseId, currency }: { caseId: string; currency: string }) {
  const { supabase } = useAuth();
  const [data, setData] = useState<TimelineData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const [m, r, o] = await Promise.all([
        supabase.from('case_messages').select('kind, body, attempt, sent_exactly, created_at').eq('case_id', caseId).neq('kind', 'PASTED_CONVERSATION').order('created_at'),
        supabase.from('client_recommendations').select('classification, approved_message, published_at').eq('case_id', caseId).maybeSingle(),
        supabase.from('outcomes').select('state, deal_value, amount_paid, payment_date, note, recorded_by_role, created_at').eq('case_id', caseId).maybeSingle(),
      ]);
      if (!active) return;
      if (m.error || r.error || o.error) { setError('Could not load the case history.'); return; }
      setData({ messages: (m.data ?? []) as TimelineData['messages'], released: (r.data ?? null) as TimelineData['released'], outcome: (o.data ?? null) as TimelineData['outcome'] });
    })();
    return () => { active = false; };
  }, [supabase, caseId]);

  if (error) return <ErrorBanner message={error} />;
  if (!data || (!data.released && data.messages.length === 0 && !data.outcome)) return null;
  return (
    <Card title="After your decision">
      <div data-testid="founder-timeline">
        {data.released && (
          <div data-testid="released">
            <p className="muted small">Released to the business {formatDate(data.released.published_at, true)}</p>
            <ClassificationBadge value={data.released.classification} />
            {data.released.approved_message && <pre className="message-card">{data.released.approved_message}</pre>}
          </div>
        )}
        {data.messages.map((x, i) => (
          <div key={i} data-testid={x.kind === 'RECOVERY_SENT' ? 'timeline-sent' : 'timeline-reply'}>
            <p className="muted small">
              {x.kind === 'RECOVERY_SENT' ? `Business sent the message (attempt ${x.attempt ?? '?'}${x.sent_exactly === false ? ', with changes' : ''})` : 'Prospect replied'} · {formatDate(x.created_at, true)}
            </p>
            <pre className={`message-card ${x.kind === 'PROSPECT_RESPONSE' ? 'prospect' : ''}`}>{x.body}</pre>
          </div>
        ))}
        {data.outcome && (
          <p data-testid="timeline-outcome">
            <strong>Outcome: {data.outcome.state}</strong> (reported by {data.outcome.recorded_by_role === 'CLIENT' ? 'the business' : 'you'}, {formatDate(data.outcome.created_at)})
            {data.outcome.state === 'WON' && ` · paid ${formatMoney(Number(data.outcome.amount_paid), currency)} on ${formatDate(data.outcome.payment_date)}`}
            {data.outcome.note ? ` · ${data.outcome.note}` : ''}
          </p>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- business: one case

interface ClientCase {
  id: string; reference: string; product_service: string; status: string;
  classification: Classification | null; deal_situation: string | null; next_action: string | null; approved_message: string | null;
  recovery_attempts: number; last_sent_message: string | null; responses_added: number;
  /** Stage 3D: when to send the approved message (business time zone); absent before the Stage 3D database. */
  send_date?: string | null; send_time?: string | null; send_condition?: string | null; send_time_zone?: string | null;
  won_amount_paid: number | null; won_payment_date: string | null; closed_at: string | null;
  history: { at: string; label: string }[];
}

/** The business's view of one case: only the client-safe projection (client_get_case). */
export function ClientCasePage({ caseId }: { caseId: string }) {
  const { supabase, profile } = useAuth();
  const [row, setRow] = useState<ClientCase | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<null | 'sent' | 'reply' | 'outcome' | 'optout'>(null);
  const [changed, setChanged] = useState(false);
  const [actualText, setActualText] = useState('');
  const [reply, setReply] = useState('');
  const [optNote, setOptNote] = useState('');
  const [outcome, setOutcome] = useState<OutcomeInput>({ state: '', dealValue: '', amountPaid: '', paymentDate: '', note: '' });
  const [outcomeErrors, setOutcomeErrors] = useState<OutcomeErrors>({});

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.rpc('client_get_case', { p_case_id: caseId });
    if (err) { setRow(/^NOT_FOUND/.test(err.message ?? '') ? null : undefined); setError(/^NOT_FOUND/.test(err.message ?? '') ? null : actionErrorMessage(err)); return; }
    setRow(data as ClientCase);
  }, [supabase, caseId]);

  useEffect(() => { void load(); }, [load]);

  const act = async (fn: string, args: Record<string, unknown>, done: string) => {
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.rpc(fn, { p_case_id: caseId, ...args });
    setBusy(false);
    if (err) { setError(actionErrorMessage(err)); return; }
    setPanel(null);
    setNotice(done);
    await load();
  };

  const saveOutcome = () => {
    const e = validateOutcome(outcome, today());
    setOutcomeErrors(e);
    if (Object.keys(e).length) return;
    const num = (s: string) => (s.trim() ? Number(s.replace(/,/g, '')) : null);
    void act('client_record_outcome', {
      p_state: outcome.state, p_deal_value: outcome.state === 'WON' ? num(outcome.dealValue) : null, p_amount_paid: outcome.state === 'WON' ? num(outcome.amountPaid) : null,
      p_payment_date: outcome.state === 'WON' ? outcome.paymentDate : null, p_note: outcome.note.trim() || null,
    }, 'Outcome recorded. Thank you.');
  };

  const back = () => navigate('/app/client');
  // The prospect's reply: while waiting after a send, and (Stage 3D) before sending a timed message — a reply makes the
  // approved message stale, so the business submits it instead of sending.
  const replyPanel = (
    <div data-testid="reply-panel">
      {panel !== 'reply' && <Button block variant={row?.status === 'ACTION_REQUIRED' ? 'secondary' : undefined} onClick={() => setPanel('reply')}>The prospect replied</Button>}
      {panel === 'reply' && (
        <>
          <Field label="Paste the prospect’s reply" hint="Only the prospect’s words. We review it and update the recommendation.">
            {(id, d) => <textarea id={id} aria-describedby={d} rows={5} value={reply} onChange={(e) => setReply(e.target.value)} />}
          </Field>
          <div className="btn-row">
            <Button disabled={busy || !reply.trim()} onClick={() => void act('client_add_response', { p_text: reply }, 'Reply added. We will review it.')}>Add reply</Button>
            <Button variant="ghost" onClick={() => setPanel(null)}>Cancel</Button>
          </div>
        </>
      )}
    </div>
  );
  const currency = profile?.currency ?? 'NGN';
  const terminal = row && ['WON', 'LOST', 'PAUSED', 'DISQUALIFIED'].includes(row.status);

  return (
    <>
      <ScreenHeader title={row ? `${row.reference} — ${row.product_service}` : 'Case'} subtitle={row ? clientStatusLabel(row.status) : undefined} onBack={back} backLabel="Your cases" />
      <ErrorBanner message={error} />
      {notice && <Notice><span data-testid="client-notice">{notice}</span></Notice>}
      {row === undefined && !error && <p className="muted" role="status">Loading…</p>}
      {row === null && <EmptyState title="Case not found." />}
      {row && (
        <div data-testid="client-case">
          {row.status === 'UNDER_REVIEW' && <Card><p>We are reviewing this conversation. You will see a recommendation here when it is ready.</p></Card>}

          {row.status === 'ACTION_REQUIRED' && row.classification && (
            <Card title="Our recommendation">
              <div data-testid="client-recommendation">
                {/* Stage 3D: no situation summary and no GREEN/YELLOW badge; the instruction is derived from the approved
                    action and timing (the stored legacy texts are not rendered, so earlier free-text never reappears) */}
                <p data-testid="client-instruction" className={row.classification === 'RED' ? 'strong' : undefined}><strong>What to do:</strong> {businessInstruction(row)}</p>
                {row.approved_message && timingText(row) && (
                  <div data-testid="approved-timing">
                    <p><strong>When to send:</strong> {timingText(row)}</p>
                    <Notice tone="warn">{SEND_ONLY_IF_NO_REPLY}</Notice>
                  </div>
                )}
                {row.approved_message && (
                  <>
                    <pre className="message-card" data-testid="approved-message">{row.approved_message}</pre>
                    <CopyButton text={row.approved_message} />
                    <a className="btn btn-secondary btn-block" href={whatsappLink(row.approved_message)} target="_blank" rel="noopener noreferrer">Open in WhatsApp</a>
                    <p className="muted small">You choose the chat and press send yourself. We never message your customers.</p>
                    {panel !== 'sent' && <Button block onClick={() => setPanel('sent')}>I sent it</Button>}
                    {panel === 'sent' && (
                      <ConfirmBox title="Did you send this message to the prospect?" confirmLabel={busy ? 'Saving…' : 'Yes, I sent it'} onCancel={() => setPanel(null)}
                        onConfirm={() => void act('client_record_sent', { p_actual_text: changed && actualText.trim() ? actualText : null }, 'Recorded as sent. Add the prospect’s reply here when they answer.')}
                        body={(
                          <>
                            <label className="radio"><input type="checkbox" checked={changed} onChange={(e) => setChanged(e.target.checked)} /> I changed the wording</label>
                            {changed && (
                              <Field label="Paste exactly what you sent">
                                {(id) => <textarea id={id} rows={4} value={actualText} onChange={(e) => setActualText(e.target.value)} />}
                              </Field>
                            )}
                          </>
                        )} />
                    )}
                  </>
                )}
                {row.approved_message && panel !== 'sent' && replyPanel}
              </div>
            </Card>
          )}

          {row.status === 'WAITING' && (
            <Card title="Waiting for the prospect">
              <p className="muted small">Message sent {row.recovery_attempts} time{row.recovery_attempts === 1 ? '' : 's'}.</p>
              {row.last_sent_message && <pre className="message-card faded">{row.last_sent_message}</pre>}
              {replyPanel}
            </Card>
          )}

          {(row.status === 'ACTION_REQUIRED' || row.status === 'WAITING') && (
            <Card title="Close this case">
              {panel !== 'outcome' && <Button variant="secondary" block onClick={() => setPanel('outcome')}>Record the outcome</Button>}
              {panel === 'outcome' && (
                <div data-testid="outcome-form">
                  <Field label="What happened?" error={outcomeErrors.state}>
                    {(id, d) => (
                      <select id={id} aria-describedby={d} value={outcome.state} onChange={(e) => setOutcome({ ...outcome, state: e.target.value as OutcomeState })}>
                        <option value="">Choose…</option>
                        {OUTCOME_STATES.map((s) => <option key={s} value={s}>{OUTCOME_LABELS[s]}</option>)}
                      </select>
                    )}
                  </Field>
                  {outcome.state === 'WON' && (
                    <>
                      <Field label={`Amount paid (${currency})`} error={outcomeErrors.amountPaid}>
                        {(id, d) => <input id={id} aria-describedby={d} inputMode="decimal" value={outcome.amountPaid} onChange={(e) => setOutcome({ ...outcome, amountPaid: e.target.value })} />}
                      </Field>
                      <Field label="Payment date" error={outcomeErrors.paymentDate}>
                        {(id, d) => <input id={id} aria-describedby={d} type="date" max={today()} value={outcome.paymentDate} onChange={(e) => setOutcome({ ...outcome, paymentDate: e.target.value })} />}
                      </Field>
                      <Field label={`Total deal value (${currency})`} optional error={outcomeErrors.dealValue}>
                        {(id, d) => <input id={id} aria-describedby={d} inputMode="decimal" value={outcome.dealValue} onChange={(e) => setOutcome({ ...outcome, dealValue: e.target.value })} />}
                      </Field>
                    </>
                  )}
                  <Field label="Note" optional error={outcomeErrors.note}>
                    {(id, d) => <textarea id={id} aria-describedby={d} rows={2} value={outcome.note} onChange={(e) => setOutcome({ ...outcome, note: e.target.value })} />}
                  </Field>
                  <div className="btn-row">
                    <Button disabled={busy} onClick={saveOutcome}>Save outcome</Button>
                    <Button variant="ghost" onClick={() => setPanel(null)}>Cancel</Button>
                  </div>
                </div>
              )}
            </Card>
          )}

          {!terminal && row.status !== 'DRAFT' && (
            // Stage 3D: a reporting ACTION, worded as a question, never as a statement of fact (the business screen receives
            // no restriction data, so it cannot say whether anything was reported)
            <Card title="Did the prospect ask you to stop contacting them?">
              <div data-testid="client-optout">
                <p className="muted small">Only report this if the prospect explicitly requested no further contact.</p>
                {panel !== 'optout' && <Button variant="secondary" block onClick={() => setPanel('optout')}>Report a request to stop contact</Button>}
                {panel === 'optout' && (
                  <ConfirmBox danger title="Report that the prospect asked you to stop contacting them?" confirmLabel={busy ? 'Saving…' : 'Record'} onCancel={() => setPanel(null)}
                    onConfirm={() => void act('client_report_opt_out', { p_note: optNote.trim() || null }, 'Recorded. No further messages will be recommended for this prospect.')}
                    body={<Field label="What did they say?" optional>{(id) => <textarea id={id} rows={2} value={optNote} onChange={(e) => setOptNote(e.target.value)} />}</Field>} />
                )}
              </div>
            </Card>
          )}

          {terminal && (
            <Card title="Closed">
              <p data-testid="client-outcome">{clientStatusLabel(row.status)}{row.status === 'WON' && row.won_amount_paid ? ` · paid ${formatMoney(Number(row.won_amount_paid), currency)} on ${formatDate(row.won_payment_date)}` : ''}</p>
            </Card>
          )}

          {row.history.length > 0 && (
            <Card title="History">
              <ul className="list" data-testid="client-history">
                {row.history.map((h, i) => <li key={i} className="list-row"><span>{h.label}</span><span className="muted small">{formatDate(h.at, true)}</span></li>)}
              </ul>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
