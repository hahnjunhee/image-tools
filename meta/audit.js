// Independent audit of a finished file. It re-walks the container with its own minimal walker
// (it does not reuse the rewriters) and searches the raw bytes for values that were supposed to be removed.
import { toU8, asciiAt, startsWithAt, u16, u32, crc32, concat, indexOfBytes, sha256Parts } from './bytes.js';
import { assertPolicy, CATEGORIES } from './policy.js';
import { parseTiff, classifyEntry } from './exif.js';
import { parseXmp } from './xmp.js';
import { parsePhotoshop } from './iptc.js';
import { classifyTextKeyword } from './png.js';
import { detectFormat } from './model.js';

const IMAGE_CHUNKS_WEBP = new Set(['VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF']);
const PNG_TECH = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'tRNS', 'pHYs', 'hIST', 'sPLT', 'oFFs', 'pCAL', 'sCAL', 'sTER', 'acTL', 'fcTL', 'fdAT', 'cICP', 'mDCv', 'mDCV', 'cLLi', 'cLLI', 'gIFg', 'gIFx', 'gIFt']);

function walkJpeg(b) {
  const out = { ok: false, blocks: [], spans: [], icc: [], trailing: 0 };
  if (b[0] !== 0xff || b[1] !== 0xd8) return out;
  let o = 2;
  while (o < b.length) {
    if (b[o] !== 0xff) return out;
    while (b[o] === 0xff) o++;
    const m = b[o++];
    const start = o - 2;
    if (m === 0xd9) { out.trailing = b.length - o; out.ok = true; return out; }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { out.spans.push(b.subarray(start, o)); continue; }
    if (o + 2 > b.length) return out;
    const len = u16(b, o);
    if (len < 2 || o + len > b.length) return out;
    let end = o + len;
    const app = (m >= 0xe0 && m <= 0xef) || m === 0xfe;
    if (app) {
      const p = b.subarray(o + 2, end);
      if (startsWithAt(p, 0, 'ICC_PROFILE\0')) out.icc.push(b.subarray(start, end));
      else if (startsWithAt(p, 0, 'Adobe') && m === 0xee) out.spans.push(b.subarray(start, end));
      else out.blocks.push({ marker: m, payload: p, bytes: end - start });
    } else {
      if (m === 0xda) {
        let p = end;
        for (;;) {
          const f = b.indexOf(0xff, p);
          if (f < 0 || f + 1 >= b.length) return out;
          const n = b[f + 1];
          if (n === 0 || (n >= 0xd0 && n <= 0xd7) || n === 0xff) { p = f + (n === 0xff ? 1 : 2); continue; }
          p = f; break;
        }
        end = p;
      }
      out.spans.push(b.subarray(start, end));
    }
    o = end;
  }
  return out;
}

function walkPng(b) {
  const out = { ok: false, blocks: [], spans: [], icc: [], trailing: 0 };
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 20 || !sig.every((v, i) => b[i] === v)) return out;
  let o = 8;
  while (o + 12 <= b.length) {
    const len = u32(b, o), type = asciiAt(b, o + 4, 4), end = o + 12 + len;
    if (end > b.length || u32(b, end - 4) !== crc32(b.subarray(o + 4, end - 4))) return out;
    if (PNG_TECH.has(type)) out.spans.push(b.subarray(o, end));
    else out.blocks.push({ type, payload: b.subarray(o + 8, end - 4), bytes: end - o });
    if (type === 'iCCP') out.icc.push(b.subarray(o, end));
    o = end;
    if (type === 'IEND') { out.trailing = b.length - o; out.ok = true; return out; }
  }
  return out;
}

function walkWebp(b) {
  const out = { ok: false, blocks: [], spans: [], icc: [], trailing: 0 };
  if (b.length < 20 || asciiAt(b, 0, 4) !== 'RIFF' || asciiAt(b, 8, 4) !== 'WEBP') return out;
  const end = u32(b, 4, true) + 8;
  if (end > b.length || end % 2) return out;
  let o = 12;
  while (o + 8 <= end) {
    const type = asciiAt(b, o, 4), size = u32(b, o + 4, true), next = o + 8 + size + (size & 1);
    if (next > end) return out;
    if (IMAGE_CHUNKS_WEBP.has(type)) out.spans.push(b.subarray(o, next));
    else if (type === 'ICCP') out.icc.push(b.subarray(o, next));
    else if (type !== 'VP8X') out.blocks.push({ type, payload: b.subarray(o + 8, o + 8 + size), bytes: next - o });
    o = next;
  }
  if (o !== end) return out;
  out.trailing = b.length - end;
  out.ok = true;
  return out;
}

