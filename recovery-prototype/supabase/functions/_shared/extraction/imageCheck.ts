// Server-side image validation BEFORE any provider request — TypeScript port of the frozen
// benchmarks/screenshot-extraction/imageCheck.mjs (same rules), using Web Crypto so it runs in Deno and Node.
// Never trusts the file name, the declared MIME type or the client-reported hash.

export const LIMITS = Object.freeze({ maxBytes: 5 * 1024 * 1024, maxWidth: 4096, maxHeight: 16384, maxPixels: 40_000_000, minSide: 16 });
/**
 * Extraction envelope (Revision 2 §17): only phone-size screenshots are sent for extraction until real-device
 * evidence widens it. Outside it, the image is refused for extraction (it can still be viewed; text can be pasted).
 */
export const EXTRACTION_ENVELOPE = Object.freeze({ minWidth: 600, maxWidth: 1600, minHeight: 400, maxHeight: 3600, maxAspect: 3.4 });
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

type Parsed = { type: 'png' | 'jpeg'; mime: 'image/png' | 'image/jpeg'; width: number; height: number } | { error: string } | null;

function png(b: Uint8Array): Parsed {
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

function jpeg(b: Uint8Array): Parsed {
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

export async function sha256HexBytes(b: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', b as unknown as ArrayBuffer));
  return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export type ImageCheck = { ok: true; type: 'png' | 'jpeg'; mime: 'image/png' | 'image/jpeg'; width: number; height: number; sha256: string } | { ok: false; reason: string; code: string };

/** Same rules as the frozen checkImage: PNG/JPEG structure, limits, and SHA-256 equal to the recorded hash. */
export async function checkImage(bytes: Uint8Array, expectedSha256: string): Promise<ImageCheck> {
  const b = bytes;
  if (b.length === 0) return { ok: false, reason: 'empty file', code: 'IMAGE_EMPTY' };
  if (b.length > LIMITS.maxBytes) return { ok: false, reason: 'file larger than 5 MB', code: 'IMAGE_TOO_LARGE' };
  if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expectedSha256)) return { ok: false, reason: 'no valid expected hash', code: 'IMAGE_HASH_MISSING' };
  const sha256 = await sha256HexBytes(b);
  if (sha256 !== expectedSha256) return { ok: false, reason: 'hash does not match the recorded hash', code: 'IMAGE_HASH_MISMATCH' };
  const r = png(b) ?? jpeg(b);
  if (!r) return { ok: false, reason: 'not a PNG or JPEG image', code: 'IMAGE_TYPE' };
  if ('error' in r) return { ok: false, reason: r.error, code: 'IMAGE_MALFORMED' };
  const { width, height } = r;
  if (width < LIMITS.minSide || height < LIMITS.minSide) return { ok: false, reason: 'image too small', code: 'IMAGE_TOO_SMALL' };
  if (width > LIMITS.maxWidth || height > LIMITS.maxHeight || width * height > LIMITS.maxPixels) return { ok: false, reason: 'image too large in pixels', code: 'IMAGE_TOO_LARGE' };
  return { ok: true, type: r.type, mime: r.mime, width, height, sha256 };
}

/** The extraction envelope check (after checkImage). */
export function envelopeProblem(width: number, height: number): string | null {
  const e = EXTRACTION_ENVELOPE;
  if (width < e.minWidth || width > e.maxWidth || height < e.minHeight || height > e.maxHeight) return 'SCREENSHOT_OUTSIDE_ENVELOPE';
  if (height / width > e.maxAspect) return 'SCREENSHOT_TOO_TALL';
  return null;
}
