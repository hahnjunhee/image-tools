// PNG container: chunk walker, allowlist-style classification and metadata-only rewriter.
import { u32, put32, asciiAt, concat, crc32, ascii } from './bytes.js';

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const TECH = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'tRNS', 'pHYs', 'hIST', 'sPLT', 'oFFs', 'pCAL', 'sCAL', 'sTER', 'acTL', 'fcTL', 'fdAT', 'cICP', 'mDCv', 'mDCV', 'cLLi', 'cLLI', 'gIFg', 'gIFx', 'gIFt']);
const TEXT_CATEGORY = { author: 'author', copyright: 'copyright', 'creation time': 'datetime', description: 'descriptionTags', title: 'descriptionTags', comment: 'descriptionTags', software: 'editHistory', source: 'device' };
const MAX_CHUNKS = 100000;
const FIXED = { gAMA: 4, cHRM: 32, sRGB: 1, pHYs: 9, oFFs: 9, acTL: 8, fcTL: 26, cICP: 4, mDCV: 24, mDCv: 24, cLLI: 8, cLLi: 8, sTER: 1, tIME: 7 };
const VARIABLE_OK = { PLTE: (n) => n > 0 && n % 3 === 0 && n <= 768, sBIT: (n) => n >= 1 && n <= 4, bKGD: (n) => n >= 1 && n <= 6, iCCP: (n) => n >= 4 };

export function classifyTextKeyword(keyword) {
  const k = keyword.toLowerCase();
  if (/^raw profile type /.test(k)) return { category: 'other', opaque: true };
  if (k === 'xml:com.adobe.xmp') return { category: 'other', xmp: true };
  return { category: TEXT_CATEGORY[k] || 'other' };
}

export function parsePng(bytes) {
  const res = { format: 'png', ok: false, chunks: [], special: [], warnings: [], trailing: null, tech: { icc: false, alpha: false, animated: false }, error: null };
  const bad = (status, code, message) => { res.error = { status, code, message }; return res; };
  if (bytes.length < 33 || !SIG.every((b, i) => bytes[i] === b)) return bad('unsupported', 'not-png', 'PNG 파일이 아닙니다');
  let o = 8, sawIdat = false, sawIend = false;
  while (o + 12 <= bytes.length) {
    const len = u32(bytes, o);
    const type = asciiAt(bytes, o + 4, 4);
    const end = o + 12 + len;
    if (!/^[A-Za-z]{4}$/.test(type) || len > 0x7fffffff || end > bytes.length) return bad('corrupt', 'chunk', 'PNG 청크가 손상되었거나 잘려 있습니다');
    if (u32(bytes, end - 4) !== crc32(bytes.subarray(o + 4, end - 4))) return bad('corrupt', 'crc', 'PNG 청크 CRC가 일치하지 않습니다');
    const chunk = { type, start: o, end, dataStart: o + 8, dataEnd: end - 4, kind: 'tech' };
    if (res.chunks.length === 0 && type !== 'IHDR') return bad('corrupt', 'ihdr', 'PNG IHDR이 첫 청크가 아닙니다');
    if (type === 'IHDR') {
      if (len !== 13) return bad('corrupt', 'ihdr', 'PNG IHDR이 올바르지 않습니다');
      res.width = u32(bytes, chunk.dataStart);
      res.height = u32(bytes, chunk.dataStart + 4);
      res.tech.bitDepth = bytes[o + 16]; res.tech.colorType = bytes[o + 17];
      if (res.tech.colorType === 4 || res.tech.colorType === 6) res.tech.alpha = true;
    } else if (type === 'IDAT') sawIdat = true;
    else if (type === 'tRNS') res.tech.alpha = true;
    else if (type === 'acTL') res.tech.animated = true;
    else if (type === 'iCCP' || type === 'sRGB') res.tech.icc = true;
    if ((FIXED[type] !== undefined && len !== FIXED[type]) || (VARIABLE_OK[type] && !VARIABLE_OK[type](len))) return bad('corrupt', 'chunk-shape', `PNG ${type} 청크 크기가 올바르지 않습니다`);
    if (type === 'iCCP' && !(bytes.indexOf(0, chunk.dataStart) > chunk.dataStart && bytes.indexOf(0, chunk.dataStart) < chunk.dataStart + 80 && bytes[bytes.indexOf(0, chunk.dataStart) + 1] === 0)) return bad('corrupt', 'chunk-shape', 'PNG iCCP 청크가 올바르지 않습니다');
    if (type === 'eXIf') chunk.kind = 'exif';
    else if (type === 'tIME') { chunk.kind = 'time'; chunk.category = 'editHistory'; }
    else if (type === 'caBX') { chunk.kind = 'c2pa'; chunk.category = 'editHistory'; res.special.push({ kind: 'c2pa', bytes: len, strippable: true, warnOnly: true }); }
    else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const nul = bytes.indexOf(0, chunk.dataStart);
      if (nul < 0 || nul >= chunk.dataEnd || nul === chunk.dataStart) return bad('corrupt', 'text', 'PNG 텍스트 청크가 올바르지 않습니다');
      const keyword = asciiAt(bytes, chunk.dataStart, nul - chunk.dataStart);
      Object.assign(chunk, { kind: 'text', keyword, ...classifyTextKeyword(keyword) });
      chunk.compressed = type === 'zTXt' || (type === 'iTXt' && bytes[nul + 1] === 1);
      if (chunk.compressed && chunk.xmp) chunk.opaque = true;
      if (chunk.xmp && !chunk.opaque && type === 'iTXt') {
        // iTXt: keyword\0 flag method lang\0 translated\0 text
        let p = nul + 3;
        const n1 = bytes.indexOf(0, p); const n2 = n1 < 0 ? -1 : bytes.indexOf(0, n1 + 1);
        if (n1 < 0 || n2 < 0 || n2 >= chunk.dataEnd) return bad('corrupt', 'text', 'PNG 텍스트 청크가 올바르지 않습니다');
        chunk.xmpPayload = bytes.subarray(n2 + 1, chunk.dataEnd);
      } else if (chunk.xmp) chunk.opaque = true;
    } else if (!TECH.has(type)) {
      if (type[0] >= 'A' && type[0] <= 'Z') return bad('unsupported', 'critical-chunk', `지원하지 않는 필수 PNG 청크: ${type}`);
      chunk.kind = 'other-chunk'; chunk.category = type === 'prVW' ? 'thumbnail' : 'other';
    }
    res.chunks.push(chunk);
    if (res.chunks.length > MAX_CHUNKS) return bad('corrupt', 'too-many-chunks', 'PNG 청크가 너무 많습니다');
    o = end;
    if (type === 'IEND') { sawIend = true; break; }
  }
  if (!sawIdat || !sawIend) return bad('corrupt', 'truncated', 'PNG가 잘려 있습니다');
  if (o < bytes.length) {
    const tail = bytes.subarray(o);
    res.trailing = { start: o, bytes: tail.length, kind: tail.length <= 4096 && tail.every((b) => b === 0) ? 'zero-padding' : 'unknown-trailer' };
    if (res.trailing.kind === 'unknown-trailer') res.special.push({ kind: 'unknown-trailer', bytes: tail.length, strippable: true });
    else res.warnings.push({ code: 'zero-padding-removed', message: 'IEND 뒤의 0 패딩을 제거했습니다' });
  }
  res.ok = true;
  return res;
}

