// WebP (RIFF) container: chunk walker and metadata-only rewriter.
import { u32, put32, asciiAt, concat, ascii } from './bytes.js';

const FLAG = { icc: 0x20, alpha: 0x10, exif: 0x08, xmp: 0x04, anim: 0x02 };
const TECH = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

const u24 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);

export function parseWebp(bytes) {
  const res = { format: 'webp', ok: false, chunks: [], special: [], warnings: [], trailing: null, tech: { icc: false, alpha: false, animated: false }, error: null, width: 0, height: 0, vp8x: null };
  const bad = (status, code, message) => { res.error = { status, code, message }; return res; };
  if (bytes.length < 20 || asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WEBP') return bad('unsupported', 'not-webp', 'WebP 파일이 아닙니다');
  const riffEnd = u32(bytes, 4, true) + 8;
  if (riffEnd > bytes.length || riffEnd < 20 || riffEnd % 2) return bad('corrupt', 'riff-size', 'WebP 크기 정보가 올바르지 않습니다');
  let o = 12, image = false;
  while (o + 8 <= riffEnd) {
    const type = asciiAt(bytes, o, 4);
    const size = u32(bytes, o + 4, true);
    const dataStart = o + 8, dataEnd = dataStart + size;
    const end = dataEnd + (size & 1);
    if (end > riffEnd) return bad('corrupt', 'chunk', 'WebP 청크가 손상되었거나 잘려 있습니다');
    const chunk = { type, start: o, end, dataStart, dataEnd, kind: 'tech' };
    if (type === 'VP8X') {
      if (size < 10 || res.chunks.length) return bad('corrupt', 'vp8x', 'WebP VP8X가 올바르지 않습니다');
      const f = bytes[dataStart];
      res.vp8x = { flags: f, width: u24(bytes, dataStart + 4) + 1, height: u24(bytes, dataStart + 7) + 1 };
      res.tech.icc = Boolean(f & FLAG.icc); res.tech.alpha = Boolean(f & FLAG.alpha); res.tech.animated = Boolean(f & FLAG.anim);
      res.width = res.vp8x.width; res.height = res.vp8x.height;
    } else if (type === 'VP8 ') {
      image = true;
      if (size < 10 || bytes[dataStart + 3] !== 0x9d || bytes[dataStart + 4] !== 0x01 || bytes[dataStart + 5] !== 0x2a) return bad('corrupt', 'vp8', 'WebP VP8 헤더가 올바르지 않습니다');
      if (size >= 10 && bytes[dataStart + 3] === 0x9d && bytes[dataStart + 4] === 0x01 && bytes[dataStart + 5] === 0x2a && !res.width) {
        res.width = (bytes[dataStart + 6] | (bytes[dataStart + 7] << 8)) & 0x3fff; res.height = (bytes[dataStart + 8] | (bytes[dataStart + 9] << 8)) & 0x3fff;
      }
    } else if (type === 'VP8L') {
      image = true;
      if (size < 5 || bytes[dataStart] !== 0x2f) return bad('corrupt', 'vp8l', 'WebP VP8L 헤더가 올바르지 않습니다');
      if (size >= 5 && bytes[dataStart] === 0x2f) {
        const v = u32(bytes, dataStart + 1, true);
        if (!res.width) { res.width = (v & 0x3fff) + 1; res.height = ((v >>> 14) & 0x3fff) + 1; }
        if ((v >>> 28) & 1) res.tech.alpha = true;
      }
    } else if (type === 'ANIM' && size !== 6) return bad('corrupt', 'anim', 'WebP ANIM 청크가 올바르지 않습니다');
    else if (type === 'ALPH') res.tech.alpha = true;
    else if (type === 'ANMF') { if (size < 16) return bad('corrupt', 'anmf', 'WebP ANMF 청크가 올바르지 않습니다'); image = true; res.tech.animated = true; }
    else if (type === 'ICCP') res.tech.icc = true;
    else if (type === 'EXIF') chunk.kind = 'exif';
    else if (type === 'XMP ') chunk.kind = 'xmp';
    else if (type === 'C2PA') { chunk.kind = 'c2pa'; chunk.category = 'editHistory'; res.special.push({ kind: 'c2pa', bytes: size, strippable: true, warnOnly: true }); }
    else if (!TECH.has(type)) { chunk.kind = 'other-chunk'; chunk.category = 'other'; }
    res.chunks.push(chunk);
    o = end;
  }
  if (!image) return bad('corrupt', 'no-image', 'WebP 이미지 데이터가 없습니다');
  if (o !== riffEnd) return bad('corrupt', 'chunk', 'WebP 청크가 손상되었습니다');
  if (riffEnd < bytes.length) {
    const tail = bytes.subarray(riffEnd);
    res.trailing = { start: riffEnd, bytes: tail.length, kind: tail.length <= 4096 && tail.every((b) => b === 0) ? 'zero-padding' : 'unknown-trailer' };
    if (res.trailing.kind === 'unknown-trailer') res.special.push({ kind: 'unknown-trailer', bytes: tail.length, strippable: true });
    else res.warnings.push({ code: 'zero-padding-removed', message: 'RIFF 뒤의 0 패딩을 제거했습니다' });
  }
  res.ok = true;
  return res;
}

export function exifPayloadOf(bytes, chunk) {
  const p = bytes.subarray(chunk.dataStart, chunk.dataEnd);
  return p.length > 6 && asciiAt(p, 0, 6) === 'Exif\0\0' ? p.subarray(6) : p;
}

function makeChunk(type, data) {
  const out = new Uint8Array(8 + data.length + (data.length & 1));
  out.set(ascii(type), 0); put32(out, 4, data.length, true); out.set(data, 8);
  return out;
}

// plan: { exif:{mode,bytes,ref}, xmp:{mode,bytes,ref}, keepRefs:Set<chunk>, extra:[Uint8Array] }
export function rewriteWebp(bytes, parsed, plan) {
  const body = [];
  const tail = [];
  let vp8x = null, hasExif = false, hasXmp = false;
  for (const c of parsed.chunks) {
    if (c.type === 'VP8X') { vp8x = bytes.slice(c.dataStart, c.dataEnd); continue; }
    let keep = true;
    if (c.kind === 'exif') { keep = plan.exif?.mode === 'verbatim' && plan.exif.ref === c; if (keep) hasExif = true; }
    else if (c.kind === 'xmp') { keep = plan.xmp?.mode === 'verbatim' && plan.xmp.ref === c; if (keep) hasXmp = true; }
    else if (c.kind === 'c2pa' || c.kind === 'other-chunk') keep = plan.keepRefs?.has(c) === true;
    if (!keep) continue;
    (c.kind === 'exif' || c.kind === 'xmp' || c.kind === 'other-chunk' || c.kind === 'c2pa' ? tail : body).push(bytes.subarray(c.start, c.end));
  }
  for (const extra of plan.extra || []) tail.push(extra);
  if (plan.exif?.mode === 'replace' && plan.exif.bytes) { tail.unshift(makeChunk('EXIF', plan.exif.bytes)); hasExif = true; }
  if (plan.xmp?.mode === 'replace' && plan.xmp.bytes) { tail.push(makeChunk('XMP ', plan.xmp.bytes)); hasXmp = true; }
  let head = [];
  if (vp8x || hasExif || hasXmp) {
    const data = vp8x ? vp8x : new Uint8Array(10);
    if (!vp8x) {
      let flags = 0;
      if (parsed.tech.alpha) flags |= FLAG.alpha;
      if (parsed.tech.icc) flags |= FLAG.icc;
      data[0] = flags;
      const w = parsed.width - 1, h = parsed.height - 1;
      data[4] = w & 255; data[5] = (w >> 8) & 255; data[6] = (w >> 16) & 255;
      data[7] = h & 255; data[8] = (h >> 8) & 255; data[9] = (h >> 16) & 255;
    }
    data[0] = (data[0] & ~(FLAG.exif | FLAG.xmp)) | (hasExif ? FLAG.exif : 0) | (hasXmp ? FLAG.xmp : 0);
    head = [makeChunk('VP8X', data)];
  }
  const parts = [...head, ...body, ...tail];
  const size = parts.reduce((n, p) => n + p.length, 4);
  const riff = new Uint8Array(12);
  riff.set(ascii('RIFF'), 0); put32(riff, 4, size, true); riff.set(ascii('WEBP'), 8);
  return concat([riff, ...parts]);
}

export function webpImageData(bytes, parsed) {
  return concat(parsed.chunks.filter((c) => c.kind === 'tech' && c.type !== 'VP8X').map((c) => bytes.subarray(c.start, c.end)));
}
