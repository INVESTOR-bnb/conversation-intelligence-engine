// Server-side image validation BEFORE any provider request (architect correction 3). Pure JavaScript, no
// dependencies, so it runs in the benchmark harness now and ports unchanged to the extraction Edge Function.
// It never trusts the file name, the declared MIME type or a client-reported hash.
import { createHash } from 'node:crypto';

export const LIMITS = Object.freeze({ maxBytes: 5 * 1024 * 1024, maxWidth: 4096, maxHeight: 16384, maxPixels: 40_000_000, minSide: 16 });
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function png(b) {
  if (b.length < 33 || !PNG_SIG.every((v, i) => b[i] === v)) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let off = 8; let width = 0; let height = 0; let first = true; let sawIdat = false;
  while (off + 12 <= b.length) {
    const len = dv.getUint32(off); const type = String.fromCharCode(b[off + 4], b[off + 5], b[off + 6], b[off + 7]);
    if (off + 12 + len > b.length) return { error: 'truncated PNG chunk' };
    if (first) { if (type !== 'IHDR' || len !== 13) return { error: 'PNG does not start with IHDR' }; width = dv.getUint32(off + 8); height = dv.getUint32(off + 12); first = false; }
    if (type === 'IDAT') sawIdat = true;
    off += 12 + len;
    if (type === 'IEND') {
      if (off !== b.length) return { error: 'data after the PNG end marker' };
      if (!sawIdat) return { error: 'PNG has no image data' };
      return { type: 'png', mime: 'image/png', width, height };
    }
  }
  return { error: 'PNG end marker missing' };
}

function jpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  if (b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return { error: 'JPEG end marker missing or data after it' };
  let off = 2;
  while (off + 4 <= b.length) {
    if (b[off] !== 0xff) return { error: 'malformed JPEG segment' };
    const marker = b[off + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { off += 2; continue; }
    const len = (b[off + 2] << 8) | b[off + 3];
    if (len < 2 || off + 2 + len > b.length) return { error: 'truncated JPEG segment' };
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      const height = (b[off + 5] << 8) | b[off + 6]; const width = (b[off + 7] << 8) | b[off + 8];
      return { type: 'jpeg', mime: 'image/jpeg', width, height };
    }
    if (marker === 0xda) return { error: 'JPEG has no frame header before image data' };
    off += 2 + len;
  }
  return { error: 'JPEG frame header not found' };
}

/**
 * Validates bytes as a PNG or baseline/progressive JPEG within the limits, and that their SHA-256 equals the
 * expected (database) hash. Returns { ok: true, type, mime, width, height, sha256 } or { ok: false, reason }.
 */
export function checkImage(bytes, expectedSha256) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length === 0) return { ok: false, reason: 'empty file' };
  if (b.length > LIMITS.maxBytes) return { ok: false, reason: 'file larger than 5 MB' };
  const sha256 = createHash('sha256').update(b).digest('hex');
  if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) return { ok: false, reason: 'no valid expected hash' };
  if (sha256 !== expectedSha256) return { ok: false, reason: 'hash does not match the recorded hash' };
  const r = png(b) ?? jpeg(b);
  if (!r) return { ok: false, reason: 'not a PNG or JPEG image' };
  if (r.error) return { ok: false, reason: r.error };
  const { width, height } = r;
  if (width < LIMITS.minSide || height < LIMITS.minSide) return { ok: false, reason: 'image too small' };
  if (width > LIMITS.maxWidth || height > LIMITS.maxHeight || width * height > LIMITS.maxPixels) return { ok: false, reason: 'image too large in pixels' };
  return { ok: true, type: r.type, mime: r.mime, width, height, sha256 };
}
