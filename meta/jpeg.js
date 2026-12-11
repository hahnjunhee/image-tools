// JPEG container: segment walker and metadata-only rewriter. Entropy-coded data is never decoded or modified.
import { u16, asciiAt, startsWithAt, concat, indexOfBytes, ascii, put16 } from './bytes.js';

const MAX_SEGMENTS = 20000;
// Only Huffman baseline/extended/progressive frames are supported (what browsers decode); everything else is refused.
const isSof = (m) => m === 0xc0 || m === 0xc1 || m === 0xc2;
const KNOWN_TECH = (m) => isSof(m) || m === 0xc4 || m === 0xdb || m === 0xdd || m === 0xda;

// Returns true when a technical segment has the exact shape its marker promises. Anything else could be disguised metadata.
function validTech(m, p) {
  const n = p.length;
  if (isSof(m)) return n >= 6 && (p[0] === 8 || p[0] === 12) && p[5] >= 1 && p[5] <= 4 && n === 6 + 3 * p[5] && (p[1] | p[2]) !== 0 && (p[3] | p[4]) !== 0;
  if (m === 0xdb) { let o = 0; while (o < n) { const size = (p[o] >> 4) === 0 ? 65 : (p[o] >> 4) === 1 ? 129 : 0; if (!size || (p[o] & 15) > 3) return false; o += size; } return o === n && n > 0; }
  if (m === 0xc4) { let o = 0; while (o < n) { if (o + 17 > n || (p[o] >> 4) > 1 || (p[o] & 15) > 3) return false; let total = 0; for (let i = 1; i <= 16; i++) total += p[o + i]; if (total > 256) return false; o += 17 + total; } return o === n && n > 0; }
  if (m === 0xda) return n >= 4 && p[0] >= 1 && p[0] <= 4 && n === 4 + 2 * p[0];
  if (m === 0xdd) return n === 2;
  return true;
}
const standalone = (m) => m === 0x01 || (m >= 0xd0 && m <= 0xd8);

function classifyApp(marker, p /* payload after length */) {
  if (marker === 0xfe) return { kind: 'com', category: 'other' };
  if (marker === 0xe0) {
    if (startsWithAt(p, 0, 'JFIF\0') && p.length >= 14 && p.length === 14 + 3 * p[12] * p[13]) return { kind: 'jfif' };
    if (startsWithAt(p, 0, 'JFXX\0')) return { kind: 'jfxx', category: 'thumbnail' };
  } else if (marker === 0xe1) {
    if (startsWithAt(p, 0, 'Exif\0\0')) return { kind: 'exif' };
    if (startsWithAt(p, 0, 'http://ns.adobe.com/xap/1.0/\0')) return { kind: 'xmp' };
    if (startsWithAt(p, 0, 'http://ns.adobe.com/xmp/extension/\0')) return { kind: 'xmp-ext', category: 'other' };
  } else if (marker === 0xe2) {
    if (startsWithAt(p, 0, 'ICC_PROFILE\0') && p.length >= 14 && p[12] >= 1 && p[13] >= p[12] && (p[12] !== 1 || p.length < 14 + 128 || asciiAt(p, 14 + 36, 4) === 'acsp')) return { kind: 'icc' };
    if (startsWithAt(p, 0, 'MPF\0')) return { kind: 'mpf', category: 'other' };
  } else if (marker === 0xeb) {
    if (p.length > 8 && (startsWithAt(p, 0, 'JP') || indexOfBytes(p.subarray(0, 40), ascii('jumb')) >= 0)) return { kind: 'jumbf', category: 'editHistory' };
  } else if (marker === 0xed) {
    if (startsWithAt(p, 0, 'Photoshop 3.0\0')) return { kind: 'photoshop' };
  } else if (marker === 0xee) {
    if (startsWithAt(p, 0, 'Adobe') && p.length === 12) return { kind: 'adobe' };
  }
  return { kind: 'other-app', category: 'other' };
}