export function makeChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  put32(out, 0, data.length); out.set(ascii(type), 4); out.set(data, 8);
  put32(out, 8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

export function makeTextChunk(keyword, value) {
  return makeChunk('tEXt', concat([ascii(keyword), Uint8Array.of(0), ascii(value)]));
}

// plan: { exif:{mode,bytes,ref}, xmp:{mode,bytes,ref}, keepRefs:Set<chunk>, replace:Map<chunk,Uint8Array>, extra:[Uint8Array] }
export function rewritePng(bytes, parsed, plan) {
  const out = [bytes.subarray(0, 8)];
  let placed = false;
  const place = () => {
    if (placed) return; placed = true;
    if (plan.exif?.mode === 'replace' && plan.exif.bytes) out.push(makeChunk('eXIf', plan.exif.bytes));
    if (plan.xmp?.mode === 'replace' && plan.xmp.bytes) out.push(makeChunk('iTXt', concat([ascii('XML:com.adobe.xmp'), Uint8Array.of(0, 0, 0, 0, 0), plan.xmp.bytes])));
    for (const c of plan.extra || []) out.push(c);
  };
  for (const c of parsed.chunks) {
    if (c.type === 'IDAT' || c.type === 'fdAT' || c.type === 'IEND') place();
    let keep;
    switch (c.kind) {
      case 'exif': keep = plan.exif?.mode === 'verbatim' && plan.exif.ref === c; break;
      case 'c2pa': keep = plan.keepRefs?.has(c) === true; break;
      case 'text': keep = !c.opaque && (c.xmp ? plan.xmp?.mode === 'verbatim' && plan.xmp.ref === c : plan.keepRefs?.has(c) === true); break;
      case 'time': case 'other-chunk': keep = plan.keepRefs?.has(c) === true; break;
      default: keep = true;
    }
    if (keep) out.push(plan.replace?.get(c) || bytes.subarray(c.start, c.end));
  }
  return concat(out);
}

export function pngImageData(bytes, parsed) {
  return concat(parsed.chunks.filter((c) => c.kind === 'tech').map((c) => bytes.subarray(c.start, c.end)));
}