export function imageDataHashOf(bytes) {
  const walk = { jpeg: walkJpeg, png: walkPng, webp: walkWebp }[detectFormat(bytes)]?.(bytes);
  return walk?.ok ? sha256Parts(walk.spans) : null;
}

export function fingerprint(bytes) {
  const walk = { jpeg: walkJpeg, png: walkPng, webp: walkWebp }[detectFormat(bytes)]?.(bytes);
  if (!walk?.ok) return null;
  return { imageHash: sha256Parts(walk.spans), iccHash: sha256Parts(walk.icc) };
}

export function auditFile(input, policy, expect = {}) {
  assertPolicy(policy);
  const bytes = toU8(input);
  const findings = [];
  const keptMissing = [];
  let walk = null;
  let orientation = null;
  let imageHash = null;
  const present = Object.fromEntries(CATEGORIES.map((c) => [c, false]));
  const fail = (code, message, category) => findings.push({ severity: 'fail', code, message, ...(category ? { category } : {}) });
  const warn = (code, message, category) => findings.push({ severity: 'warn', code, message, ...(category ? { category } : {}) });
  const format = detectFormat(bytes);
  if (!format) { fail('unsupported-format', '지원하지 않는 형식입니다'); return finish(); }
  walk = { jpeg: walkJpeg, png: walkPng, webp: walkWebp }[format](bytes);
  if (!walk.ok) { fail('structure-invalid', '결과 파일 구조가 올바르지 않아 검증할 수 없습니다'); return finish(format, false); }
  if (walk.trailing) fail('trailing-data', `파일 끝 뒤에 ${walk.trailing}바이트가 남아 있습니다`);
  const mark = (category) => { present[category] = true; };
  const scanTiff = (tiffBytes) => {
    const t = parseTiff(tiffBytes);
    if (!t.ok) { fail('unverifiable-block', 'EXIF를 해석할 수 없어 검증할 수 없습니다'); return; }
    if (t.malformed) fail('unverifiable-block', 'EXIF 구조가 올바르지 않습니다');
    for (const e of t.entries) {
      if (e.pointer) continue;
      const cls = classifyEntry(e);
      if (cls.category) { mark(cls.category); if (cls.flags.includes('t')) fail('timezone-present', '시간대 정보가 남아 있습니다', 'datetime'); }
      if (e.ifd === 'ifd0' && e.tag === 0x0112 && e.data && e.data.length >= 2) orientation = t.le ? e.data[0] | (e.data[1] << 8) : (e.data[0] << 8) | e.data[1];
    }
    if (t.hasIfd1) mark('thumbnail');
  };
  const scanXmp = (xmpBytes) => {
    const x = parseXmp(xmpBytes);
    if (!x.ok) { fail('unverifiable-block', 'XMP를 해석할 수 없어 검증할 수 없습니다'); return; }
    for (const p of x.props) {
      if (p.category) mark(p.category);
      if (p.date && /(Z|[+-]\d{2}:?\d{2})$/.test(p.value || '')) fail('timezone-present', 'XMP 시간대 정보가 남아 있습니다', 'datetime');
      if (p.special) warn('special-property', `특수 XMP 속성(${p.special})이 남아 있습니다`);
    }
  };
  const scanPhotoshop = (payload) => {
    const ps = parsePhotoshop(payload);
    if (ps.malformed) fail('unverifiable-block', 'IPTC를 해석할 수 없어 검증할 수 없습니다');
    for (const d of ps.datasets) {
      if (d.category) mark(d.category);
      if (d.time && /[+-]\d{4}$/.test(String.fromCharCode(...d.value))) fail('timezone-present', 'IPTC 시간대 정보가 남아 있습니다', 'datetime');
    }
    for (const r of ps.resources) {
      if (r.id === 0x0409 || r.id === 0x040c) mark('thumbnail');
      else if (![0x0404, 0x03ed, 0x040f, 0x0421].includes(r.id)) mark('other');
    }
  };
  for (const blk of walk.blocks) {
    if (format === 'jpeg') {
      const p = blk.payload;
      if (blk.marker === 0xe1 && startsWithAt(p, 0, 'Exif\0\0')) scanTiff(p.subarray(6));
      else if (blk.marker === 0xe1 && startsWithAt(p, 0, 'http://ns.adobe.com/xap/1.0/\0')) scanXmp(p.subarray(29));
      else if (blk.marker === 0xed && startsWithAt(p, 0, 'Photoshop 3.0\0')) scanPhotoshop(p.subarray(14));
      else if (blk.marker === 0xe0 && startsWithAt(p, 0, 'JFIF\0')) { if (p[12] || p[13]) mark('thumbnail'); }
      else if (blk.marker === 0xe0 && startsWithAt(p, 0, 'JFXX\0')) mark('thumbnail');
      else if (blk.marker === 0xe2 && startsWithAt(p, 0, 'MPF\0')) { warn('special-block', 'MPF(다중 사진) 블록이 남아 있습니다'); mark('other'); }
      else if (blk.marker === 0xeb) mark('editHistory');
      else mark('other');
    } else if (format === 'png') {
      if (blk.type === 'eXIf') scanTiff(blk.payload);
      else if (blk.type === 'tIME') mark('editHistory');
      else if (blk.type === 'caBX') mark('editHistory');
      else if (blk.type === 'tEXt' || blk.type === 'zTXt' || blk.type === 'iTXt') {
        const nul = blk.payload.indexOf(0);
        const kw = asciiAt(blk.payload, 0, nul < 0 ? 0 : nul);
        const cls = classifyTextKeyword(kw);
        if (cls.xmp) {
          if (blk.type === 'iTXt' && blk.payload[nul + 1] === 0) {
            const n1 = blk.payload.indexOf(0, nul + 3), n2 = n1 < 0 ? -1 : blk.payload.indexOf(0, n1 + 1);
            if (n2 > 0) scanXmp(blk.payload.subarray(n2 + 1)); else fail('unverifiable-block', 'XMP를 해석할 수 없습니다');
          } else fail('unverifiable-block', '압축된 XMP는 검증할 수 없습니다');
        } else if (cls.opaque) { mark('other'); fail('unverifiable-block', '해석할 수 없는 프로필 텍스트가 남아 있습니다'); }
        else mark(cls.category);
      } else mark(blk.type === 'prVW' ? 'thumbnail' : 'other');
    } else {
      if (blk.type === 'EXIF') scanTiff(startsWithAt(blk.payload, 0, 'Exif\0\0') ? blk.payload.subarray(6) : blk.payload);
      else if (blk.type === 'XMP ') scanXmp(blk.payload);
      else if (blk.type === 'C2PA') mark('editHistory');
      else mark('other');
    }
  }
  for (const c of CATEGORIES) if (policy.remove[c] && present[c]) fail('removed-category-present', '제거해야 하는 항목이 결과 파일에 남아 있습니다', c);
  // Raw byte search for values that must be gone.
  // Image data (validated structurally and hashed) is excluded so the search stays fast on multi-megabyte photos.
  let probesChecked = 0;
  const spanRanges = walk.spans.map((x) => [x.byteOffset - bytes.byteOffset, x.byteOffset - bytes.byteOffset + x.length]).sort((a, b) => a[0] - b[0]);
  const rest = [];
  let cursor = 0;
  for (const [a, b] of spanRanges) { if (a > cursor) rest.push(bytes.subarray(cursor, a)); cursor = Math.max(cursor, b); }
  if (cursor < bytes.length) rest.push(bytes.subarray(cursor));
  const searchable = concat(rest);
  for (const probe of expect.probes || []) {
    if (!policy.remove[probe.category]) continue;
    probesChecked++;
    if (indexOfBytes(searchable, probe.bytes) >= 0) fail('probe-leak', '제거된 값이 결과 파일 바이트에서 발견되었습니다', probe.category);
  }
  // Technical integrity
  if (expect.lossless || expect.wantHash) imageHash = sha256Parts(walk.spans);
  if (expect.lossless) {
    if (expect.imageHash && imageHash !== expect.imageHash) fail('image-data-changed', '압축 이미지 데이터가 원본과 다릅니다');
    if (expect.iccHash && sha256Parts(walk.icc) !== expect.iccHash) fail('icc-changed', 'ICC 색상 프로파일이 원본과 다릅니다');
    if ((expect.orientation ?? null) !== orientation && !(expect.orientation == null && orientation == null)) fail('orientation-changed', '방향 정보가 원본과 다릅니다');
  } else if (orientation !== null && orientation !== 1) fail('orientation-not-normalized', '재인코딩된 이미지에 방향 값이 남아 있어 이중 회전될 수 있습니다');
  for (const c of CATEGORIES) if (!policy.remove[c] && expect.found?.[c] && !present[c]) keptMissing.push(c);
  return finish(format, true);

  function finish(fmt = null, valid = false) {
    return {
      ok: true, pass: !findings.some((f) => f.severity === 'fail'), findings, present, probesChecked: expect.probes ? (expect.probes || []).filter((p) => policy.remove[p.category]).length : 0,
      structure: { valid, format: fmt }, keptMissing, orientation,
      imageHash,
    };
  }
}