export function parseJpeg(bytes) {
  const res = { format: 'jpeg', ok: false, segments: [], special: [], warnings: [], trailing: null, tech: { icc: false, alpha: false, animated: false }, error: null };
  const bad = (status, code, message) => { res.error = { status, code, message }; return res; };
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bad('unsupported', 'not-jpeg', 'JPEG 파일이 아닙니다');
  let o = 2, sawSos = false, sawSof = false, eoiEnd = -1;
  while (o < bytes.length) {
    if (bytes[o] !== 0xff) return bad('corrupt', 'marker', 'JPEG 구조가 손상되었습니다');
    while (o < bytes.length && bytes[o] === 0xff) o++;
    if (o >= bytes.length) break;
    const marker = bytes[o++];
    const start = o - 2;
    if (marker === 0xd9) { res.segments.push({ marker, start, end: o, kind: 'eoi' }); eoiEnd = o; break; }
    if (standalone(marker)) { res.segments.push({ marker, start, end: o, kind: 'tech' }); continue; }
    if (marker === 0x00 || marker === 0xd8) return bad('corrupt', 'marker', 'JPEG 구조가 손상되었습니다');
    if (o + 2 > bytes.length) return bad('corrupt', 'truncated', 'JPEG가 잘려 있습니다');
    const len = u16(bytes, o);
    if (len < 2 || o + len > bytes.length) return bad('corrupt', 'segment-length', 'JPEG 세그먼트 길이가 올바르지 않습니다');
    const segEnd = o + len;
    const seg = { marker, start, end: segEnd, payloadStart: o + 2, kind: 'tech' };
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      const info = classifyApp(marker, bytes.subarray(o + 2, segEnd));
      Object.assign(seg, info);
      if (info.kind === 'icc') res.tech.icc = true;
    } else if (!KNOWN_TECH(marker)) {
      return bad('unsupported', 'marker', `지원하지 않는 JPEG 마커(0x${marker.toString(16)})입니다`);
    } else if (!validTech(marker, bytes.subarray(o + 2, segEnd))) {
      return bad('corrupt', 'segment-shape', 'JPEG 구조 세그먼트가 올바르지 않습니다');
    } else if (isSof(marker)) {
      sawSof = true; seg.kind = 'sof';
      res.height = u16(bytes, seg.payloadStart + 1);
      res.width = u16(bytes, seg.payloadStart + 3);
    }
    else if (marker === 0xda) {
      if (!sawSof) return bad('corrupt', 'no-sof', 'JPEG 프레임 헤더가 없습니다');
      sawSos = true; seg.kind = 'sos';
      let p = segEnd;
      for (;;) {
        const f = bytes.indexOf(0xff, p);
        if (f < 0 || f + 1 >= bytes.length) return bad('corrupt', 'truncated', 'JPEG 이미지 데이터가 잘려 있습니다');
        const n = bytes[f + 1];
        if (n === 0x00 || (n >= 0xd0 && n <= 0xd7) || n === 0xff) { p = f + (n === 0xff ? 1 : 2); continue; }
        p = f; break;
      }
      seg.end = p; o = p;
      res.segments.push(seg);
      if (res.segments.length > MAX_SEGMENTS) return bad('corrupt', 'too-many-segments', 'JPEG 세그먼트가 너무 많습니다');
      continue;
    }
    res.segments.push(seg);
    o = segEnd;
    if (res.segments.length > MAX_SEGMENTS) return bad('corrupt', 'too-many-segments', 'JPEG 세그먼트가 너무 많습니다');
  }
  if (eoiEnd < 0 || !sawSos) return bad('corrupt', 'no-eoi', 'JPEG 끝 표식(EOI)이 없습니다');
  if (eoiEnd < bytes.length) {
    const tail = bytes.subarray(eoiEnd);
    res.trailing = { start: eoiEnd, bytes: tail.length };
    const zero = tail.length <= 4096 && tail.every((b) => b === 0);
    const hasMpf = res.segments.some((s) => s.kind === 'mpf');
    if (zero) { res.trailing.kind = 'zero-padding'; res.warnings.push({ code: 'zero-padding-removed', message: 'EOI 뒤의 0 패딩을 제거했습니다' }); }
    else if (asciiAt(tail, tail.length - 4, 4) === 'SEFT' && indexOfBytes(tail, ascii('SEFH')) >= 0) { res.trailing.kind = 'seft'; res.special.push({ kind: 'seft', bytes: tail.length, strippable: true }); }
    else if (indexOfBytes(tail, ascii('ftyp')) >= 0 && !hasMpf) { res.trailing.kind = 'motion-photo'; res.special.push({ kind: 'motion-photo', bytes: tail.length, strippable: true }); }
    else if (hasMpf) { res.trailing.kind = 'mpf-images'; }
    else { res.trailing.kind = 'unknown-trailer'; res.special.push({ kind: 'unknown-trailer', bytes: tail.length, strippable: true }); }
  }
  for (const s of res.segments) {
    if (s.kind === 'mpf') res.special.push({ kind: res.trailing && res.trailing.kind === 'mpf-images' ? 'ultra-hdr' : 'mpf', bytes: res.trailing ? res.trailing.bytes : 0, strippable: false });
    if (s.kind === 'jumbf') { res.special.push({ kind: 'c2pa', bytes: s.end - s.start, strippable: true, warnOnly: true }); }
  }
  res.ok = true;
  return res;
}

