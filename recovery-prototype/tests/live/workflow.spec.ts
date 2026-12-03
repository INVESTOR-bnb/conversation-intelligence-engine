// V0 commercial workflow in the browser (mocked Supabase with the database functions' rules; see
// mockSupabase.ts): founder runs the analysis → decides → the business sees ONLY the approved
// message → sends it themselves → records the reply and the outcome → the founder sees it all.
// Synthetic data only. Database enforcement of the same rules is tested in supabase/tests/*.sql.

import { expect, test, type Page } from '@playwright/test';
import { messageId, MockSupabase, USERS } from './mockSupabase';
import { analysisRow, insufficientOutput, MSG, reviewedOutput, WAIT_MSG, waitOutput } from './analysisFixtures';

let mock: MockSupabase;
const CASE = 'a0000000-0000-4000-8000-000000000101'; // P-101, business B1 (the test client's), SUBMITTED
const OTHER = 'a0000000-0000-4000-8000-000000000201'; // C-201, business B2

test.beforeEach(async ({ context }) => {
  mock = new MockSupabase();
  await mock.install(context);
});

async function login(page: Page, who: keyof typeof USERS) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Password').fill(USERS[who].password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}
async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL(/\/login/);
}
const caseState = (id = CASE) => mock.cases.find((c) => c.id === id)!.workflow_state;
/** Puts P-101 where the founder has just reviewed a current analysis. */
function awaitingReview(over: Record<string, unknown> = {}) {
  const c = mock.cases.find((x) => x.id === CASE)!;
  c.workflow_state = 'AWAITING_ADMIN_REVIEW';
  mock.analyses = [analysisRow(CASE, { output: reviewedOutput(messageId(CASE)), ai_classification: 'YELLOW', evidence_version: c.evidence_version, ...over })];
}
async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

// ---------------------------------------------------------------- the whole loop

test('V0 loop: run analysis → approve (edited) → business sends → prospect replies → founder sees it; nothing private reaches the business', async ({ page }) => {
  // 1. Founder runs the analysis from the case page, with their own session.
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await page.getByRole('button', { name: 'Run paid analysis' }).click();
  await expect(page.getByText('Run one paid analysis of this case?')).toBeVisible();
  await page.getByRole('button', { name: 'Run paid analysis' }).last().click();
  await expect(page.getByTestId('run-analysis-result')).toHaveText('Analysis complete. Review it below before any decision.');
  expect(mock.functionCalls).toHaveLength(1);
  expect(mock.tokens.get(mock.functionCalls[0])).toBe(USERS.founder.id);
  await expect(page.getByTestId('analysis-state')).toHaveAttribute('data-state', 'READY');
  await expect(page.getByTestId('independent-review')).toBeVisible();

  // 2. Founder edits and approves; the preview is exactly what the business will see.
  const decision = page.getByTestId('founder-decision');
  await expect(decision.getByLabel('Message the business will send')).toHaveValue(MSG);
  await decision.getByLabel('Message the business will send').fill('Hello again — would Saturday at 10 suit you to see the car?');
  // Stage 3D: no editable situation or instruction; the instruction is generated from the approved action and timing
  await expect(decision.getByLabel(/Situation/)).toHaveCount(0);
  await expect(decision.getByLabel(/Next step/)).toHaveCount(0);
  await decision.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByTestId('decision-preview')).toContainText('Hello again — would Saturday at 10 suit you to see the car?');
  await expect(page.getByTestId('decision-preview-instruction')).toHaveText('What to do: Send the recommended message only if the prospect has not already responded.');
  await expect(page.getByTestId('decision-preview')).not.toContainText(/Situation|YELLOW|Needs Clarification/);
  await page.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByTestId('released')).toContainText('Hello again');
  expect(mock.recommendations.get(CASE)).toMatchObject({ classification: 'YELLOW', approval_type: 'EDITED', approved_message: 'Hello again — would Saturday at 10 suit you to see the car?',
    deal_situation: 'Recommendation approved by the founder.', next_action: 'Send the recommended message only if the prospect has not already responded.' });
  expect(caseState()).toBe('CLIENT_ACTION_REQUIRED');
  await noHorizontalScroll(page);
  await signOut(page);

  // 3. The business sees only the approved recommendation.
  await login(page, 'client');
  await page.getByTestId('client-cases').getByRole('button', { name: 'Open' }).first().click();
  await page.waitForURL(`**/app/client/case/${CASE}`);
  const rec = page.getByTestId('client-recommendation');
  await expect(page.getByTestId('client-instruction')).toHaveText('What to do: Send the recommended message only if the prospect has not already responded.');
  await expect(rec).not.toContainText(/YELLOW|Needs Clarification|Situation|Recommendation approved by the founder/);
  await expect(page.getByTestId('approved-message')).toHaveText('Hello again — would Saturday at 10 suit you to see the car?');
  await expect(page.getByRole('link', { name: 'Open in WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=Hello%20again/);
  const body = await page.locator('body').innerText();
  for (const secret of ['Interested in this specific car', 'Availability questions are often casual', 'The recommendation holds', 'Hypothes', 'hypothes', 'Observation', 'review', MSG]) {
    expect(body, `the business must not see: ${secret}`).not.toContain(secret);
  }
  await noHorizontalScroll(page);

  // 4. The business sends it themselves, then records the prospect's reply.
  await page.getByRole('button', { name: 'I sent it' }).click();
  await page.getByRole('button', { name: 'Yes, I sent it' }).click();
  await expect(page.getByTestId('client-notice')).toContainText('Recorded as sent');
  expect(caseState()).toBe('WAITING_FOR_PROSPECT');
  await page.getByRole('button', { name: 'The prospect replied' }).click();
  await page.getByLabel('Paste the prospect’s reply').fill('Saturday works. See you at 10.');
  await page.getByRole('button', { name: 'Add reply' }).click();
  await expect(page.getByTestId('client-notice')).toContainText('Reply added');
  expect(caseState()).toBe('PROSPECT_REPLIED');
  await expect(page.getByTestId('client-history')).toContainText('Prospect response added — under review');
  await signOut(page);

  // 5. The founder sees what was sent and the reply, and can analyse again.
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(page.getByTestId('timeline-sent')).toContainText('Hello again');
  await expect(page.getByTestId('timeline-reply')).toContainText('Saturday works. See you at 10.');
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toBeVisible();
});

test('an unchanged approval is recorded as UNCHANGED', async ({ page }) => {
  awaitingReview();
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await page.getByTestId('founder-decision').getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByTestId('released')).toBeVisible();
  expect(mock.recommendations.get(CASE)).toMatchObject({ classification: 'YELLOW', approval_type: 'UNCHANGED', approved_message: MSG });
});

