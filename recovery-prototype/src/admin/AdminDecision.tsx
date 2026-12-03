// Section 5 — admin decision. The client sees only what is approved here.

import { useState } from 'react';
import { Button, Card, ClassificationBadge, ConfirmBox, ErrorBanner, Field, Notice } from '../components/ui';
import { businessInstruction, NEUTRAL_DEAL_SITUATION } from '../domain/businessInstruction';
import { CLASSIFICATION_LABEL } from '../domain/labels';
import { adminApprove, adminRequestReanalysis, recordOutcome, type ApprovalInput } from '../domain/transitions';
import type { Classification, RecoveryCase } from '../domain/types';
import { useStore } from '../state/store';

/** Stage 3D: the client-facing texts are no longer written here. The legacy mandatory fields get a fixed neutral
 *  situation and the deterministic instruction (businessInstruction), never analysis content. */
const clientTexts = (k: Classification) => ({ dealSituation: NEUTRAL_DEAL_SITUATION, nextAction: businessInstruction({ classification: k }) });

type Pending = null | 'red' | 'pause';

export function AdminDecision({ c, onDone }: { c: RecoveryCase; onDone: (msg: string) => void }) {
  const { apply } = useStore();
  const a = c.analysis!;
  const [classification, setClassification] = useState<Classification>(a.classification);
  const [message, setMessage] = useState(a.mockAiProposedMessage ?? '');
  const [notes, setNotes] = useState(c.adminNotes);
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);

  const isRed = classification === 'RED';
  const messageEdited = !isRed && message.trim() !== (a.mockAiProposedMessage ?? '').trim();
  const edited = classification !== a.classification || messageEdited;
  const canApproveUnchanged = !edited && (a.classification === 'RED' || !!a.mockAiProposedMessage);

  const changeClassification = (next: Classification) => {
    setClassification(next);
    setError(null);
  };

  const approve = (input: ApprovalInput, doneMsg: string) => {
    const err = apply((d) => adminApprove(d, c.id, input));
    if (err) setError(err);
    else onDone(doneMsg);
  };

  const approveUnchanged = () =>
    approve(
      { approvalType: 'UNCHANGED', classification: a.classification, ...clientTexts(a.classification), approvedMessage: a.mockAiProposedMessage, adminNotes: notes },
      'Approved unchanged. The client now sees the recommendation.',
    );

  const editAndApprove = () => {
    if (!isRed && !message.trim()) return setError('Write the approved message, or select RED if no message should be sent.');
    approve(
      { approvalType: 'EDITED', classification, ...clientTexts(classification), approvedMessage: isRed ? null : message, adminNotes: notes },
      'Edited recommendation approved. The client sees your version only.',
    );
  };

  const markRed = () =>
    approve(
      {
        approvalType: 'MARKED_RED',
        classification: 'RED',
        ...clientTexts('RED'),
        approvedMessage: null,
        adminNotes: notes,
      },
      'Marked RED. The client is told not to follow up; no message is provided.',
    );

  const reanalyse = () => {
    const err = apply((d) => adminRequestReanalysis(d, c.id));
    if (err) setError(err);
    else onDone('Reanalysis requested. Run the mock analysis to continue.');
  };

  const pause = () => {
    const err = apply((d) => recordOutcome(d, c.id, 'PAUSED', 'ADMIN', { note: notes }));
    if (err) setError(err);
    else onDone('Case paused.');
  };

  return (
    <Card title="Admin Decision">
      <fieldset className="classify">
        <legend className="field-label">Classification</legend>
        <div className="classify-options">
          {(['GREEN', 'YELLOW', 'RED'] as Classification[]).map((k) => (
            <label key={k} className={`classify-opt opt-${k.toLowerCase()} ${classification === k ? 'on' : ''}`}>
              <input type="radio" name={`cls-${c.id}`} value={k} checked={classification === k} onChange={() => changeClassification(k)} />
              <ClassificationBadge value={k} showLabel={false} />
              <span className="classify-text">{CLASSIFICATION_LABEL[k]}</span>
              {k === a.classification && <span className="muted small">mock AI</span>}
            </label>
          ))}
        </div>
      </fieldset>

      <p className="muted small" data-testid="admin-client-instruction">The client sees: {businessInstruction({ classification })}</p>

      {isRed ? (
        <Notice tone="info">RED selected: the client will not receive a recovery message and will not see “I Sent It”.</Notice>
      ) : (
        <Field label="Approved Message" hint="Client-visible. This exact text is what the client copies and sends.">
          {(id, d) => <textarea id={id} aria-describedby={d} rows={6} value={message} onChange={(e) => setMessage(e.target.value)} />}
        </Field>
      )}
      {messageEdited && a.mockAiProposedMessage && (
        <p className="muted small">Edited. The client will receive your version only; the original mock AI message is kept privately for comparison.</p>
      )}

      <Field label="Admin Notes" hint="Private. Never shown to the client.">
        {(id, d) => <textarea id={id} aria-describedby={d} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />}
      </Field>

      <ErrorBanner message={error} />

      {pending === 'red' && (
        <ConfirmBox title="Mark this case RED?" body="The client will be told not to follow up. No recovery message will be provided." confirmLabel="Mark Red" danger onConfirm={markRed} onCancel={() => setPending(null)} />
      )}
      {pending === 'pause' && (
        <ConfirmBox title="Pause this case?" body="It leaves the review queue and the client sees PAUSED." confirmLabel="Pause Case" onConfirm={pause} onCancel={() => setPending(null)} />
      )}

      {pending === null && (
        <div className="decision-actions">
          <Button block onClick={approveUnchanged} disabled={!canApproveUnchanged}>Approve Unchanged</Button>
          {!canApproveUnchanged && !edited && <p className="muted small">The mock analysis proposed no message. Write one and use Edit & Approve.</p>}
          <Button block variant="secondary" onClick={editAndApprove} disabled={!edited}>Edit & Approve</Button>
          <div className="btn-grid">
            <Button variant="secondary" onClick={reanalyse}>Request Reanalysis</Button>
            <Button variant="danger" onClick={() => setPending('red')}>Mark Red</Button>
            <Button variant="ghost" onClick={() => setPending('pause')}>Pause Case</Button>
          </div>
        </div>
      )}
    </Card>
  );
}
