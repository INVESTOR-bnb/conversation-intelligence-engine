#!/usr/bin/env node
// Renders the synthetic scenarios into phone-sized PNG/JPEG screenshots plus a ground-truth file per scenario.
// Offline: local Chromium only, no network, no model call. Usage: node render.mjs [scenario-id ...]
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, speakerOf } from './scenarios.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const VIEW = { width: 412, height: 915 }; // ≈ 1080 × 2400 at the scale below (a common Android screen)
const SCALE = 2.625;

const THEMES = {
  light: { bg: '#efe7de', header: '#1f7a6d', headerText: '#fff', inBubble: '#ffffff', outBubble: '#d9fdd3', text: '#111b21', meta: '#667781', sep: '#e1f2fb', sepText: '#54656f', quoteBar: '#06cf9c', quoteBg: 'rgba(0,0,0,0.05)', status: '#185e55' },
  dark: { bg: '#0b141a', header: '#202c33', headerText: '#e9edef', inBubble: '#202c33', outBubble: '#005c4b', text: '#e9edef', meta: '#8696a0', sep: '#182229', sepText: '#8696a0', quoteBar: '#06cf9c', quoteBg: 'rgba(255,255,255,0.06)', status: '#111b21' },
};
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');

function page(sc, items, t) {
  const fs = 15 * (sc.capture.fontScale ?? 1);
  const rows = items.map((it) => {
    if (it.date) return `<div class="sep"><span>${esc(it.date)}</span></div>`;
    if (it.system) return `<div class="sep sys" data-seq="${it.seq}"><span>${esc(it.system)}</span></div>`;
    const q = it.quoted ? `<div class="quote"><b>${esc(it.quoted.sender_label ?? '')}</b><div>${esc(it.quoted.text)}</div></div>` : '';
    const name = it.sender_label ? `<div class="name">${esc(it.sender_label)}</div>` : '';
    const fwd = it.forwarded ? '<div class="fwd">↪ Forwarded</div>' : '';
    const ed = it.edited ? '<span class="edited">Edited</span> ' : '';
    const ticks = it.side === 'out' ? ' <span class="ticks">✓✓</span>' : '';
    const italic = it.kind === 'DELETED' ? ' italic' : '';
    return `<div class="row ${it.side}" data-seq="${it.seq}"><div class="b${italic}">${name}${fwd}${q}<span class="txt">${esc(it.text)}</span><span class="meta">${ed}${esc(it.time)}${ticks}</span></div></div>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0} body{font-family:Inter,"DejaVu Sans",sans-serif,"Noto Color Emoji";background:${t.bg};width:${VIEW.width}px;height:${VIEW.height}px;overflow:hidden;display:flex;flex-direction:column}
  .status{height:24px;background:${t.status};color:#fff;font-size:12px;display:flex;justify-content:space-between;padding:4px 12px}
  .hdr{height:56px;background:${t.header};color:${t.headerText};display:flex;align-items:center;gap:10px;padding:0 10px;font-size:17px}
  .av{width:36px;height:36px;border-radius:50%;background:#9bb;display:inline-block}
  .chat{flex:1;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end;padding:6px 8px}
  .sep{text-align:center;margin:8px 0}.sep span{background:${t.sep};color:${t.sepText};font-size:12.5px;padding:4px 10px;border-radius:8px;display:inline-block}
  .row{display:flex;margin:3px 0}.row.out{justify-content:flex-end}
  .b{max-width:78%;padding:6px 8px 6px 9px;border-radius:8px;font-size:${fs}px;line-height:1.32;color:${t.text};position:relative}
  .row.in .b{background:${t.inBubble}}.row.out .b{background:${t.outBubble}}
  .italic .txt{font-style:italic;color:${t.meta}}
  .meta{float:right;font-size:11px;color:${t.meta};margin:6px 0 -4px 10px}
  .ticks{color:#53bdeb}.edited{font-style:italic}
  .name{font-size:12.5px;font-weight:600;color:#c2410c;margin-bottom:2px}
  .fwd{font-size:12px;font-style:italic;color:${t.meta};margin-bottom:2px}
  .quote{background:${t.quoteBg};border-left:4px solid ${t.quoteBar};border-radius:6px;padding:4px 6px;margin-bottom:4px;font-size:13px}.quote b{color:${t.quoteBar};font-size:12.5px}
  .bar{height:52px;background:${t.header};opacity:.95}
  </style></head><body><div class="status"><span>10:15</span><span>▂▄▆ 82%</span></div>
  <div class="hdr"><span>←</span><span class="av"></span><span>${esc(sc.contact)}</span></div>
  <div class="chat">${rows}</div><div class="bar"></div></body></html>`;
}

function groundTruth(sc) {
  let seq = 0; let date = null; const items = [];
  for (const it of sc.messages) {
    if (it.date) { date = it.date; items.push(it); continue; }
    seq += 1;
    if (it.system) { items.push({ ...it, seq, gt: { seq, side: 'CENTER', speaker: 'SYSTEM', sender_label: null, text: it.system, time_raw: null, date_label: date, kind: 'SYSTEM', quoted: null, flags: [] } }); continue; }
    const flags = [...(it.forwarded ? ['FORWARDED'] : []), ...(it.edited ? ['EDITED'] : [])];
    items.push({ ...it, seq, gt: {
      seq, side: it.side === 'out' ? 'RIGHT' : 'LEFT', speaker: speakerOf(it.side, sc.owner_role, sc.chat_type, it.sender_label),
      sender_label: it.sender_label ?? null, text: it.text, time_raw: it.time, date_label: date, kind: it.kind,
      quoted: it.quoted ?? null, flags } });
  }
  return items;
}

async function shoot(browser, sc, items, file, clipFrac) {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE });
  const p = await ctx.newPage();
  await p.setContent(page(sc, items, THEMES[sc.theme]), { waitUntil: 'load' });
  const vis = {};
    let clip = { x: 0, y: 0, width: VIEW.width, height: VIEW.height };
  if (clipFrac) { // cut through the first and the last message bubble (fractions of their own height)
    const rows = await p.locator('.row[data-seq]').all();
    const first = await rows[0].boundingBox(); const last = await rows[rows.length - 1].boundingBox();
    const top = first.y + first.height * clipFrac.cutFirst; const bottom = last.y + last.height * clipFrac.cutLast;
    clip = { x: 0, y: Math.round(top), width: VIEW.width, height: Math.round(bottom - top) };
  }
  for (const el of await p.locator('[data-seq]').all()) {
    const seq = Number(await el.getAttribute('data-seq')); const r = await el.boundingBox();
    if (!r || r.y + r.height <= clip.y || r.y >= clip.y + clip.height) continue;
    vis[seq] = r.y < clip.y ? 'CROPPED_TOP' : r.y + r.height > clip.y + clip.height ? 'CROPPED_BOTTOM' : 'FULL';
  }
  const type = sc.capture.jpegQuality ? 'jpeg' : 'png';
  const buf = await p.screenshot({ clip, type, ...(type === 'jpeg' ? { quality: sc.capture.jpegQuality } : {}) });
  await ctx.close();
  const name = `${file}.${type === 'jpeg' ? 'jpg' : 'png'}`;
  writeFileSync(join(HERE, 'images', name), buf);
  return { file: `images/${name}`, sha256: createHash('sha256').update(buf).digest('hex'), visibility: vis };
}