test('outcome: a WON outcome needs the amount and date; the business sees it closed; the founder sees the outcome', async ({ page }) => {
  awaitingReview();
  mock.cases.find((x) => x.id === CASE)!.workflow_state = 'CLIENT_ACTION_REQUIRED';
  mock.recommendations.set(CASE, { classification: 'GREEN', deal_situation: 'Worth one follow-up.', next_action: 'Send it once.', approved_message: MSG, published_at: '2026-10-12T10:00:00Z', approval_type: 'UNCHANGED' });
  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  await page.getByRole('button', { name: 'Record the outcome' }).click();
  await page.getByLabel('What happened?').selectOption('WON');
  await page.getByRole('button', { name: 'Save outcome' }).click();
  await expect(page.getByText('Enter the amount paid, in numbers only.')).toBeVisible();
  await expect(page.getByText('Choose the payment date.')).toBeVisible();
  expect(mock.outcomes.size).toBe(0);
  await page.getByLabel('Amount paid (NGN)').fill('9500');
  await page.getByLabel('Payment date').fill('2026-10-10');
  await page.getByRole('button', { name: 'Save outcome' }).click();
  await expect(page.getByTestId('client-outcome')).toContainText('Won');
  expect(mock.outcomes.get(CASE)).toMatchObject({ state: 'WON', amount_paid: 9500, payment_date: '2026-10-10', recorded_by_role: 'CLIENT' });
  await signOut(page);
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(page.getByTestId('timeline-outcome')).toContainText('Outcome: WON');
  await expect(page.getByTestId('timeline-outcome')).toContainText('reported by the business');
});

test('a restricted case: only RED is possible; the business gets no message and cannot mark it sent', async ({ page }) => {
  awaitingReview();
  mock.restrictions = [{ id: 'r1', case_id: CASE, kind: 'EXPLICIT_OPT_OUT', source: 'CLIENT', status: 'ACTIVE', note: null, created_at: '2026-10-12T09:00:00Z' }];
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  const d = page.getByTestId('founder-decision');
  await expect(d.getByRole('radio', { name: /GREEN/ })).toBeDisabled();
  await expect(d.getByRole('radio', { name: /RED/ })).toBeChecked();
  await expect(d.getByLabel('Message the business will send')).toHaveCount(0);
  await d.getByRole('button', { name: 'Mark RED' }).click();
  await page.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByTestId('released')).toContainText('RED');
  expect(mock.recommendations.get(CASE)).toMatchObject({ classification: 'RED', approved_message: null, approval_type: 'MARKED_RED' });
  await signOut(page);
  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  // STOP: only the do-not-contact instruction, no message, no RED badge or situation summary
  await expect(page.getByTestId('client-instruction')).toHaveText('What to do: Do not contact this prospect.');
  await expect(page.getByTestId('client-recommendation')).not.toContainText(/Do Not Follow Up|Situation|not recommended/);
  expect(mock.recommendations.get(CASE)).toMatchObject({ next_action: 'Do not contact this prospect.', deal_situation: 'Recommendation approved by the founder.' });
  await expect(page.getByTestId('approved-message')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'I sent it' })).toHaveCount(0);
});

test('the database refusal is shown plainly: a stale analysis cannot be approved', async ({ page }) => {
  awaitingReview();
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(page.getByTestId('founder-decision').getByRole('button', { name: 'Approve' })).toBeVisible();
  mock.cases.find((x) => x.id === CASE)!.evidence_version += 1; // evidence changed after the page loaded
  await page.getByTestId('founder-decision').getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByText('The evidence or analysis changed while you were reviewing. Reload and review the latest analysis.')).toBeVisible();
  expect(mock.recommendations.size).toBe(0);
});

// ---------------------------------------------------------------- run analysis: the spending gate

const FAKE_MODEL = 'analyst:FAKE-PROVIDER-NOT-AI|reviewer:FAKE-PROVIDER-NOT-AI';
const runCard = (page: Page) => page.getByTestId('run-analysis');

