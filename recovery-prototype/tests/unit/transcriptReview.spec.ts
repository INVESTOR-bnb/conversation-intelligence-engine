// Stage 3A: business transcript review rules (pure logic; the database enforces the same at confirmation).
import { expect, test } from '@playwright/test';
import {
  addMessage, canRemove, confirmBlockers, editSummary, editText, removeMessage, reviewQueue, setSpeaker, speakerLabel, type Transcript,
} from '../../src/live/transcript';

const T = (): Transcript => ({ schema: 'rre-transcript/1', messages: [
  { seq: 1, speaker: 'PROSPECT', kind: 'TEXT', text: 'Good morning Kemi. Is the terrace still available?', time_raw: '09:02', date_label: 'Yesterday', flags: [], confidence: 'HIGH' },
  { seq: 2, speaker: 'SELLER', kind: 'MEDIA_PLACEHOLDER', text: 'Cedar Ridge Unit 14 Site Plan (TEST).pdf', time_raw: '09:05', date_label: 'Yesterday', flags: ['FORWARDED'], confidence: 'HIGH' },
  { seq: 3, speaker: 'PROSPECT', kind: 'TEXT', text: 'Ok', time_raw: '09:06', date_label: 'Yesterday', flags: ['POSSIBLE_DUPLICATE'], confidence: 'HIGH' },
  { seq: 4, speaker: 'PROSPECT', kind: 'TEXT', text: 'Ok', time_raw: '09:06', date_label: 'Yesterday', flags: ['POSSIBLE_DUPLICATE'], confidence: 'HIGH' },
  { seq: 5, speaker: 'UNCLEAR', kind: 'DELETED', text: 'This message was deleted', time_raw: '09:07', date_label: 'Yesterday', flags: [], confidence: 'HIGH' },
  { seq: 6, speaker: 'PROSPECT', kind: 'TEXT', text: 'Thanks 👍🏾', time_raw: '09:08', date_label: 'Today', flags: [], confidence: 'HIGH' },
  { seq: 7, speaker: 'UNCLEAR', kind: 'UNREADABLE_SCREENSHOT', text: 'Screenshot 3 could not be read', time_raw: null, date_label: null, flags: [], confidence: 'LOW' },
] });

test('every flagged item, event, unclear speaker and unreadable screenshot is listed for checking — regardless of HIGH confidence', () => {
  const q = reviewQueue(T());
  expect(q.map((x) => x.seq)).toEqual([2, 3, 4, 5, 7]);
  expect(q.find((x) => x.seq === 2)!.reasons.join(' ')).toContain('Forwarded — not written by this person');
  expect(q.find((x) => x.seq === 5)!.reasons).toEqual(expect.arrayContaining(['Choose who sent this']));
  expect(reviewQueue(T()).some((x) => x.seq === 1 || x.seq === 6)).toBe(false); // plain, unflagged messages are in the full list only
});

test('confirmation is blocked while a speaker is unclear (unless "Not sure") or an unreadable screenshot remains', () => {
  let t = T();
  expect(confirmBlockers(t)).toHaveLength(2);
  t = setSpeaker(t, 5, 'NOT_SURE');
  t = removeMessage(t, 7);
  expect(confirmBlockers(t)).toEqual([]);
  expect(t.messages.find((m) => m.seq === 5)).toMatchObject({ speaker: 'UNCLEAR', speaker_not_sure: true, original_speaker: 'UNCLEAR' });
});

test('editing keeps the original wording; events can never be turned into statements', () => {
  const t = editText(T(), 6, 'Thanks 👍🏽');
  expect(t.messages[5]).toMatchObject({ text: 'Thanks 👍🏽', original_text: 'Thanks 👍🏾' });
  expect(() => editText(T(), 5, 'I will pay tomorrow')).toThrow('EVENT_NOT_EDITABLE');
  expect(() => editText(T(), 2, 'Here is the plan')).toThrow('EVENT_NOT_EDITABLE');
  expect(() => editText(T(), 1, '   ')).toThrow('EMPTY_TEXT');
  expect(T().messages[5].text).toBe('Thanks 👍🏾'); // pure: the input is not changed
});

test('removal only for events, unreadable placeholders and possible duplicates; genuine statements stay', () => {
  expect(canRemove(T().messages[0])).toBe(false);
  expect(() => removeMessage(T(), 1)).toThrow('NOT_REMOVABLE');
  const t = removeMessage(T(), 4);
  expect(t.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(t.messages.filter((m) => m.text === 'Ok')).toHaveLength(1);
});

test('added messages are always marked as added by the business, placed where asked, and renumbered', () => {
  const t = addMessage(T(), 6, { speaker: 'SELLER', text: 'Safe trip 🙏🏽', time_raw: '09:10' });
  expect(t.messages[6]).toMatchObject({ seq: 7, speaker: 'SELLER', kind: 'TEXT', text: 'Safe trip 🙏🏽', added_by_business: true, date_label: 'Today' });
  expect(t.messages).toHaveLength(8);
  expect(editSummary(T(), t)).toBe('1 added');
  expect(speakerLabel('SELLER')).toBe('You');
  expect(speakerLabel('PROSPECT')).toBe('Customer');
});
