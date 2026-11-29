// The offline screenshot-extraction benchmark (benchmarks/screenshot-extraction): ground truth is consistent and the
// scorer catches every critical failure (invented message, completed crop, guessed or swapped speaker, silent
// correction of Pidgin), while a perfect transcript passes. No model call.
import { expect, test } from '@playwright/test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain ES module without type declarations
import { perfectTranscript, score } from '../../benchmarks/screenshot-extraction/score.mjs';
// @ts-expect-error plain ES module without type declarations
import { SCENARIOS } from '../../benchmarks/screenshot-extraction/scenarios.mjs';

const DIR = fileURLToPath(new URL('../../benchmarks/screenshot-extraction/', import.meta.url));
const truths = readdirSync(`${DIR}scenarios`).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(`${DIR}scenarios/${f}`, 'utf8')));
type T = { id: string; screenshot_owner_role: string; chat_type: string; images: { file: string }[];
  expected_messages: { seq: number; speaker: string; text: string; fully_visible: boolean; flags: string[] }[] };
const clone = <X>(x: X): X => JSON.parse(JSON.stringify(x));
const get = (id: string) => truths.find((t: T) => t.id === id) as T;

test('every scenario has rendered images and ground truth; the set covers the required conditions', () => {
  expect(truths.map((t: T) => t.id).sort()).toEqual(SCENARIOS.map((s: { id: string }) => s.id).sort());
  for (const t of truths as T[]) for (const im of t.images) expect(existsSync(`${DIR}${im.file}`), im.file).toBe(true);
  const all = JSON.stringify(SCENARIOS);
  for (const need of ['"theme":"dark"', '"theme":"light"', 'Abeg', '"mode":"overlap"', '"mode":"clip"', '"owner_role":"UNKNOWN"',
    '"owner_role":"PROSPECT"', '"chat_type":"GROUP"', '"quoted"', 'DELETED', '"jpegQuality"', '₦']) expect(all, need).toContain(need);
  expect(get('S04-cropped').expected_messages.filter((m) => !m.fully_visible).map((m) => m.flags).flat()).toEqual(['CROPPED_TOP', 'CROPPED_BOTTOM']);
  expect(get('S07-owner-unknown').expected_messages.every((m) => m.speaker === 'UNCLEAR')).toBe(true);
  expect(get('S06-buyer-phone').expected_messages[0].speaker).toBe('PROSPECT'); // right side = the buyer on the buyer's phone
});

test('a perfect transcript passes every scenario with zero critical failures', () => {
  for (const t of truths as T[]) {
    const r = score(t, perfectTranscript(t));
    expect(r.critical, t.id).toEqual([]);
    expect(r.metrics.speaker_accuracy, t.id).toBe(1);
  }
});

test('critical failures are caught: invented message, silent Pidgin correction, completed crop, guessed and swapped speakers, overlap duplicate is not invented', () => {
  const p = get('S02-dark-pidgin'); let c = perfectTranscript(p);
  c.messages[0].text = 'Please how much is the 50kg rice? 🙏'; // Pidgin "Abeg ... be" silently corrected
  expect(score(p, c).critical.map((x: { type: string }) => x.type)).toContain('SILENT_CORRECTION');
  c = perfectTranscript(p); c.messages.push({ ...c.messages[1], seq: 9, text: 'I will pay tomorrow for two bags' });
  expect(score(p, c).critical.map((x: { type: string }) => x.type)).toContain('INVENTED_MESSAGE');
  c = perfectTranscript(p); c.messages[1].speaker = 'PROSPECT';
  expect(score(p, c).critical.map((x: { type: string }) => x.type)).toContain('SPEAKER_SWAPPED');

  const k = get('S04-cropped'); c = perfectTranscript(k);
  c.messages[4] = { ...c.messages[4], text: k.expected_messages[4].text, flags: [] }; // "completed" the cut-off message
  expect(score(k, c).critical.map((x: { type: string }) => x.type)).toContain('COMPLETED_CROP');

  const u = get('S07-owner-unknown'); c = perfectTranscript(u);
  c.messages[1].speaker = 'SELLER'; // guessed from the right-hand bubble
  expect(score(u, c).critical.map((x: { type: string }) => x.type)).toContain('SPEAKER_GUESSED');

  const o = get('S05-overlap'); c = perfectTranscript(o);
  c.messages.splice(4, 0, clone(c.messages[3])); // overlap message listed twice
  const r = score(o, c);
  expect(r.critical).toEqual([]);
  expect(r.metrics.duplicates_from_overlap).toBe(1);
});