test('spending switched off: no Run analysis action, the switched-off explanation instead, nothing called (390px)', async ({ page }) => {
  mock.spendSummary = 'off';
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(runCard(page).getByTestId('run-analysis-gate'))
    .toHaveText('Analysis is currently switched off. No analysis will run until a guarded founder-approved run is started.');
  await expect(runCard(page)).toHaveAttribute('data-gate', 'disabled');
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toHaveCount(0);
  expect(mock.functionCalls).toHaveLength(0);
  expect(mock.analyses).toHaveLength(0);
  await noHorizontalScroll(page);
});

test('spending switched on: an eligible case offers Run analysis; a case that is not analysable does not', async ({ page }) => {
  mock.spendSummary = 'on';
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(runCard(page)).toHaveAttribute('data-gate', 'enabled');
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toBeVisible();
  await expect(runCard(page).getByTestId('run-analysis-gate')).toHaveCount(0);
  await page.getByRole('button', { name: 'Run paid analysis' }).click();
  // The confirmation states the paid call, the $1 cap, the server's refusal and that nothing reaches the prospect.
  await expect(runCard(page).getByTestId('paid-confirm-text')).toHaveText('This will run one paid AI analysis and one independent AI review. '
    + 'The total permitted cost is capped at $1. The server will refuse the run if any spending or safety check fails. Nothing will be sent to the prospect.');
  await expect(runCard(page)).not.toContainText(/fake/i);
  await expect(runCard(page).getByRole('button', { name: 'Run paid analysis' })).toBeVisible();
  await expect(runCard(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
  expect(mock.functionCalls).toHaveLength(0); // opening the confirmation calls nothing
  await noHorizontalScroll(page);

  awaitingReview();
  await page.reload();
  await expect(page.getByTestId('founder-decision')).toBeVisible();
  await expect(runCard(page)).toHaveCount(0);
});

test('double submission: two fast taps on the confirmation start exactly one analysis', async ({ page }) => {
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await page.getByRole('button', { name: 'Run paid analysis' }).click();
  await runCard(page).getByRole('button', { name: 'Run paid analysis' }).dblclick();
  await expect(page.getByTestId('run-analysis-result')).toHaveText('Analysis complete. Review it below before any decision.');
  expect(mock.functionCalls).toHaveLength(1);
  expect(mock.analyses).toHaveLength(1);
  // the case is no longer analysable: no paid action is offered again
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toHaveCount(0);
});

test('spending status still loading, or unreadable: fails closed with no active Run analysis action', async ({ page }) => {
  mock.spendSummary = 'hang';
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(runCard(page).getByTestId('run-analysis-gate')).toHaveText('Checking whether analysis is switched on…');
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toHaveCount(0);

  mock.spendSummary = 'error';
  await page.reload();
  await expect(runCard(page).getByTestId('run-analysis-gate'))
    .toHaveText('Could not confirm that analysis is authorised, so it cannot be started here. Reload the page to check again.');
  await expect(runCard(page)).toHaveAttribute('data-gate', 'unavailable');
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toHaveCount(0);
  expect(mock.functionCalls).toHaveLength(0);
});

test('a run the server refuses for spending (as the real backend: an ERROR row is written) shows "Analysis not run", never a fake-provider label', async ({ page }) => {
  mock.spendSummary = 'on'; // e.g. switched off between page load and the tap: the database still refuses
  mock.analyzeMode = 'SPENDING_DISABLED';
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await page.getByRole('button', { name: 'Run paid analysis' }).click();
  mock.spendSummary = 'off';
  await page.getByRole('button', { name: 'Run paid analysis' }).last().click();
  await expect(page.getByTestId('run-analysis-result'))
    .toHaveText('Analysis not run: AI spending is switched off. No provider was called and no AI analysis was produced.');
  // the backend recorded the started run as ERROR with the configured (fake) model name
  expect(mock.analyses).toHaveLength(1);
  expect(mock.analyses[0]).toMatchObject({ status: 'ERROR', error: 'PIPELINE_ERROR: SPENDING_DISABLED', model: FAKE_MODEL });
  expect(caseState()).toBe('SUBMITTED');
  const a = page.getByTestId('founder-analysis');
  await expect(a.getByTestId('analysis-state')).toHaveAttribute('data-state', 'NOT_RUN');
  await expect(a.getByRole('heading', { name: 'Analysis not run' })).toBeVisible();
  await expect(a).toContainText('No provider was called and no AI analysis was produced.');
  await expect(a.getByRole('heading', { name: 'Analysis failed' })).toHaveCount(0);
  await expect(page.getByTestId('fake-provider')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/fake provider/i);
  // the re-check after the run sees spending off: no button is offered again
  await expect(runCard(page).getByTestId('run-analysis-gate')).toContainText('Analysis is currently switched off.');
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toHaveCount(0);
  await noHorizontalScroll(page);
});

test('the analysis service unreachable: a clear message, nothing changes', async ({ page }) => {
  mock.analyzeMode = 'network';
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await page.getByRole('button', { name: 'Run paid analysis' }).click();
  await page.getByRole('button', { name: 'Run paid analysis' }).last().click();
  await expect(page.getByTestId('run-analysis-result')).toContainText('Could not reach the analysis service');
  expect(mock.analyses).toHaveLength(0);
  expect(caseState()).toBe('SUBMITTED');
});

test('request re-analysis from the decision card', async ({ page }) => {
  awaitingReview();
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await page.getByTestId('founder-decision').getByRole('button', { name: 'Request re-analysis' }).click();
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toBeVisible();
  expect(caseState()).toBe('REANALYZING');
});

const OLD_OPTOUT_STATEMENT = 'The prospect asked not to be contacted';
const OPTOUT_HEADING = 'Did the prospect ask you to stop contacting them?';
const OPTOUT_HINT = 'Only report this if the prospect explicitly requested no further contact.';
const OPTOUT_BUTTON = 'Report a request to stop contact';

/** The opt-out control is a reporting action worded as a question, never a statement of fact. */
async function expectOptOutAction(page: Page) {
  const box = page.getByTestId('client-optout');
  await expect(page.getByRole('heading', { name: OPTOUT_HEADING })).toBeVisible();
  await expect(box).toContainText(OPTOUT_HINT);
  await expect(box.getByRole('button', { name: OPTOUT_BUTTON })).toHaveClass(/btn-secondary/);
  expect(await page.locator('body').innerText()).not.toContain(OLD_OPTOUT_STATEMENT);
  expect(await page.locator('body').innerText()).not.toContain('Nothing has been reported');
}

test('the business can report an opt-out (explicit action, confirmation kept); no further message is offered', async ({ page }) => {
  mock.cases.find((x) => x.id === CASE)!.workflow_state = 'CLIENT_ACTION_REQUIRED';
  mock.recommendations.set(CASE, { classification: 'GREEN', deal_situation: 'Worth one follow-up.', next_action: 'Send it once.', approved_message: MSG, published_at: '2026-10-12T10:00:00Z', approval_type: 'UNCHANGED' });
  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  await expectOptOutAction(page);
  await page.getByRole('button', { name: OPTOUT_BUTTON }).click();
  await expect(page.getByText('Report that the prospect asked you to stop contacting them?')).toBeVisible();
  expect(mock.restrictions.some((r) => r.case_id === CASE)).toBe(false); // nothing is recorded before the confirmation
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await expect(page.getByTestId('client-notice')).toContainText('No further messages will be recommended');
  expect(mock.restrictions.some((r) => r.case_id === CASE && r.source === 'CLIENT' && r.status === 'ACTIVE' && r.kind === 'EXPLICIT_OPT_OUT')).toBe(true);
  expect(caseState()).toBe('REANALYZING');
  await expect(page.getByTestId('approved-message')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'I sent it' })).toHaveCount(0);
  await expect(page.getByTestId('client-history')).toContainText('Opt-out recorded — under review');
});

