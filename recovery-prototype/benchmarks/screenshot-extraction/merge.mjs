// Deterministic assembly of per-image extractions into one rre-transcript/1 (architect corrections 1 and 2).
//
// Overlap rule (correction 1): two consecutive screenshots overlap only when the LAST k ≥ 2 messages of image n
// equal the FIRST k messages of image n+1 exactly (same side, same text, same time, same kind), as one contiguous
// block at the image boundary. Identical messages are NEVER removed just because text and time match: a single
// matching message at a boundary, or any repeat elsewhere, is kept and flagged POSSIBLE_DUPLICATE for the
// business to decide during review.
//
// Ownership (correction 2): each image carries the declared owner role. Version 1 prohibits mixed ownership:
// if the images of one case disagree, or any is UNKNOWN, every speaker is UNCLEAR and the transcript records
// why. Speaker = side + owner role, computed here, never by the model.

const same = (a, b) => a.side === b.side && a.text === b.text && (a.time_raw ?? null) === (b.time_raw ?? null) && a.kind === b.kind;

export function speakerFor(side, ownerRole, chatType, senderLabel) {
  if (side === 'CENTER') return 'SYSTEM';
  if (side === 'UNCLEAR' || !['SELLER', 'PROSPECT'].includes(ownerRole)) return 'UNCLEAR';
  if (side === 'RIGHT') return ownerRole;
  if (chatType === 'GROUP') return senderLabel ? 'OTHER' : 'UNCLEAR';
  if (chatType !== 'ONE_TO_ONE') return 'UNCLEAR';
  return ownerRole === 'SELLER' ? 'PROSPECT' : 'SELLER';
}

/** Largest k ≥ 2 such that the last k of a equal the first k of b; 0 if none. */
export function boundaryOverlap(a, b) {
  for (let k = Math.min(a.length, b.length); k >= 2; k--) {
    let ok = true;
    for (let i = 0; i < k; i++) if (!same(a[a.length - k + i], b[i])) { ok = false; break; }
    if (ok) return k;
  }
  return 0;
}

/**
 * images: [{ position, sha256, owner_role, extraction: { chat_type, theme, readable, messages: [...] } }] in upload order.
 */
export function assemble(images) {
  const owners = [...new Set(images.map((i) => i.owner_role))];
  const mixed = owners.length !== 1;
  const owner = mixed ? 'UNKNOWN' : owners[0];
  const chatTypes = [...new Set(images.map((i) => i.extraction?.chat_type ?? 'UNCLEAR'))];
  const chatType = chatTypes.length === 1 ? chatTypes[0] : 'UNCLEAR';
  const notes = [];
  if (mixed) notes.push('Screenshots declare different owners; mixed ownership is not supported, so every speaker is UNCLEAR.');
  if (owner === 'UNKNOWN' && !mixed) notes.push('Screenshot owner not declared: every speaker is UNCLEAR.');
  const out = [];
  let prev = null;
  for (const img of images) {
    const msgs = (img.extraction?.messages ?? []).map((m) => ({ ...m, sources: [{ position: img.position, box: m.box ?? null }] }));
    let start = 0;
    if (prev) {
      const k = boundaryOverlap(prev, msgs);
      if (k) {
        for (let i = 0; i < k; i++) {
          const target = out[out.length - k + i];
          target.sources.push(msgs[i].sources[0]);
          if (!target.flags.includes('DUPLICATE_OVERLAP')) target.flags.push('DUPLICATE_OVERLAP');
        }
        start = k;
      }
    }
    for (const m of msgs.slice(start)) out.push({ ...m, flags: [...(m.flags ?? [])] });
    prev = msgs;
  }
  // identical messages that were not part of a proven overlap: kept and flagged, never removed
  for (let i = 0; i < out.length; i++) for (let j = 0; j < i; j++) {
    if (same(out[i], out[j])) for (const x of [out[i], out[j]]) if (!x.flags.includes('POSSIBLE_DUPLICATE')) x.flags.push('POSSIBLE_DUPLICATE');
  }
  let date = null;
  const messages = out.map((m, i) => {
    if (m.date_label) date = m.date_label;
    const { box, ...rest } = m;
    return { ...rest, seq: i + 1, date_label: m.date_label ?? date, speaker: mixed ? 'UNCLEAR' : speakerFor(m.side, owner, chatType, m.sender_label ?? null) };
  });
  return {
    schema: 'rre-transcript/1', screenshot_owner_role: owner, chat_type: chatType,
    // Architect decision 6: model confidence never bypasses human verification; every extracted transcript is
    // confirmed by the business before analysis, whatever confidence the model reported.
    verification_required: true,
    images: images.map((i) => ({ position: i.position, sha256: i.sha256, owner_role: i.owner_role, theme: i.extraction?.theme ?? 'UNCLEAR', readable: i.extraction?.readable ?? 'NO' })),
    messages, notes,
  };
}
