// Reads a file into a neutral metadata model: container blocks plus classified items.
import { toU8, ascii, asciiAt, startsWithAt } from './bytes.js';
import { parseJpeg } from './jpeg.js';
import { parsePng } from './png.js';
import { parseWebp, exifPayloadOf } from './webp.js';
import { parseTiff, classifyEntry, asciiValue } from './exif.js';
import { parseXmp } from './xmp.js';
import { parsePhotoshop } from './iptc.js';
import { CATEGORIES } from './policy.js';

export const MAX_INPUT = 300 * 1024 * 1024;

export function detectFormat(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (b.length >= 8 && b[0] === 0x89 && asciiAt(b, 1, 3) === 'PNG') return 'png';
  if (b.length >= 12 && asciiAt(b, 0, 4) === 'RIFF' && asciiAt(b, 8, 4) === 'WEBP') return 'webp';
  return null;
}

const PARSERS = { jpeg: parseJpeg, png: parsePng, webp: parseWebp };

// A probe is a byte string taken from data that is about to be removed; the audit searches the output for it.
function textProbe(str) {
  const s = str.trim();
  return s.length >= 5 ? ascii(s.slice(0, 64)) : null;
}
function entryProbe(e) {
  if (!e.data) return null;
  if (e.type === 2) return textProbe(asciiValue(e) || '');
  if (e.data.length >= 8 && e.tag !== 0x0201) return e.data.slice(0, 48);
  return null;
}

// Returns { ok:false, error } or a model.
export function buildModel(input) {
  const bytes = toU8(input);
  const format = detectFormat(bytes);
  if (!format) return { ok: false, error: { status: 'unsupported', code: 'format', message: 'JPEG·PNG·WebP만 지원합니다' } };
  if (bytes.length > MAX_INPUT) return { ok: false, error: { status: 'too-large', code: 'too-large', message: '파일이 너무 큽니다' } };
  const parsed = PARSERS[format](bytes);
  if (!parsed.ok) return { ok: false, format, error: parsed.error };
  const model = {
    ok: true, format, bytes, parsed, exifBlock: null, xmpBlock: null, iptcBlock: null, simple: [], icc: [],
    special: [...parsed.special], warnings: [...parsed.warnings], tech: { ...parsed.tech }, malformed: false,
  };
  const setExif = (tiffBytes, ref) => {
    if (model.exifBlock) { model.simple.push({ category: 'other', kind: 'extra-exif', size: tiffBytes.length, forced: true, probe: null, ref }); return; }
    const tiff = parseTiff(tiffBytes);
    model.exifBlock = { tiff, size: tiffBytes.length, ref };
    if (tiff.malformed) model.malformed = true;
  };
  const setXmp = (xmpBytes, ref, opaque = false) => {
    if (model.xmpBlock) { model.simple.push({ category: 'other', kind: 'extra-xmp', size: xmpBytes.length, forced: true, probe: null, ref }); return; }
    const parsedXmp = opaque ? { ok: false, malformed: true, props: [], special: [] } : parseXmp(xmpBytes);
    model.xmpBlock = { parsed: parsedXmp, size: xmpBytes.length, ref };
    for (const s of parsedXmp.special) model.special.push({ kind: s, bytes: xmpBytes.length, strippable: s !== 'ultra-hdr', fromXmp: true });
    if (!parsedXmp.ok) model.malformed = true;
  };
  if (format === 'jpeg') {
    for (const seg of parsed.segments) {
      const payload = bytes.subarray(seg.payloadStart ?? seg.start, seg.end);
      const raw = bytes.subarray(seg.start, seg.end);
      switch (seg.kind) {
        case 'exif': setExif(bytes.subarray(seg.payloadStart + 6, seg.end), seg); break;
        case 'xmp': setXmp(bytes.subarray(seg.payloadStart + 29, seg.end), seg); break;
        case 'xmp-ext': model.simple.push({ category: 'other', kind: 'xmp-ext', size: seg.end - seg.start, forced: true, probe: null, ref: seg }); break;
        case 'photoshop': {
          if (model.iptcBlock) { model.simple.push({ category: 'other', kind: 'extra-photoshop', size: payload.length, forced: true, ref: seg }); break; }
          const ps = parsePhotoshop(bytes.subarray(seg.payloadStart + 14, seg.end));
          model.iptcBlock = { parsed: ps, size: payload.length, ref: seg };
          if (ps.malformed) model.malformed = true;
          break;
        }
        case 'icc': model.icc.push(raw); break;
        case 'jfif': {
          const tw = bytes[seg.payloadStart + 12], th = bytes[seg.payloadStart + 13];
          if (tw && th) model.simple.push({ category: 'thumbnail', kind: 'jfif-thumb', size: tw * th * 3, probe: null, ref: seg });
          model.tech.density = [bytes[seg.payloadStart + 7], bytes[seg.payloadStart + 8]];
          break;
        }
        case 'jfxx': model.simple.push({ category: 'thumbnail', kind: 'jfxx', size: seg.end - seg.start, probe: null, ref: seg, raw }); break;
        case 'com': model.simple.push({ category: 'other', kind: 'com', size: seg.end - seg.start, probe: textProbe(String.fromCharCode(...payload.subarray(0, 200))), ref: seg, raw }); break;
        case 'other-app': model.simple.push({ category: 'other', kind: 'other-app', size: seg.end - seg.start, probe: null, ref: seg, raw }); break;
        case 'jumbf': model.simple.push({ category: 'editHistory', kind: 'c2pa', size: seg.end - seg.start, c2pa: true, probe: null, ref: seg, raw }); break;
        default: break;
      }
    }
  } else if (format === 'png') {
    for (const c of parsed.chunks) {
      const raw = bytes.subarray(c.start, c.end);
      if (c.kind === 'exif') setExif(bytes.subarray(c.dataStart, c.dataEnd), c);
      else if (c.kind === 'text' && c.xmp) setXmp(c.xmpPayload || new Uint8Array(0), c, Boolean(c.opaque));
      else if (c.kind === 'text') {
        const valueStart = c.type === 'tEXt' ? c.dataStart + c.keyword.length + 1 : c.dataEnd;
        const probe = c.type === 'tEXt' && !c.opaque ? textProbe(asciiAt(bytes, valueStart, Math.min(200, c.dataEnd - valueStart))) : null;
        model.simple.push({ category: c.category, kind: 'png-text', keyword: c.keyword, size: c.end - c.start, forced: Boolean(c.opaque), opaque: Boolean(c.opaque), probe, ref: c, raw });
      } else if (c.kind === 'time') model.simple.push({ category: 'editHistory', kind: 'png-time', size: c.end - c.start, probe: null, ref: c, raw });
      else if (c.kind === 'c2pa') model.simple.push({ category: 'editHistory', kind: 'c2pa', size: c.end - c.start, c2pa: true, probe: null, ref: c, raw });
      else if (c.kind === 'other-chunk') model.simple.push({ category: c.category, kind: 'png-chunk', size: c.end - c.start, probe: null, ref: c, raw });
    }
  } else {
    for (const c of parsed.chunks) {
      const raw = bytes.subarray(c.start, c.end);
      if (c.kind === 'exif') setExif(exifPayloadOf(bytes, c), c);
      else if (c.kind === 'xmp') setXmp(bytes.subarray(c.dataStart, c.dataEnd), c);
      else if (c.kind === 'c2pa') model.simple.push({ category: 'editHistory', kind: 'c2pa', size: c.end - c.start, c2pa: true, probe: null, ref: c, raw });
      else if (c.kind === 'other-chunk') model.simple.push({ category: 'other', kind: 'webp-chunk', size: c.end - c.start, probe: null, ref: c, raw });
    }
  }
  // Orientation for technical reporting
  const ori = model.exifBlock?.tiff.entries.find((e) => e.ifd === 'ifd0' && e.tag === 0x0112 && e.type === 3 && e.count === 1);
  if (ori) model.tech.orientation = model.exifBlock.tiff.le ? ori.data[0] | (ori.data[1] << 8) : (ori.data[0] << 8) | ori.data[1];
  return model;
}