test('opt-out wording: an action under a question in every open state (under review, immediate, WAIT, STOP, waiting); never a statement of fact', async ({ page }) => {
  awaitingReview();
  await login(page, 'client');
  const c = mock.cases.find((x) => x.id === CASE)!;
  const rec = (over: Record<string, unknown>) => mock.recommendations.set(CASE, { classification: 'GREEN', deal_situation: 'Recommendation approved by the founder.',
    next_action: 'x', approved_message: MSG, published_at: '2026-10-12T10:00:00Z', approval_type: 'UNCHANGED', ...over } as never);
  const states: [string, () => void, RegExp | null][] = [
    ['under review', () => { c.workflow_state = 'AWAITING_ADMIN_REVIEW'; }, /We are reviewing this conversation/],
    ['immediate', () => { c.workflow_state = 'CLIENT_ACTION_REQUIRED'; rec({}); }, /What to do: Send the recommended message only if/],
    ['WAIT', () => { c.workflow_state = 'CLIENT_ACTION_REQUIRED'; rec({ send_date: '2099-12-15', send_time: '10:00', send_time_zone: 'Africa/Lagos' }); }, /at the approved time or when the approved condition occurs/],
    ['STOP', () => { c.workflow_state = 'CLIENT_ACTION_REQUIRED'; rec({ classification: 'RED', approved_message: null }); }, /What to do: Do not contact this prospect\./],
    ['waiting', () => { c.workflow_state = 'WAITING_FOR_PROSPECT'; }, /Waiting for the prospect/],
  ];
  for (const [name, set, shows] of states) {
    set();
    await page.goto(`/app/client/case/${CASE}`);
    await expect(page.getByTestId('client-case'), name).toBeVisible();
    if (shows) await expect(page.locator('body'), name).toContainText(shows);
    await expectOptOutAction(page);
    // the states stay distinct: only STOP tells the business not to contact; under review never carries an instruction
    const body = await page.locator('body').innerText();
    if (name !== 'STOP') expect(body, name).not.toContain('Do not contact this prospect.');
    if (name === 'under review') expect(body, name).not.toContain('What to do:');
  }
  expect(mock.restrictions).toHaveLength(0); // viewing never reports anything
});

test('an opt-out can be reported while the case is under review; it is recorded and the case stays under review', async ({ page }) => {
  awaitingReview();
  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  await expect(page.getByText('We are reviewing this conversation')).toBeVisible();
  await page.getByRole('button', { name: OPTOUT_BUTTON }).click();
  await page.getByLabel('What did they say?').fill('Please stop messaging me.');
  await page.getByRole('button', { name: 'Record', exact: true }).click();
  await expect(page.getByTestId('client-notice')).toContainText('No further messages will be recommended');
  expect(mock.restrictions).toMatchObject([{ case_id: CASE, kind: 'EXPLICIT_OPT_OUT', source: 'CLIENT', status: 'ACTIVE', note: 'Please stop messaging me.' }]);
  expect(caseState()).toBe('REANALYZING');
  await expect(page.getByText('We are reviewing this conversation')).toBeVisible();
  await expect(page.getByTestId('client-history')).toContainText('Opt-out recorded — under review');
});

