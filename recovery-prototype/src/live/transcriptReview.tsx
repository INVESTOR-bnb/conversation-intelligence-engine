// Stage 3A — Android transcript review (business) and the founder's screenshot-reading panel.
// The business checks what was read from its screenshots, edits it (originals kept), and confirms it. Nothing
// reaches the analysis until it confirms. The founder starts the reading and sees progress; the state is on the server.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Card, ErrorBanner, Notice } from '../components/ui';
import { useAuth } from './auth';
import { newRequestId } from './cases';
import {
  addMessage, canRemove, confirmBlockers, confirmOrder, currentOrder, editSummary, editText, EVENT_LABELS, groupMembers, isEvent, keepAllInGroup, keepOnlyThis,
  moveInOrder, needsDecision, placeBefore, removeMessage, reviewQueue, reviewReasons, setSpeaker, speakerLabel, useReading,
  type Speaker, type TMessage, type Transcript,
} from './transcript';

export interface TranscriptState {
  owner_role: 'SELLER' | 'PROSPECT' | 'UNKNOWN' | null;
  job: { id: string; status: 'ACTIVE' | 'COMPLETE' | 'STOPPED'; run_no: number; total: number; done: number; failed: number } | null;
  latest: { version: number; status_at_creation: 'DRAFT' | 'CONFIRMED'; sha256: string; transcript: Transcript; created_at: string } | null;
  confirmed: { transcript_id: string; version: number; confirmed_at: string } | null;
}

const ERR: Record<string, string> = {
  STALE_VERSION: 'The transcript changed since you opened it. It has been reloaded — please check it again.',
  RATE_LIMITED_ORDER: 'The order of these screenshots has been changed too many times.',
  VALIDATION: 'Something still needs your check before confirming.',
  INVALID_STATE: 'This case cannot be changed right now.',
  RATE_LIMITED: 'Too many screenshot views. Please try again in a while.',
};
const errText = (m?: string | null) => ERR[/^([A-Z_]+):/.exec(m ?? '')?.[1] ?? ''] ?? 'Something went wrong. Please try again.';

function useTranscriptState(caseId: string) {
  const { supabase } = useAuth();
  const [state, setState] = useState<TranscriptState | null | undefined>(undefined);
  const load = useCallback(async (): Promise<TranscriptState | null> => {
    const r = await supabase.rpc('client_transcript_state', { p_case_id: caseId });
    const next = r.error ? null : (r.data as TranscriptState);
    setState(next);
    return next;
  }, [supabase, caseId]);
  useEffect(() => { void load(); }, [load]);
  return { state, load };
}