// Flat list of classified items (used for analysis, reports and probes).
export function collectItems(model) {
  const items = [];
  const add = (category, container, label, size, probe, extra = {}) => { if (category) items.push({ category, container, label, size, probe: probe || null, ...extra }); };
  const t = model.exifBlock?.tiff;
  if (t) {
    for (const e of t.entries) {
      if (e.pointer) continue;
      const cls = classifyEntry(e);
      if (cls.category === null) continue;
      add(cls.category, 'exif', `exif:${e.ifd}:0x${e.tag.toString(16)}`, e.data ? e.data.length : 0, entryProbe(e), { tz: cls.flags.includes('t'), entry: e });
    }
    if (t.thumbnail && !t.entries.some((e) => e.ifd === 'ifd1' && e.tag !== 0x0201 && e.tag !== 0x0202)) add('thumbnail', 'exif', 'exif:thumbnail', t.thumbnail.length, null);
  }
  const x = model.xmpBlock?.parsed;
  if (x?.ok) for (const p of x.props) if (p.category) add(p.category, 'xmp', p.canonName, (p.value || '').length, p.scalar && p.value && p.category !== 'datetime' ? textProbe(p.value) : null, { prop: p });
  const i = model.iptcBlock?.parsed;
  if (i) {
    for (const d of i.datasets) if (d.category) add(d.category, 'iptc', `iptc:${d.rec}:${d.ds}`, d.value.length, d.category !== 'datetime' ? textProbe(String.fromCharCode(...d.value.subarray(0, 100))) : null, { dataset: d });
    for (const r of i.resources) {
      if (r.id === 0x0409 || r.id === 0x040c) add('thumbnail', 'iptc', `8bim:0x${r.id.toString(16)}`, r.data.length, null, { resource: r });
      else if (r.id !== 0x0404 && r.id !== 0x03ed && r.id !== 0x040f && r.id !== 0x0421) add('other', 'iptc', `8bim:0x${r.id.toString(16)}`, r.data.length, null, { resource: r });
    }
  }
  for (const s of model.simple) add(s.category, s.kind, s.keyword ? `${s.kind}:${s.keyword}` : s.kind, s.size, s.probe, { simple: s, forced: Boolean(s.forced) });
  return items;
}

export function summarize(items) {
  const categories = Object.fromEntries(CATEGORIES.map((c) => [c, { found: false, count: 0, bytes: 0 }]));
  for (const it of items) { const c = categories[it.category]; c.found = true; c.count++; c.bytes += it.size; }
  return categories;
}
export { startsWithAt };