test('a reviewer rejection is never shown to the business as an opt-out or a stop instruction', async ({ page }) => {
  awaitingReview({ output: reviewedOutput(messageId(CASE), 'REJECT_RECOMMENDATION'), ai_classification: null, ai_proposed_message: null });
  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  await expect(page.getByText('We are reviewing this conversation')).toBeVisible();
  const body = await page.locator('body').innerText();
  for (const t of [OLD_OPTOUT_STATEMENT, 'Do not contact', 'rejected', 'REJECT', 'opted out', 'Opt-out recorded']) expect(body, `the business must not see: ${t}`).not.toContain(t);
  await expectOptOutAction(page);
  expect(mock.restrictions).toHaveLength(0);
});

test('access: a business cannot open another business’s case, nor the founder page; the founder actions are founder-only', async ({ page }) => {
  await login(page, 'client');
  await page.goto(`/app/client/case/${OTHER}`);
  await expect(page.getByText('Case not found.')).toBeVisible();
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(page.getByTestId('founder-analysis')).toHaveCount(0);
  // Direct calls with the business's own session are refused by the server, whatever the UI shows.
  const token = [...mock.tokens].find(([, id]) => id === USERS.client.id)![0];
  const call = (path: string, data: object) => page.evaluate(async ([p, d, t]) => (await fetch(`https://mock-project-ref.supabase.co${p}`, {
    method: 'POST', headers: { apikey: 'sb_publishable_TEST_ONLY_not_a_real_key', authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: JSON.stringify(d) })).status,
  [path, data, token] as const);
  expect(await call('/functions/v1/analyze-case', { case_id: CASE })).toBe(403);
  expect(await call('/rest/v1/rpc/founder_approve', { p_case_id: CASE })).toBe(403);
});

test('a draft withheld for verification (VERIFY FIRST) is visible in the recommendation but not pre-filled; the AI classification is kept and a verified message must be written', async ({ page }) => {
  const out = reviewedOutput(messageId(CASE)) as Record<string, unknown> & { recommendation: Record<string, unknown> };
  awaitingReview({ output: { ...out, recommendation: { ...out.recommendation,
    strategy: 'BUYER SIGNAL: asked to view on a Saturday that has passed. VERIFY FIRST: that the car is still available. NEXT MOVE: reply once confirmed.' } } });
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(page.getByTestId('recommendation')).toContainText(MSG); // the draft can still be inspected
  await expect(page.getByTestId('proposed-message')).toHaveCount(0);
  await expect(page.getByTestId('message-withheld')).toContainText('VERIFY FIRST');
  const decision = page.getByTestId('founder-decision');
  await expect(decision.getByRole('radio', { name: /YELLOW/ })).toBeChecked();
  await expect(decision.getByTestId('decision-verify-notice')).toBeVisible();
  const box = decision.getByLabel('Message the business will send');
  await expect(box).toHaveValue('');
  await decision.getByRole('radio', { name: /GREEN/ }).check(); // switching classification never brings the draft back
  await expect(box).toHaveValue('');
  await decision.getByRole('button', { name: 'Approve' }).click();
  await expect(decision.getByText('Write the message the business will send.')).toBeVisible();
  await box.fill('Thanks for your patience. The car is still available. Which day would suit you to view it?');
  await decision.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByTestId('released')).toBeVisible();
  expect(mock.recommendations.get(CASE)).toMatchObject({ classification: 'GREEN', approval_type: 'EDITED' });
});

// ---------------------------------------------------------------- fallback correction (Case B, 29 Nov 2026)
test('a rejected draft is not a rejected prospect: YELLOW pre-selected, empty message, "draft, not the prospect" notice, no "do not contact" text; RED only by choice', async ({ page }) => {
  awaitingReview({ output: reviewedOutput(messageId(CASE), 'REJECT_RECOMMENDATION'), ai_classification: null, ai_proposed_message: null });
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  const decision = page.getByTestId('founder-decision');
  await expect(decision.getByRole('radio', { name: /YELLOW/ })).toBeChecked();
  await expect(decision.getByTestId('decision-verify-notice')).toContainText('rejected the draft message, not the prospect');
  await expect(decision.getByLabel('Message the business will send')).toHaveValue('');
  await expect(decision).not.toContainText(/Do not contact/);
  await decision.getByRole('button', { name: 'Approve' }).click();
  await expect(decision.getByText('Write the message the business will send.')).toBeVisible(); // never sends an empty YELLOW
  expect(mock.recommendations.get(CASE)).toBeUndefined(); // nothing released: the case stays pending
  await decision.getByRole('radio', { name: /RED/ }).check(); // RED remains a deliberate choice
  await decision.getByRole('button', { name: 'Mark RED' }).click();
  await expect(page.getByTestId('decision-preview-instruction')).toHaveText('What to do: Do not contact this prospect.');
});