// ---------------------------------------------------------------- founder review (Stage 3A-1: founder only; the database enforces it)
export function FounderTranscriptReview({ caseId, onConfirmed }: { caseId: string; onConfirmed?: () => void }) {
  const { supabase } = useAuth();
  const { state, load } = useTranscriptState(caseId);
  const [draft, setDraft] = useState<Transcript | null>(null);
  const [base, setBase] = useState<{ version: number; sha256: string; transcript: Transcript } | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [editValue, setEditValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [agree, setAgree] = useState(false);
  const [shots, setShots] = useState<Record<number, string> | null>(null);
  const [showShot, setShowShot] = useState<number | null>(null);
  const [order, setOrder] = useState<number[] | null>(null);

  useEffect(() => {
    if (state?.latest && state.latest.status_at_creation === 'DRAFT') {
      setBase({ version: state.latest.version, sha256: state.latest.sha256, transcript: state.latest.transcript });
      setDraft(state.latest.transcript);
      setOrder(currentOrder(state.latest.transcript));
    }
  }, [state]);

  if (state === undefined || state === null) return null;
  if (state.confirmed && state.latest?.status_at_creation === 'CONFIRMED') {
    return <Card title="Transcript from the screenshots"><Notice>Transcript version {state.confirmed.version} is confirmed. The analysis reads only this confirmed text.</Notice></Card>;
  }
  if (!state.latest) {
    if (!state.job) return null;
    return null; // the reading panel above shows the progress
  }
  if (!draft || !base) return null;

  const dirty = JSON.stringify(draft) !== JSON.stringify(base.transcript);
  const queue = reviewQueue(draft);
  const blockers = confirmBlockers(draft);
  const apply = (fn: () => Transcript) => { try { setDraft(fn()); setError(null); } catch { setError('That change is not allowed for this message.'); } };

  const openShot = async (position: number) => {
    setShowShot(position);
    if (shots) return;
    const { data, error: err } = await supabase.functions.invoke('screenshot-view', { body: { case_id: caseId } });
    if (err || !data?.screenshots) { setError(errText((err as { message?: string })?.message)); setShowShot(null); return; }
    setShots(Object.fromEntries((data.screenshots as { position: number; url: string }[]).map((s) => [s.position, s.url])));
    window.setTimeout(() => setShots(null), 280_000); // links expire after 5 minutes: fetch new ones next time
  };

  const save = async (): Promise<{ version: number; sha256: string } | null> => {
    if (!dirty) return { version: base.version, sha256: base.sha256 };
    setBusy(true);
    const r = await supabase.rpc('client_save_transcript_version', { p_case_id: caseId, p_based_on_version: base.version, p_transcript: draft, p_edit_summary: editSummary(base.transcript, draft) });
    setBusy(false);
    if (r.error) { setError(errText(r.error.message)); await load(); return null; }
    const v = r.data as { version: number; sha256: string };
    setBase({ version: v.version, sha256: v.sha256, transcript: draft });
    setNotice('Changes saved.');
    return v;
  };

  const built = currentOrder(base.transcript);
  const proposed = order ?? built;
  const orderChanged = proposed.join(',') !== built.join(',');
  const rebuild = async () => {
    if (dirty && !window.confirm('Rebuilding uses the readings already made (nothing is sent to the AI again) and replaces your unsaved changes. Continue?')) return;
    setError(null); setBusy(true);
    const { data, error: err } = await supabase.functions.invoke('rebuild-transcript', { body: { case_id: caseId, order: proposed, based_on_version: base.version } });
    setBusy(false);
    if (err || typeof (data as { version?: unknown })?.version !== 'number') {
      let c = '';
      try { c = String(((await (err as { context?: Response })?.context?.json?.()) as { code?: string })?.code ?? ''); } catch { /* no body */ }
      setError(c === 'RATE_LIMITED' ? ERR.RATE_LIMITED_ORDER : errText(c ? `${c}:` : ''));
      await load(); return;
    }
    setNotice('Transcript rebuilt in the new order. Please check it again.');
    await load();
  };

  const confirm = async () => {
    setError(null);
    const v = await save();
    if (!v) return;
    setBusy(true);
    const r = await supabase.rpc('client_confirm_transcript', { p_case_id: caseId, p_version: v.version, p_sha256: v.sha256 });
    setBusy(false);
    if (r.error) { setError(errText(r.error.message)); await load(); return; }
    setNotice('The transcript is confirmed.');
    await load();
    onConfirmed?.(); // the founder's analysis panel on this page can now start
  };

  const card = (m: TMessage) => {
    const reasons = reviewReasons(m);
    return (
      <li key={m.seq} className={`tr-msg ${isEvent(m) ? 'tr-event' : m.speaker === 'SELLER' ? 'tr-mine' : 'tr-theirs'} ${reasons.length ? 'tr-attention' : ''}`} data-testid={`tr-msg-${m.seq}`}>
        <div className="tr-head">
          <span className="tr-speaker">{speakerLabel(m.speaker, m.sender_label)}{m.speaker_not_sure ? ' (not sure)' : ''}</span>
          <span className="tr-time muted small">{[m.date_label, m.time_raw].filter(Boolean).join(' ')}</span>
        </div>
        {isEvent(m) ? (
          <p className="tr-event-label"><strong>{EVENT_LABELS[m.kind as Exclude<TMessage['kind'], 'TEXT'>]}</strong> <span className="muted">({m.text})</span></p>
        ) : editing === m.seq ? (
          <div>
            <textarea rows={3} value={editValue} onChange={(e) => setEditValue(e.target.value)} aria-label={`Edit message ${m.seq}`} />
            <div className="btn-row"><Button small onClick={() => { apply(() => editText(draft, m.seq, editValue)); setEditing(null); }}>Done</Button><Button small variant="secondary" onClick={() => setEditing(null)}>Cancel</Button></div>
          </div>
        ) : (
          <p className="tr-text">{m.text}</p>
        )}
        {m.original_text !== undefined && <p className="muted small tr-original">Read as: {m.original_text}</p>}
        {m.added_by_business && <p className="muted small">Added by you</p>}
        {m.quoted && <p className="muted small">Replying to {m.quoted.sender_label ?? 'an earlier message'}: “{m.quoted.text}”</p>}
        {reasons.length > 0 && <ul className="tr-reasons small">{reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
        {m.readings && m.readings.length > 1 && (
          <div className="tr-readings small" data-testid={`tr-readings-${m.seq}`}>
            <p className="muted">The screenshots show this message differently:</p>
            <ul>{m.readings.map((r, i) => (
              <li key={i}>Screenshot {r.position}: “{r.text}” {needsDecision(m) && <Button small variant="secondary" onClick={() => apply(() => useReading(draft, m.seq, i))}>Use this reading</Button>}</li>
            ))}</ul>
          </div>
        )}
        {m.review_group && needsDecision(m) && groupMembers(draft, m.review_group).length > 1 && (
          <div className="btn-row tr-decision" data-testid={`tr-decision-${m.seq}`}>
            <span className="small muted">Possibly the same as message{groupMembers(draft, m.review_group).filter((x) => x.seq !== m.seq).length > 1 ? 's' : ''} {groupMembers(draft, m.review_group).filter((x) => x.seq !== m.seq).map((x) => x.seq).join(', ')}:</span>
            <Button small variant="secondary" onClick={() => apply(() => keepOnlyThis(draft, m.seq))}>Same message — keep this copy</Button>
            <Button small variant="secondary" onClick={() => apply(() => keepAllInGroup(draft, m.review_group!))}>They were all really sent</Button>
          </div>
        )}
        {m.review_group && needsDecision(m) && groupMembers(draft, m.review_group).length === 1 && (
          <div className="btn-row tr-decision" data-testid={`tr-decision-${m.seq}`}>
            <Button small variant="secondary" onClick={() => apply(() => keepOnlyThis(draft, m.seq))}>I checked this text against the screenshot</Button>
          </div>
        )}
        {m.review_resolved && <p className="muted small">Checked by you</p>}
        <div className="btn-row tr-actions">
          {m.sources?.[0] && <Button small variant="secondary" onClick={() => void openShot(m.sources![0].position)}>View in screenshot {m.sources[0].position}</Button>}
          {!isEvent(m) && <Button small variant="secondary" onClick={() => { setEditing(m.seq); setEditValue(m.text); }}>Edit text</Button>}
          <select aria-label={`Who sent message ${m.seq}`} value={m.speaker_not_sure ? 'NOT_SURE' : m.speaker} onChange={(e) => apply(() => setSpeaker(draft, m.seq, e.target.value as Speaker | 'NOT_SURE'))}>
            <option value="PROSPECT">Customer</option><option value="SELLER">You</option><option value="SYSTEM">Notice</option>
            <option value="OTHER">Someone else</option><option value="UNCLEAR" disabled>Unclear</option><option value="NOT_SURE">Not sure</option>
          </select>
          {canRemove(m) && <Button small variant="secondary" onClick={() => apply(() => removeMessage(draft, m.seq))}>Remove</Button>}
          <Button small variant="secondary" onClick={() => { const text = window.prompt('Type the missing message exactly as sent'); if (text) apply(() => addMessage(draft, m.seq, { speaker: 'UNCLEAR', text })); }}>Add missing message after</Button>
        </div>
      </li>
    );
  };

  return (
    <Card title="Check the transcript against the screenshots">
      <Notice tone="warn">Check every message against the screenshots. The analysis reads only the transcript you confirm. The business never sees this transcript.</Notice>
      {queue.length > 0 && <p data-testid="tr-queue-count"><strong>{queue.length} item{queue.length === 1 ? ' needs' : 's need'} your check</strong> — shown first.</p>}
      {built.length > 1 && (
        <section className="tr-order" data-testid="tr-order" aria-label="Order of the screenshots">
          <h3 className="small">Order of your screenshots</h3>
          {(draft.order_conflicts ?? []).length > 0 && !draft.order_confirmed && !orderChanged && (
            <div className="tr-order-warning" data-testid="tr-order-warning">
              {(draft.order_conflicts ?? []).map((c) => (
                <p key={`${c.position}-${c.before}`} className="small">
                  Screenshot {c.position} seems to come before screenshot {c.before}: its end repeats the start of screenshot {c.before}.{' '}
                  <Button small variant="secondary" onClick={() => setOrder(placeBefore(proposed, c.position, c.before))}>Move screenshot {c.position} before {c.before}</Button>
                </p>
              ))}
              <Button small variant="secondary" onClick={() => setDraft(confirmOrder(draft))}>The order is right</Button>
            </div>
          )}
          <ol className="tr-order-list">
            {proposed.map((p, i) => (
              <li key={p} data-testid={`tr-order-item-${i}`}>
                <span>Screenshot {p}</span>
                <span className="btn-row">
                  <Button small variant="secondary" disabled={i === 0} aria-label={`Move screenshot ${p} up`} onClick={() => setOrder(moveInOrder(proposed, i, -1))}>↑</Button>
                  <Button small variant="secondary" disabled={i === proposed.length - 1} aria-label={`Move screenshot ${p} down`} onClick={() => setOrder(moveInOrder(proposed, i, 1))}>↓</Button>
                  <Button small variant="secondary" onClick={() => void openShot(p)}>View</Button>
                </span>
              </li>
            ))}
          </ol>
          {orderChanged && (
            <div className="btn-row">
              <Button disabled={busy} onClick={() => void rebuild()}>Rebuild the transcript in this order</Button>
              <Button small variant="secondary" disabled={busy} onClick={() => setOrder(built)}>Undo</Button>
              <p className="muted small">Uses the readings already made — nothing is sent to the AI again.</p>
            </div>
          )}
          {draft.order_confirmed && <p className="muted small">You confirmed the order is right.</p>}
        </section>
      )}
      <ol className="tr-list" data-testid="tr-attention">{draft.messages.filter((m) => reviewReasons(m).length).map(card)}</ol>
      <h3 className="small">Whole conversation</h3>
      <ol className="tr-list" data-testid="tr-all">{draft.messages.filter((m) => !reviewReasons(m).length).map(card)}</ol>
      {showShot !== null && (
        <div className="tr-shot" role="dialog" aria-label={`Screenshot ${showShot}`}>
          {shots?.[showShot] ? <img src={shots[showShot]} alt={`Screenshot ${showShot}`} referrerPolicy="no-referrer" style={{ maxWidth: '100%', touchAction: 'pinch-zoom' }} /> : <p>Loading…</p>}
          <Button small variant="secondary" onClick={() => setShowShot(null)}>Close</Button>
        </div>
      )}
      <ErrorBanner message={error} />
      {notice && <Notice>{notice}</Notice>}
      {blockers.length > 0 && <ul className="tr-blockers small" data-testid="tr-blockers">{blockers.map((b) => <li key={b}>{b}</li>)}</ul>}
      <label className="tr-agree"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I confirm this matches the screenshots.</label>
      <div className="btn-row">
        <Button variant="secondary" disabled={busy || !dirty} onClick={() => void save()}>Save changes</Button>
        <Button disabled={busy || !agree || blockers.length > 0} onClick={() => void confirm()}>Confirm transcript</Button>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- founder: read the screenshots
export function FounderScreenshotReading({ caseId, onChange }: { caseId: string; onChange: () => void }) {
  const { supabase } = useAuth();
  const { state, load } = useTranscriptState(caseId);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const key = useRef(newRequestId()); // one key per page: a repeated tap returns the same job
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);

  const PAUSED = 'Reading paused. Tap “Continue reading” — nothing is lost and nothing is sent twice.';
  const drive = async (jobId: string) => {
    setRunning(true);
    setMessage('Reading the screenshots… keep this page open (about one minute per screenshot).');
    let ended = false;
    const deadline = Date.now() + 20 * 60_000;
    for (let i = 0; i < 120 && !stop.current && Date.now() < deadline; i++) {
      const { data, error } = await supabase.functions.invoke('extract-screenshots', { body: { job_id: jobId } });
      const st = await load();
      if (error) { setMessage(`Reading paused (connection or server problem). ${PAUSED}`); ended = true; break; }
      const s = data as { state: string; code?: string; retryAfterMs?: number };
      // the hosted function answers 202 STARTED and runs the step in the background: the job state decides
      const jobStatus = st?.job?.id === jobId ? st.job.status : null;
      if (s.state === 'COMPLETE' || (s.state === 'STARTED' && (jobStatus === 'COMPLETE' || st?.latest))) {
        setMessage('Screenshots read. Check and confirm the transcript below.'); onChange(); ended = true; break;
      }
      if (s.state === 'STOPPED' || jobStatus === 'STOPPED') { setMessage('Reading was stopped (spending or budget check). Nothing more will be sent for this run.'); ended = true; break; }
      if (s.state === 'REFUSED') { setMessage(`Reading refused: ${s.code}.`); ended = true; break; }
      if (st?.job) setMessage(`Reading… ${st.job.done} of ${st.job.total} read. Keep this page open.`);
      if (s.state === 'BUSY' || s.state === 'STARTED') await new Promise((r) => setTimeout(r, Math.min(s.retryAfterMs ?? 15000, 30000)));
    }
    if (!ended && !stop.current) setMessage(PAUSED);
    setRunning(false);
  };

  const start = async () => {
    setMessage(null);
    const r = await supabase.rpc('founder_request_extraction', { p_case_id: caseId, p_idempotency_key: key.current });
    if (r.error) { setMessage(`Cannot start: ${/^([A-Z_]+):/.exec(r.error.message ?? '')?.[1] ?? 'ERROR'}.`); return; }
    await drive((r.data as { job_id: string }).job_id);
  };

  if (!state) return null; // loading, or the Stage 3A database is not deployed yet (nothing to show)
  const job = state.job;
  return (
    <Card title="Screenshots → transcript">
      <div data-testid="founder-reading">
        {!state?.owner_role && <Notice tone="warn">The business has not said whose phone took the screenshots, so they cannot be read yet.</Notice>}
        {job && <p>Run {job.run_no}: {job.done} of {job.total} read{job.failed ? `, ${job.failed} could not be read` : ''} — {job.status.toLowerCase()}.</p>}
        {state?.latest && !state.confirmed && <Notice>Transcript version {state.latest.version} is waiting for your review and confirmation below. The analysis cannot start before that.</Notice>}
        {state?.confirmed && <Notice>Transcript version {state.confirmed.version} is confirmed. The analysis reads only this confirmed text.</Notice>}
        {message && <p className="small">{message}</p>}
        {!state?.latest && state?.owner_role && (
          job?.status === 'ACTIVE'
            ? <Button disabled={running} onClick={() => void drive(job.id)}>{running ? 'Reading…' : 'Continue reading'}</Button>
            : !job && <Button disabled={running} onClick={() => void start()}>{running ? 'Reading…' : 'Read screenshots'}</Button>
        )}
      </div>
    </Card>
  );
}