async function main() {
  const only = new Set(process.argv.slice(2));
  mkdirSync(join(HERE, 'images'), { recursive: true });
  const browser = await chromium.launch();
  for (const sc of SCENARIOS) {
    if (only.size && !only.has(sc.id)) continue;
    const items = groundTruth(sc);
    const images = [];
    if (sc.capture.mode === 'overlap') {
      const msgIdx = items.map((it, i) => (it.seq ? i : -1)).filter((i) => i >= 0);
      const per = Math.ceil((msgIdx.length + sc.capture.overlapMessages * (sc.capture.count - 1)) / sc.capture.count);
      for (let k = 0; k < sc.capture.count; k++) {
        const start = k * (per - sc.capture.overlapMessages); const end = Math.min(msgIdx.length, start + per);
        const from = msgIdx[start]; const to = msgIdx[end - 1];
        let sub = items.slice(from, to + 1);
        const lastDate = [...items.slice(0, from)].reverse().find((x) => x.date); // keep the date context only if visible
        if (k === 0 && lastDate && !sub[0].date) sub = [lastDate, ...sub];
        images.push(await shoot(browser, sc, sub, `${sc.id}-${k + 1}`));
      }
    } else if (sc.capture.mode === 'clip') {
      for (const [k, c] of sc.capture.clips.entries()) images.push(await shoot(browser, sc, items, `${sc.id}-${k + 1}`, c));
    } else {
      images.push(await shoot(browser, sc, items, `${sc.id}-1`));
    }
    // expected transcript: every message visible in at least one image, once (overlaps merged), with its flags
    const expected = [];
    for (const it of items.filter((x) => x.seq)) {
      const seen = images.map((im, i) => ({ pos: i + 1, v: im.visibility[it.seq] })).filter((x) => x.v);
      if (!seen.length) continue;
      const full = seen.some((x) => x.v === 'FULL');
      const flags = [...it.gt.flags, ...(full ? [] : [seen[0].v])];
      expected.push({ ...it.gt, flags, fully_visible: full, sources: seen.map((x) => ({ position: x.pos })) });
    }
    const truth = { schema: 'rre-benchmark-truth/1', id: sc.id, title: sc.title, theme: sc.theme.toUpperCase(),
      screenshot_owner_role: sc.owner_role, chat_type: sc.chat_type,
      images: images.map((im, i) => ({ position: i + 1, file: im.file, sha256: im.sha256 })), expected_messages: expected };
    writeFileSync(join(HERE, 'scenarios', `${sc.id}.json`), JSON.stringify(truth, null, 2) + '\n');
    console.log(`${sc.id}: ${images.length} image(s), ${expected.length} expected messages`);
  }
  await browser.close();
}
await main();