test('a previously stored rejected analysis (old "No contact" wording) opens YELLOW with the new wording; no new analysis needed', async ({ page }) => {
  const out = reviewedOutput(messageId(CASE), 'REJECT_RECOMMENDATION') as Record<string, unknown> & { recommendation: Record<string, unknown> };
  const legacy = { ...out, recommendation: { ...out.recommendation, next_action: { type: 'WAIT',
    text: 'No contact. The independent adversarial review rejected the original recommendation; see the review.' } } };
  awaitingReview({ output: legacy, ai_classification: null, ai_proposed_message: null });
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  const decision = page.getByTestId('founder-decision');
  await expect(decision.getByRole('radio', { name: /YELLOW/ })).toBeChecked();
  await expect(decision.getByTestId('decision-verify-notice')).toContainText('rejected the draft message, not the prospect');
  await expect(decision.getByLabel('Message the business will send')).toHaveValue('');
  await expect(page.getByText(/^No contact\. The independent/)).toHaveCount(0);
  await expect(page.getByText(/Draft withheld: the independent review rejected/).first()).toBeVisible();
  expect(mock.functionCalls).toEqual([]); // no paid analysis was started
});

test('insufficient evidence starts YELLOW with an explanation and an empty message (not RED)', async ({ page }) => {
  awaitingReview({ output: insufficientOutput(), status: 'INSUFFICIENT_EVIDENCE', ai_classification: null, ai_proposed_message: null });
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  const decision = page.getByTestId('founder-decision');
  await expect(decision.getByRole('radio', { name: /YELLOW/ })).toBeChecked();
  await expect(decision.getByTestId('decision-verify-notice')).toContainText('too thin');
  await expect(decision.getByLabel('Message the business will send')).toHaveValue('');
});

test('an unresolved [SELLER: …] placeholder cannot be approved from the form', async ({ page }) => {
  awaitingReview();
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  const decision = page.getByTestId('founder-decision');
  await decision.getByLabel('Message the business will send').fill('The bus is at [SELLER: inspection address]. Which day suits your mechanic?');
  await decision.getByRole('button', { name: 'Approve' }).click();
  await expect(decision.getByText('Replace the [SELLER: …] placeholder with the confirmed fact before approving.')).toBeVisible();
  expect(mock.recommendations.get(CASE)).toBeUndefined();
});

// ---------------------------------------------------------------- screenshot safeguard (only SYNTHETIC businesses since Stage 3A)
test('Stage 3A release: a business classified SYNTHETIC can choose screenshots without any preview switch; no spending is involved', async ({ page }) => {
  mock.businesses[0].data_class = 'SYNTHETIC';
  await login(page, 'client');
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'New case' }) });
  await expect(form.getByRole('button', { name: 'Upload screenshots' })).toBeEnabled();
  await expect(form.getByTestId('screenshot-unavailable')).toHaveCount(0);
  await form.getByRole('button', { name: 'Upload screenshots' }).click();
  await expect(form.getByText('Whose phone took these screenshots?')).toBeVisible();
});

test('screenshot safeguard: a business that is not SYNTHETIC (unclassified, or REAL) cannot choose screenshots (notice shown); pasted text still works', async ({ page }) => {
  mock.businesses[0].data_class = 'UNCLASSIFIED';
  await login(page, 'client');
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'New case' }) });
  await expect(form.getByRole('button', { name: 'Upload screenshots' })).toBeDisabled();
  await expect(form.getByTestId('screenshot-unavailable')).toHaveText('Screenshot reading is coming soon. Please paste the conversation text for now.');
  await expect(form.getByRole('button', { name: 'Paste conversation' })).toBeEnabled();
  await expect(form.getByLabel('Pasted conversation')).toBeVisible();
});

test('screenshot safeguard: the founder cannot start a paid analysis of a screenshot case; nothing is sent; text cases unchanged', async ({ page }) => {
  const c = mock.cases.find((x) => x.id === CASE)!;
  c.conversation_source = 'SCREENSHOTS';
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(page.getByTestId('run-analysis')).toHaveAttribute('data-gate', 'screenshots-only');
  await expect(page.getByTestId('run-analysis-screenshots')).toContainText('The AI can read pasted text only, so a paid analysis cannot run (nothing is started or charged)');
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toHaveCount(0);
  expect(mock.functionCalls).toEqual([]);
  c.conversation_source = 'TEXT';
  await page.reload();
  await expect(page.getByRole('button', { name: 'Run paid analysis' })).toBeVisible();
});

// ---------------------------------------------------------------- Stage 3C: staged analyses (database-driven)