export const segmentPayload = (bytes, seg) => bytes.subarray(seg.payloadStart, seg.end);

export function makeSegment(marker, payload) {
  if (payload.length + 2 > 0xffff) throw new RangeError('segment-too-large');
  const out = new Uint8Array(payload.length + 4);
  out[0] = 0xff; out[1] = marker; put16(out, 2, payload.length + 2); out.set(payload, 4);
  return out;
}

// plan: { exif:{mode:'drop'|'verbatim'|'replace', bytes?, ref?}, xmp:{...}, iptc:{...}, jfifThumb:'keep'|'strip', keepRefs:Set<segment>, extra:[Uint8Array] }
export function rewriteJpeg(bytes, parsed, plan) {
  const out = [Uint8Array.of(0xff, 0xd8)];
  const inserted = [];
  for (const key of ['exif', 'xmp', 'iptc']) if (plan[key]?.mode === 'replace' && plan[key].bytes) inserted.push(plan[key].bytes);
  for (const extra of plan.extra || []) inserted.push(extra);
  const segs = parsed.segments;
  let i = 0, insertedYet = false;
  const flush = () => { if (!insertedYet) { for (const b of inserted) out.push(b); insertedYet = true; } };
  const first = segs[0];
  if (first && first.kind === 'jfif') {
    let seg = bytes.subarray(first.start, first.end);
    const p = seg.subarray(4);
    if (plan.jfifThumb === 'strip' && p.length > 14 && (p[12] || p[13])) seg = makeSegment(0xe0, p.slice(0, 14).map((v, k) => (k === 12 || k === 13 ? 0 : v)));
    out.push(seg); i = 1;
  }
  flush();
  const slot = { exif: 'exif', xmp: 'xmp', photoshop: 'iptc' };
  for (; i < segs.length; i++) {
    const s = segs[i];
    const keep = (() => {
      switch (s.kind) {
        case 'exif': case 'xmp': case 'photoshop': return plan[slot[s.kind]]?.mode === 'verbatim' && plan[slot[s.kind]].ref === s;
        case 'jfif': return true;
        case 'jfxx': case 'com': case 'other-app': case 'jumbf': return plan.keepRefs?.has(s) === true;
        case 'xmp-ext': case 'mpf': return false;
        default: return true; // sof, dht, dqt, sos, icc, adobe, tech, eoi
      }
    })();
    if (keep) out.push(bytes.subarray(s.start, s.end));
  }
  return concat(out);
}

// Bytes that define the compressed picture (no APPn/COM segments, no trailing data).
export function jpegImageData(bytes, parsed) {
  return concat(parsed.segments.filter((s) => s.kind === 'sof' || s.kind === 'sos' || s.kind === 'tech').map((s) => bytes.subarray(s.start, s.end)));
}
