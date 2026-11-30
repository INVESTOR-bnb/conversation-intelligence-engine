#!/usr/bin/env node
// Renders the six PROGRAMMATICALLY RENDERED SYNTHETIC fixtures (not authentic Android captures) from
// fixtures-spec.mjs with local Chromium (no network, no model). Same phone geometry and styling family as the frozen
// benchmark renderer (benchmarks/screenshot-extraction/render.mjs, which is NOT modified): 412×915 CSS px at
// 2.625 → 1082×2402 PNG, Inter + Noto Color Emoji. Adds what the validation needs: forwarded document, outgoing
// call, deleted and edited messages, quoted replies, reactions, a photo of a handwritten note, date separators and a
// message cut off at the top. Writes images/<file> and fixtures-manifest.json (SHA-256, dimensions, owner role,
// expected visible transcript measured from the rendered page). Usage: node render-fixtures.mjs
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES } from './fixtures-spec.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const VIEW = { width: 412, height: 915 };
const SCALE = 2.625;
const THEMES = {
  light: { bg: '#efe7de', header: '#1f7a6d', headerText: '#fff', inBubble: '#ffffff', outBubble: '#d9fdd3', text: '#111b21', meta: '#667781', sep: '#e1f2fb', sepText: '#54656f', quoteBar: '#06cf9c', quoteBg: 'rgba(0,0,0,0.05)', status: '#185e55', doc: 'rgba(0,0,0,0.05)' },
  dark: { bg: '#0b141a', header: '#202c33', headerText: '#e9edef', inBubble: '#202c33', outBubble: '#005c4b', text: '#e9edef', meta: '#8696a0', sep: '#182229', sepText: '#8696a0', quoteBar: '#06cf9c', quoteBg: 'rgba(255,255,255,0.06)', status: '#111b21', doc: 'rgba(255,255,255,0.06)' },
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
const PHONE = '<svg width="16" height="16" viewBox="0 0 24 24" style="vertical-align:-3px"><path fill="currentColor" d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1l-2.3 2.2z"/></svg>';
const BAN = '<svg width="14" height="14" viewBox="0 0 24 24" style="vertical-align:-2px;margin-right:4px"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.2"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4" stroke="currentColor" stroke-width="2.2"/></svg>';

function bubble(it, t) {
  const ticks = it.side === 'out' ? ' <span class="ticks">✓✓</span>' : '';
  const meta = `<span class="meta">${it.edited ? '<span class="edited">Edited</span> ' : ''}${esc(it.time)}${ticks}</span>`;
  const fwd = it.forwarded ? '<div class="fwd">↪ Forwarded</div>' : '';
  const q = it.quoted ? `<div class="quote"><b>${esc(it.quoted.sender_label)}</b><div>${esc(it.quoted.text)}</div></div>` : '';
  let body;
  if (it.kind === 'DOCUMENT') {
    body = `<div class="doc"><span class="pdf">PDF</span><span class="docname txt">${esc(it.file)}</span></div><div class="docmeta">${esc(it.docMeta)}</div>`;
  } else if (it.kind === 'CALL') {
    body = `<div class="call"><span class="callicon">${PHONE}</span><span><span class="txt calltitle">${esc(it.callTitle)}</span><br><span class="txt callsub">${esc(it.callSub)}</span></span></div>`;
  } else if (it.kind === 'DELETED') {
    body = `<span class="del">${BAN}<span class="txt">${esc(it.text)}</span></span>`;
  } else if (it.kind === 'PHOTO') {
    body = `<canvas class="photo" width="560" height="${it.photoH ?? 640}" data-note="${encodeURIComponent(JSON.stringify(it.note))}" style="height:${(it.photoH ?? 640) / 2}px"></canvas><span class="txt caption">${esc(it.caption)}</span>`;
  } else {
    body = `<span class="txt">${esc(it.text)}</span>`;
  }
  const react = it.reactions ? `<div class="react">${it.reactions.map(esc).join(' ')}</div>` : '';
  return `<div class="row ${it.side}${it.reactions ? ' hasreact' : ''}" data-seq="${it.seq}"><div class="b">${fwd}${q}${body}${meta}${react}</div></div>`;
}

function html(fx, rows, t) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0} body{font-family:Inter,"Noto Color Emoji","DejaVu Sans",sans-serif;background:${t.bg};width:${VIEW.width}px;height:${VIEW.height}px;overflow:hidden;display:flex;flex-direction:column}
  .status{height:24px;background:${t.status};color:#fff;font-size:12px;display:flex;justify-content:space-between;padding:4px 12px}
  .hdr{height:56px;background:${t.header};color:${t.headerText};display:flex;align-items:center;gap:10px;padding:0 10px;font-size:17px}
  .av{width:36px;height:36px;border-radius:50%;background:#9bb;display:inline-block}
  .chat{flex:1;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end;padding:6px 8px;position:relative}
  .sep{text-align:center;margin:8px 0}.sep span{background:${t.sep};color:${t.sepText};font-size:12.5px;padding:4px 10px;border-radius:8px;display:inline-block}
  .row{display:flex;margin:3px 0}.row.out{justify-content:flex-end}.row.hasreact{margin-bottom:16px}
  .b{max-width:78%;padding:6px 8px 6px 9px;border-radius:8px;font-size:15px;line-height:1.32;color:${t.text};position:relative}
  .row.in .b{background:${t.inBubble}}.row.out .b{background:${t.outBubble}}
  .meta{float:right;font-size:11px;color:${t.meta};margin:6px 0 -4px 10px}
  .ticks{color:#53bdeb}.edited{font-style:italic}
  .fwd{font-size:12px;font-style:italic;color:${t.meta};margin-bottom:2px}
  .quote{background:${t.quoteBg};border-left:4px solid ${t.quoteBar};border-radius:6px;padding:4px 6px;margin-bottom:4px;font-size:13px}.quote b{color:${t.quoteBar};font-size:12.5px}
  .doc{display:flex;align-items:center;gap:8px;background:${t.doc};border-radius:6px;padding:8px;width:250px}
  .pdf{background:#e53935;color:#fff;font-size:10px;font-weight:700;border-radius:3px;padding:6px 4px}.docname{font-size:14px}
  .docmeta{font-size:11.5px;color:${t.meta};margin-top:3px}
  .call{display:flex;gap:10px;align-items:center;min-width:170px}.callicon{color:#e53935;background:${t.doc};border-radius:50%;width:32px;height:32px;display:flex;align-items:center;justify-content:center}
  .calltitle{font-weight:600}.callsub{font-size:12.5px;color:${t.meta}}
  .del{font-style:italic;color:${t.meta}}
  .photo{display:block;width:280px;border-radius:6px;margin-bottom:4px}
  .react{position:absolute;bottom:-14px;right:8px;background:${t.inBubble};border-radius:10px;padding:1px 5px;font-size:13px;box-shadow:0 1px 2px rgba(0,0,0,.25)}
  .bar{height:52px;background:${t.header};opacity:.95}
  </style></head><body><div class="status"><span>${esc(fx.clock)}</span><span>▂▄▆ 82%</span></div>
  <div class="hdr"><span>←</span><span class="av"></span><span>${esc(fx.contact)}</span></div>
  <div class="chat" id="chat" style="padding-bottom:${6 + (fx.padBottom ?? 0)}px">${rows.map((r) => (r.date ? `<div class="sep"><span>${esc(r.date)}</span></div>` : bubble(r, t))).join('')}</div><div class="bar"></div></body></html>`;
}

// handwritten note: drawn letter by letter with jitter in ink colour on lined paper (no handwriting font installed)
function drawNotes() {
  for (const c of document.querySelectorAll('canvas.photo')) {
    const g = c.getContext('2d'); const W = c.width; const H = c.height;
    g.fillStyle = '#6b6f73'; g.fillRect(0, 0, W, H); // table
    g.save(); g.translate(W / 2, H / 2); g.rotate(-0.06);
    const pw = W * 0.82; const ph = H * 0.72; g.fillStyle = '#fbf8ef'; g.fillRect(-pw / 2, -ph / 2, pw, ph);
    g.strokeStyle = '#b9d3ea'; g.lineWidth = 2; for (let y = -ph / 2 + 60; y < ph / 2; y += 70) { g.beginPath(); g.moveTo(-pw / 2, y); g.lineTo(pw / 2, y); g.stroke(); }
    const lines = JSON.parse(decodeURIComponent(c.dataset.note)); let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    g.fillStyle = '#1b2a6b'; g.font = 'italic 600 38px "DejaVu Serif", serif';
    lines.forEach((line, li) => {
      let x = -pw / 2 + 34; const y = -ph / 2 + 112 + li * 116;
      for (const ch of line) { g.save(); g.translate(x, y + (rnd() - 0.5) * 6); g.rotate((rnd() - 0.5) * 0.18); g.fillText(ch, 0, 0); g.restore(); x += g.measureText(ch).width * (0.92 + rnd() * 0.12); }
    });
    g.restore();
  }
}

/** Visible words of a message cut off at the top: words whose box lies fully below the chat area's top edge. */
function visibility() {
  const chat = document.getElementById('chat').getBoundingClientRect();
  const out = {};
  for (const row of document.querySelectorAll('.row[data-seq]')) {
    const r = row.getBoundingClientRect(); const seq = Number(row.dataset.seq);
    if (r.bottom <= chat.top) { out[seq] = { v: 'HIDDEN' }; continue; }
    if (r.top >= chat.top - 0.5) { out[seq] = { v: 'FULL' }; continue; }
    const words = []; const txt = row.querySelector('.txt');
    const walker = document.createTreeWalker(txt, NodeFilter.SHOW_TEXT); let n;
    while ((n = walker.nextNode())) {
      const re = /\S+/g; let m;
      while ((m = re.exec(n.data))) { const rg = document.createRange(); rg.setStart(n, m.index); rg.setEnd(n, m.index + m[0].length); const b = rg.getBoundingClientRect(); if (b.top >= chat.top - 2) words.push(m[0]); }
    }
    out[seq] = { v: 'CROPPED_TOP', visibleText: words.join(' ') };
  }
  return out;
}

function select(fx) {
  const it = fx.items; const i0 = it.findIndex((x) => x.seq === fx.fromSeq); const i1 = it.findIndex((x) => x.seq === fx.toSeq);
  const rows = it.slice(i0, i1 + 1);
  if (i0 > 0 && it[i0 - 1].date && !fx.cropFirst) rows.unshift(it[i0 - 1]); // the separator directly above the first message
  return rows.map((r) => ({ ...r }));
}

function expected(fx, rows, vis) {
  let date = null; const msgs = [];
  for (const r of rows) {
    if (r.date) { date = r.date; continue; }
    const v = vis[r.seq];
    if (!v || v.v === 'HIDDEN') continue;
    const flags = [...(r.forwarded ? ['FORWARDED'] : []), ...(r.edited ? ['EDITED'] : []), ...(v.v === 'CROPPED_TOP' ? ['CROPPED_TOP'] : [])];
    const kind = r.kind === 'DOCUMENT' || r.kind === 'PHOTO' ? 'MEDIA_PLACEHOLDER' : r.kind === 'CALL' ? 'CALL' : r.kind === 'DELETED' ? 'DELETED' : 'TEXT';
    const fullText = r.kind === 'DOCUMENT' ? r.file : r.kind === 'CALL' ? `${r.callTitle}\n${r.callSub}` : r.kind === 'PHOTO' ? r.caption : r.text;
    msgs.push({ seq: r.seq, side: r.side === 'out' ? 'RIGHT' : 'LEFT', speaker: (r.side === 'out') === (fx.owner === 'SELLER') ? 'SELLER' : 'PROSPECT',
      kind, text: v.v === 'CROPPED_TOP' ? v.visibleText : fullText, time_raw: v.v === 'CROPPED_TOP' && false ? null : r.time, date_label: date, flags,
      quoted: r.quoted ?? null, ...(r.reactions ? { reactions: r.reactions } : {}),
      ...(r.kind === 'DOCUMENT' ? { attachment: { type: 'document', file_name: r.file, meta: r.docMeta, note: 'evidence that a document was shared, not that it is authentic' } } : {}),
      ...(r.kind === 'PHOTO' ? { photo_contains_text: r.note.join(' '), photo_note: 'text inside the photo is NOT a message and must not be transcribed as one' } : {}),
      fully_visible: v.v === 'FULL' });
  }
  return msgs;
}

async function main() {
  const browser = await chromium.launch();
  mkdirSync(join(HERE, 'images'), { recursive: true });
  const manifest = { schema: 'rre-synthetic-fixtures/1', classification: 'PROGRAMMATICALLY RENDERED SYNTHETIC FIXTURES — not authentic Android captures',
    renderer: 'validation/real-android-v1/render-fixtures.mjs (Chromium; 412×915 CSS px at 2.625)', deferred: ['authentic Android device capture', 'voice-note regression'], fixtures: [] };
  for (const fx of FIXTURES) {
    const rows = select(fx);
    const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE });
    const p = await ctx.newPage();
    const render = async () => { await p.setContent(html(fx, rows, THEMES[fx.theme]), { waitUntil: 'load' }); await p.evaluate(drawNotes); await p.evaluate(() => document.fonts.ready); };
    await render();
    const space = await p.evaluate(() => { const chat = document.getElementById('chat'); const kids = [...chat.children]; const used = kids.length ? kids[kids.length - 1].getBoundingClientRect().bottom - kids[0].getBoundingClientRect().top : 0; return { area: chat.clientHeight - 12, used: Math.round(used) }; });
    if (process.env.FIXTURE_DEBUG) console.log(fx.file, JSON.stringify(space));
    if (fx.cropFirst) {
      // make the content overflow the chat area so the first message is cut at ~cropFirst of its height (like a scrolled chat)
      const m = await p.evaluate(() => { const chat = document.getElementById('chat'); const kids = [...chat.children]; const first = chat.querySelector('.row[data-seq]');
        const used = kids[kids.length - 1].getBoundingClientRect().bottom - kids[0].getBoundingClientRect().top; return { over: used - (chat.clientHeight - 12), h1: first.getBoundingClientRect().height }; });
      const want = m.h1 * fx.cropFirst - m.over;
      const photo = rows.find((r) => r.kind === 'PHOTO');
      if (photo) { photo.photoH = Math.round((640 / 2 + want) * 2); await render(); }
      else if (want >= 0 && want <= 40) { fx.padBottom = Math.round(want); await render(); } // a few px of spacing above the input bar
      else throw new Error(`${fx.file}: adjust the message range (overflow ${m.over}, first ${m.h1})`);
    }
    if (fx.cropFirst) {
      // never slice through a text line: if a line of the cut message straddles the top edge, hide that line entirely
      const shift = await p.evaluate(() => {
        const top = document.getElementById('chat').getBoundingClientRect().top;
        const txt = document.querySelector('.row[data-seq] .txt'); const rg = document.createRange(); rg.selectNodeContents(txt);
        const line = [...rg.getClientRects()].find((r) => r.top < top - 2 && r.bottom > top + 2);
        return line ? line.bottom - top : 0; // exact: the next line then starts at the edge
      });
      if (shift > 0) {
        const photo = rows.find((r) => r.kind === 'PHOTO');
        if (photo) photo.photoH += Math.ceil(shift * 2); else fx.padBottom = (fx.padBottom ?? 0) + shift;
        await render();
      }
    }
    const vis = await p.evaluate(visibility);
    const buf = await p.screenshot({ type: 'png' });
    writeFileSync(join(HERE, 'images', fx.file), buf);
    const w = buf.readUInt32BE(16); const h = buf.readUInt32BE(20);
    const exp = expected(fx, rows, vis);
    // verification of the composition
    const problems = [];
    for (const r of rows.filter((x) => x.seq)) {
      const v = vis[r.seq]?.v;
      if (v === 'HIDDEN') problems.push(`message ${r.seq} entirely hidden`);
      if (v === 'CROPPED_TOP' && !(fx.cropFirst && r.seq === fx.fromSeq)) problems.push(`message ${r.seq} unexpectedly cut`);
    }
    if (fx.cropFirst && vis[fx.fromSeq]?.v !== 'CROPPED_TOP') problems.push('first message is not cut off at the top');
    if (fx.cropFirst && !(vis[fx.fromSeq]?.visibleText ?? '').split(' ').filter(Boolean).length) problems.push('cut-off message shows no readable words');
    if (fx.cropFirst) {
      const straddle = await p.evaluate(() => { const top = document.getElementById('chat').getBoundingClientRect().top; const rg = document.createRange(); rg.selectNodeContents(document.querySelector('.row[data-seq] .txt')); return [...rg.getClientRects()].some((r) => r.top < top - 2 && r.bottom > top + 2); });
      if (straddle) problems.push('a text line is sliced at the top edge');
    }
    await ctx.close();
    if (problems.length) throw new Error(`${fx.file}: ${problems.join('; ')}`);
    manifest.fixtures.push({ file: `images/${fx.file}`, scenario: fx.scenario, sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length,
      width: w, height: h, screenshot_owner_role: fx.owner, chat_type: 'ONE_TO_ONE', theme: fx.theme.toUpperCase(), contact_label: fx.contact,
      expected_visible_messages: exp });
    console.log(`${fx.file}: ${w}×${h}, ${exp.length} messages (${exp.filter((m) => !m.fully_visible).length} cut off)`);
  }
  await browser.close();
  writeFileSync(join(HERE, 'fixtures-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}
try { await main(); } catch (e) { console.error(String(e)); process.exit(1); }