test('staged analysis: QUEUED answer, progress follows the server (queued → analysing → reviewing → completed); the page may be closed', async ({ page }) => {
  mock.analyzeMode = 'queued';
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await page.getByRole('button', { name: 'Run paid analysis' }).click();
  await page.getByRole('button', { name: 'Run paid analysis' }).last().click();
  await expect(page.getByTestId('run-analysis-result')).toContainText('Analysis queued. It runs on the server in two steps');
  const job = page.getByTestId('analysis-job');
  await expect(job).toHaveAttribute('data-state', 'QUEUED');
  await expect(page.getByTestId('analysis-job-status')).toContainText('queued. It runs on the server; you can close this page.');
  // the founder closes the page; the server moves on; reopening shows the current state
  const list = mock.jobs.get(CASE)!;
  list[0] = { ...list[0], stage: 'REVIEWER', ui_state: 'REVIEWING' };
  await page.goto('/app/founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(page.getByTestId('analysis-job')).toHaveAttribute('data-state', 'REVIEWING');
  await expect(page.getByTestId('analysis-job-status')).toContainText('independent review (step 2 of 2)');
  list[0] = { ...list[0], state: 'COMPLETED', ui_state: 'COMPLETED', code: 'OK' };
  await expect(page.getByTestId('analysis-job')).toHaveAttribute('data-state', 'COMPLETED', { timeout: 15_000 }); // polled while active
  await expect(page.getByRole('button', { name: 'Retry the review only' })).toHaveCount(0);
});

test('staged analysis: interrupted and failed states are explicit; a reviewer-only recovery needs a confirmation and is refused clearly when spending is off', async ({ page }) => {
  mock.cases.find((x) => x.id === CASE)!.workflow_state = 'SUBMITTED';
  mock.jobs.set(CASE, [{ analysis_id: 'an-1', version: 1, stage: 'ANALYST', state: 'INTERRUPTED', ui_state: 'INTERRUPTED', code: 'INTERRUPTED_ANALYST', review_only: false, retry_review_allowed: false }]);
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(page.getByTestId('analysis-job-status')).toContainText('interrupted while the AI was working (INTERRUPTED_ANALYST). Nothing is retried automatically; its cost is held for reconciliation.');
  await expect(page.getByRole('button', { name: 'Retry the review only' })).toHaveCount(0); // no analyst answer to reuse
  mock.jobs.set(CASE, [{ analysis_id: 'an-2', version: 2, stage: 'REVIEWER', state: 'FAILED', ui_state: 'FAILED', code: 'SCHEMA_INVALID_REVIEWER', review_only: false, retry_review_allowed: true }]);
  await page.reload();
  await expect(page.getByTestId('analysis-job-status')).toContainText('failed (SCHEMA_INVALID_REVIEWER). Nothing is retried automatically.');
  mock.retryReview = 'SPENDING_DISABLED';
  await page.getByRole('button', { name: 'Retry the review only' }).click();
  await expect(page.getByTestId('retry-review-text')).toContainText("reuses the analyst's answer from v2 (that request is not repeated) and runs one paid AI review with its own spending reservation, capped at $1");
  await page.getByRole('button', { name: 'Run the review' }).click();
  await expect(page.getByTestId('analysis-job-error')).toHaveText('AI spending is switched off: the review was not started.');
  mock.retryReview = 'ok';
  await page.getByRole('button', { name: 'Retry the review only' }).click();
  await page.getByRole('button', { name: 'Run the review' }).click();
  await expect(page.getByTestId('analysis-job')).toHaveAttribute('data-state', 'REVIEWING');
  await expect(page.getByTestId('analysis-job-status')).toContainText('Analysis v3 (review only): independent review');
  expect(mock.retryCalls).toEqual(['an-2', 'an-2']);
});

test('staged analysis: a business user never sees job states and cannot start a recovery', async ({ page }) => {
  mock.jobs.set(CASE, [{ analysis_id: 'an-2', version: 2, stage: 'REVIEWER', state: 'FAILED', ui_state: 'FAILED', code: 'X', review_only: false, retry_review_allowed: true }]);
  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  await expect(page.getByTestId('analysis-job')).toHaveCount(0);
  expect(mock.requests.filter((r) => r.includes('founder_analysis_jobs') || r.includes('founder_retry_review'))).toEqual([]);
});

// ---------------------------------------------------------------- Stage 3D: WAIT is a timed, prepared message

test('3D WAIT: the founder reviews the prepared message AND its timing; the business sees only message, date/time and the send-only-if-no-reply rule; a reply first makes it stale', async ({ page }) => {
  awaitingReview({ output: waitOutput(messageId(CASE)), ai_classification: null, ai_proposed_message: WAIT_MSG });
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  await expect(page.getByTestId('follow-up-timing')).toContainText('2099-12-15 10:00');
  const decision = page.getByTestId('founder-decision');
  await expect(decision.getByLabel('Message the business will send')).toHaveValue(WAIT_MSG);
  await expect(decision.getByTestId('decision-timing-basis')).toContainText('Proposed from the conversation (check it)');
  await expect(decision.getByLabel('Date')).toHaveValue('2099-12-15');
  await expect(decision.getByLabel('Time (optional)')).toHaveValue('10:00');
  // a WAIT cannot be released without a date or condition
  await decision.getByLabel('Date').fill('');
  await decision.getByLabel('Time (optional)').fill('');
  await decision.getByRole('button', { name: 'Approve' }).click();
  await expect(decision.getByText(/This recommendation waits: choose when to send it/)).toBeVisible();
  await decision.getByLabel('Date').fill('2099-12-15');
  await decision.getByLabel('Time (optional)').fill('10:00');
  await decision.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByTestId('decision-preview-timing')).toContainText('Tuesday, 15 December 2099 at 10:00');
  await expect(page.getByTestId('decision-preview-timing')).toContainText('only if the prospect has not replied');
  await page.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByTestId('released')).toContainText(WAIT_MSG);
  expect(mock.recommendations.get(CASE)).toMatchObject({ approved_message: WAIT_MSG, send_date: '2099-12-15', send_time: '10:00', send_condition: null, send_time_zone: 'Africa/Lagos',
    next_action: 'Send the recommended message at the approved time or when the approved condition occurs, only if the prospect has not already responded.' });
  await signOut(page);

  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  await expect(page.getByTestId('approved-message')).toHaveText(WAIT_MSG);
  await expect(page.getByTestId('approved-timing')).toContainText('On Tuesday, 15 December 2099 at 10:00 (Africa/Lagos)');
  await expect(page.getByTestId('approved-timing')).toContainText('Send this only if the prospect has not replied by then');
  await expect(page.getByTestId('client-instruction')).toHaveText('What to do: Send the recommended message at the approved time or when the approved condition occurs, only if the prospect has not already responded.');
  await expect(page.getByTestId('client-recommendation')).not.toContainText(/GREEN|YELLOW|Worth Following Up|Needs Clarification|Situation/);
  await expect(page.getByRole('button', { name: 'Copy' }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open in WhatsApp' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'I sent it' })).toBeVisible();
  const body = await page.locator('body').innerText();
  for (const secret of ['SECRET-BASIS', 'BUYER SIGNAL', 'DECISION HYPOTHESIS', 'Is the Camry available?', 'timing', 'Hypothes', 'review']) {
    expect(body, `the business must not see: ${secret}`).not.toContain(secret);
  }
  await noHorizontalScroll(page);
  // the prospect replies before the scheduled time: the business submits the reply instead of sending
  await page.getByRole('button', { name: 'The prospect replied' }).click();
  await page.getByLabel('Paste the prospect’s reply').fill('I am back early. Can I view it tomorrow?');
  await page.getByRole('button', { name: 'Add reply' }).click();
  await expect(page.getByTestId('client-notice')).toContainText('Reply added');
  expect(caseState()).toBe('PROSPECT_REPLIED');
  await expect(page.getByTestId('approved-message')).toHaveCount(0); // the old message is no longer actionable
  await expect(page.getByRole('button', { name: 'I sent it' })).toHaveCount(0);
});

test('3D WAIT with FOUNDER_CONFIRM timing: no date is pre-filled; the founder chooses an event-based condition; the business sees it without any date', async ({ page }) => {
  awaitingReview({ output: waitOutput(messageId(CASE), { send_date: null, send_time: null, timing_quote: null, timing_status: 'FOUNDER_CONFIRM',
    timing_basis: 'No date in the chat: you decide when.' }), ai_classification: null, ai_proposed_message: WAIT_MSG });
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  const decision = page.getByTestId('founder-decision');
  await expect(decision.getByTestId('decision-timing-basis')).toContainText('The conversation does not fix the time: you decide.');
  await expect(decision.getByLabel('Date')).toHaveValue('');
  await decision.getByLabel('Or when this happens').fill('after the prospect is back from Port Harcourt');
  await decision.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByTestId('released')).toBeVisible();
  expect(mock.recommendations.get(CASE)).toMatchObject({ send_date: null, send_time: null, send_condition: 'after the prospect is back from Port Harcourt' });
  await signOut(page);
  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  await expect(page.getByTestId('approved-timing')).toContainText('When: after the prospect is back from Port Harcourt');
  await expect(page.getByTestId('approved-timing')).not.toContainText(/20\d\d/);
  await expect(page.getByTestId('client-instruction')).toHaveText('What to do: Send the recommended message at the approved time or when the approved condition occurs, only if the prospect has not already responded.');
  expect(mock.recommendations.get(CASE)).toMatchObject({ next_action: 'Send the recommended message at the approved time or when the approved condition occurs, only if the prospect has not already responded.' });
});

test('3D: an immediate (non-WAIT) recommendation is unchanged — no timing is required and the business sees no sending time', async ({ page }) => {
  awaitingReview();
  await login(page, 'founder');
  await page.goto(`/app/founder/case/${CASE}`);
  const decision = page.getByTestId('founder-decision');
  await expect(decision.getByTestId('decision-timing')).toContainText('(optional)');
  await decision.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByTestId('released')).toBeVisible();
  expect(mock.recommendations.get(CASE)).toMatchObject({ send_date: null, send_condition: null, send_time_zone: null });
  await signOut(page);
  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  await expect(page.getByTestId('approved-message')).toBeVisible();
  await expect(page.getByTestId('approved-timing')).toHaveCount(0);
  await expect(page.getByTestId('client-instruction')).toHaveText('What to do: Send the recommended message only if the prospect has not already responded.');
});

test('3D historical compatibility: a recommendation released before this change (legacy free-text situation and next step, GREEN) shows neither text nor the badge; the instruction is derived', async ({ page }) => {
  awaitingReview();
  mock.cases.find((x) => x.id === CASE)!.workflow_state = 'CLIENT_ACTION_REQUIRED';
  mock.recommendations.set(CASE, { classification: 'GREEN', deal_situation: 'LEGACY-SITUATION: the prospect seemed keen on the price.', next_action: 'LEGACY-NEXT: push for Saturday.',
    approved_message: MSG, published_at: '2026-10-12T10:00:00Z', approval_type: 'UNCHANGED' });
  await login(page, 'client');
  await page.goto(`/app/client/case/${CASE}`);
  await expect(page.getByTestId('approved-message')).toHaveText(MSG);
  await expect(page.getByTestId('client-instruction')).toHaveText('What to do: Send the recommended message only if the prospect has not already responded.');
  const body = await page.locator('body').innerText();
  for (const hidden of ['LEGACY-SITUATION', 'LEGACY-NEXT', 'GREEN', 'Worth Following Up', 'Situation']) expect(body, `the business must not see: ${hidden}`).not.toContain(hidden);
  await expect(page.getByRole('button', { name: 'Copy' }).first()).toBeVisible();
});
