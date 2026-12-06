// EXIF/TIFF parser, tag classifier and allowlist-based writer.
import { u16, u32, put16, put32, asciiAt, concat } from './bytes.js';

const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
const MAX_ENTRIES = 1024;
const MAX_VALUE = 1 << 20;
export const POINTER_TAGS = { ifd0: { 0x8769: 'exif', 0x8825: 'gps' }, exif: { 0xa005: 'interop' } };

// [category, flags]  flags: t=timezone (always removed), p=protected technical (kept in lossless mode), s=structural (rebuilt/ignored)
const IFD0 = {
  0x010f: ['device'], 0x0110: ['device'], 0x013c: ['device'], 0x0131: ['editHistory'], 0x0132: ['editHistory'],
  0x013b: ['author'], 0x8298: ['copyright'], 0x010e: ['descriptionTags'],
  0x9c9b: ['descriptionTags'], 0x9c9c: ['descriptionTags'], 0x9c9d: ['author'], 0x9c9e: ['descriptionTags'], 0x9c9f: ['descriptionTags'],
  0x0112: [null, 'p'], 0x011a: [null, 'p'], 0x011b: [null, 'p'], 0x0128: [null, 'p'], 0x0213: [null, 'p'],
  0x012d: [null, 'p'], 0x013e: [null, 'p'], 0x013f: [null, 'p'], 0x0211: [null, 'p'], 0x0212: [null, 'p'], 0x0214: [null, 'p'],
  0x0100: [null, 's'], 0x0101: [null, 's'], 0x0102: [null, 's'], 0x0103: [null, 's'], 0x0106: [null, 's'], 0x0111: [null, 's'],
  0x0115: [null, 's'], 0x0116: [null, 's'], 0x0117: [null, 's'], 0x011c: [null, 's'], 0x0153: [null, 's'],
  0x8769: [null, 's'], 0x8825: [null, 's'],
  0x02bc: ['other', 'x'], 0x83bb: ['other', 'i'], 0x8649: ['other', 'i'], 0x8773: ['other'],
};
const EXIF = {
  0x9003: ['datetime'], 0x9004: ['datetime'], 0x9290: ['datetime'], 0x9291: ['datetime'], 0x9292: ['datetime'],
  0x9010: ['datetime', 't'], 0x9011: ['datetime', 't'], 0x9012: ['datetime', 't'],
  0xa431: ['deviceId'], 0xa435: ['deviceId'], 0xa420: ['deviceId'],
  0xa432: ['device'], 0xa433: ['device'], 0xa434: ['device'], 0xa439: ['device'],
  0xa430: ['author'], 0xa437: ['author'], 0xa438: ['author'],
  0xa436: ['descriptionTags'], 0x9286: ['descriptionTags'],
  0xa43a: ['editHistory'], 0xa43b: ['editHistory'], 0xa43c: ['editHistory'], 0xa460: ['editHistory'], 0xa461: ['editHistory'], 0xa462: ['editHistory'], 0xa463: ['editHistory'],
  0x927c: ['makerNote'],
  0x9000: [null, 'p'], 0x9101: [null, 'p'], 0x9102: [null, 'p'], 0xa000: [null, 'p'], 0xa001: [null, 'p'], 0xa002: [null, 'p'], 0xa003: [null, 'p'], 0xa500: [null, 'p'],
  0xa005: [null, 's'],
};
for (const tag of [0x829a, 0x829d, 0x8822, 0x8824, 0x8827, 0x8828, 0x8830, 0x8831, 0x8832, 0x8833, 0x8834, 0x8835, 0x9201, 0x9202, 0x9203, 0x9204, 0x9205, 0x9206, 0x9207, 0x9208, 0x9209, 0x920a,
  0x9214, 0xa20b, 0xa20c, 0xa20e, 0xa20f, 0xa210, 0xa214, 0xa215, 0xa217, 0xa300, 0xa301, 0xa302, 0xa401, 0xa402, 0xa403, 0xa404, 0xa405, 0xa406, 0xa407, 0xa408, 0xa409, 0xa40a, 0xa40b, 0xa40c, 0xa40d, 0xa40e]) EXIF[tag] = ['cameraSettings'];

export function classifyEntry(e) {
  if (e.ifd === 'gps') return { category: 'location', flags: '' };
  if (e.ifd === 'ifd1') return { category: 'thumbnail', flags: '' };
  if (e.ifd === 'interop') return { category: 'other', flags: '' };
  const table = e.ifd === 'ifd0' ? IFD0 : EXIF;
  const hit = table[e.tag];
  if (!hit) return { category: 'other', flags: '' };
  return { category: hit[0], flags: hit[1] || '' };
}

// Parses the TIFF structure. Never throws; structural problems set `malformed` and are listed in `errors`.
export function parseTiff(buf) {
  const res = { ok: false, le: true, entries: [], thumbnail: null, hasIfd1: false, malformed: false, errors: [] };
  const err = (code) => { res.malformed = true; if (res.errors.length < 20) res.errors.push(code); };
  if (buf.length < 8) { err('short'); return res; }
  const order = asciiAt(buf, 0, 2);
  if (order !== 'II' && order !== 'MM') { err('byte-order'); return res; }
  const le = order === 'II';
  res.le = le;
  if (u16(buf, 2, le) !== 42) { err('magic'); return res; }
  const visited = new Set();
  const readIfd = (offset, ifd, depth) => {
    if (depth > 4 || visited.has(offset)) { err('ifd-loop'); return; }
    if (offset < 8 || offset + 2 > buf.length) { err('ifd-offset'); return; }
    visited.add(offset);
    const n = u16(buf, offset, le);
    if (n > MAX_ENTRIES || offset + 2 + n * 12 + 4 > buf.length) { err('ifd-size'); return; }
    const subs = [];
    for (let i = 0; i < n; i++) {
      const at = offset + 2 + i * 12;
      const tag = u16(buf, at, le), type = u16(buf, at + 2, le), count = u32(buf, at + 4, le);
      const size = TYPE_SIZE[type];
      const entry = { ifd, tag, type, count, data: null };
      res.entries.push(entry);
      if (!size) { entry.unreadable = true; err('type'); continue; }
      const total = size * count;
      if (total > MAX_VALUE) { entry.unreadable = true; err('value-size'); continue; }
      let at2 = at + 8;
      if (total > 4) {
        at2 = u32(buf, at + 8, le);
        if (at2 < 8 || at2 + total > buf.length) { entry.unreadable = true; err('value-offset'); continue; }
      }
      entry.data = buf.slice(at2, at2 + total);
      const sub = POINTER_TAGS[ifd]?.[tag];
      if (sub) { entry.pointer = sub; if (type === 4 && count === 1) subs.push([u32(buf, at + 8, le), sub]); else err('pointer'); }
    }
    for (const [off, name] of subs) readIfd(off, name, depth + 1);
    if (ifd === 'ifd0') {
      const next = u32(buf, offset + 2 + n * 12, le);
      if (next) { res.hasIfd1 = true; readIfd(next, 'ifd1', depth + 1); }
    }
  };
  const first = u32(buf, 4, le);
  readIfd(first, 'ifd0', 0);
  res.ok = true;
  const off = res.entries.find((e) => e.ifd === 'ifd1' && e.tag === 0x0201);
  const len = res.entries.find((e) => e.ifd === 'ifd1' && e.tag === 0x0202);
  if (off?.data && len?.data) {
    const o = u32(off.data, 0, le), l = u32(len.data, 0, le);
    if (o + l <= buf.length && l > 0) res.thumbnail = buf.slice(o, o + l);
    else err('thumbnail');
  }
  return res;
}

function writeIfd(out, offset, entries, le, dataRef) {
  put16(out, offset, entries.length, le);
  let at = offset + 2;
  for (const e of entries) {
    put16(out, at, e.tag, le); put16(out, at + 2, e.type, le); put32(out, at + 4, e.count, le);
    if (e.data.length <= 4) { out.fill(0, at + 8, at + 12); out.set(e.data, at + 8); }
    else { put32(out, at + 8, dataRef.next, le); out.set(e.data, dataRef.next); dataRef.next += (e.data.length + 1) & ~1; }
    at += 12;
  }
}

// Builds a fresh TIFF from selected entries (grouped by ifd). Pointer/offset tags are regenerated.
export function buildTiff({ le = true, entries, thumbnail = null }) {
  const group = { ifd0: [], exif: [], interop: [], gps: [], ifd1: [] };
  for (const e of entries) if (group[e.ifd] && e.data) group[e.ifd].push({ tag: e.tag, type: e.type, count: e.count, data: e.data });
  const longEntry = (tag, v) => { const d = new Uint8Array(4); put32(d, 0, v, le); return { tag, type: 4, count: 1, data: d }; };
  const strip = (list, tags) => list.filter((e) => !tags.includes(e.tag));
  group.ifd0 = strip(group.ifd0, [0x8769, 0x8825]);
  group.exif = strip(group.exif, [0xa005]);
  group.ifd1 = strip(group.ifd1, [0x0201, 0x0202]);
  const hasThumb = Boolean(thumbnail) && group.ifd1.length >= 0;
  const hasIfd1 = hasThumb || group.ifd1.length > 0;
  const needInterop = group.interop.length > 0;
  const needExif = group.exif.length > 0 || needInterop;
  const needGps = group.gps.length > 0;
  if (needExif) group.ifd0.push(longEntry(0x8769, 0));
  if (needGps) group.ifd0.push(longEntry(0x8825, 0));
  if (needInterop) group.exif.push(longEntry(0xa005, 0));
  if (hasThumb) group.ifd1.push(longEntry(0x0201, 0), longEntry(0x0202, thumbnail.length));
  for (const k of Object.keys(group)) group[k].sort((a, b) => a.tag - b.tag);
  const order = ['ifd0', ...(needExif ? ['exif'] : []), ...(needInterop ? ['interop'] : []), ...(needGps ? ['gps'] : []), ...(hasIfd1 ? ['ifd1'] : [])];
  const offsets = {};
  let cursor = 8;
  for (const k of order) { offsets[k] = cursor; cursor += 2 + group[k].length * 12 + 4; }
  const setPtr = (list, tag, v) => { list.find((e) => e.tag === tag).data = (() => { const d = new Uint8Array(4); put32(d, 0, v, le); return d; })(); };
  if (needExif) setPtr(group.ifd0, 0x8769, offsets.exif);
  if (needGps) setPtr(group.ifd0, 0x8825, offsets.gps);
  if (needInterop) setPtr(group.exif, 0xa005, offsets.interop);
  let dataSize = 0;
  for (const k of order) for (const e of group[k]) if (e.data.length > 4) dataSize += (e.data.length + 1) & ~1;
  const thumbAt = cursor + dataSize;
  if (hasThumb) setPtr(group.ifd1, 0x0201, thumbAt);
  const out = new Uint8Array(thumbAt + (hasThumb ? thumbnail.length : 0));
  out[0] = out[1] = le ? 0x49 : 0x4d;
  put16(out, 2, 42, le); put32(out, 4, 8, le);
  const ref = { next: cursor };
  for (const k of order) writeIfd(out, offsets[k], group[k], le, ref);
  if (hasIfd1) put32(out, offsets.ifd0 + 2 + group.ifd0.length * 12, offsets.ifd1, le);
  if (hasThumb) out.set(thumbnail, thumbAt);
  return out;
}

const DT = /^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/;
export function asciiValue(e) {
  if (e.type !== 2 || !e.data) return null;
  let s = '';
  for (const b of e.data) { if (b === 0) break; s += String.fromCharCode(b); }
  return s;
}
export const isValidDateTime = (e) => e.type === 2 && e.data && e.data.length === 20 && DT.test(asciiValue(e) || '') && e.data[19] === 0;

// Only these simple, self-contained types may be copied into a rebuilt block.
export function isCopyable(e) {
  if (!e.data || e.unreadable) return false;
  if (!TYPE_SIZE[e.type]) return false;
  return e.data.length === TYPE_SIZE[e.type] * e.count;
}

// A kept tag must carry the kind of value its name promises, so free text can not ride along in a "technical" slot.
const NUMERIC_TYPES = new Set([3, 4, 5, 8, 9, 10, 11, 12]);
const UNDEFINED_OK = new Set([0xa300, 0xa301, 0xa302, 0xa40b, 0xa20c]);
function cleanAscii(e) {
  // Text must end at its first NUL; nothing but NULs may follow, and no control characters inside.
  const d = e.data;
  let end = d.length;
  while (end > 0 && d[end - 1] === 0) end--;
  for (let i = 0; i < end; i++) if (d[i] < 0x20 || d[i] === 0x7f) return false;
  return true;
}
export function typeAllowed(e, category) {
  const n = e.data ? e.data.length : 0;
  if (e.type === 2 && !cleanAscii(e)) return false;
  switch (category) {
    case 'cameraSettings': return (NUMERIC_TYPES.has(e.type) && n <= 64) || (e.type === 7 && UNDEFINED_OK.has(e.tag) && n <= 256);
    case 'datetime': return e.type === 2 && n <= 24 && (e.tag === 0x9003 || e.tag === 0x9004 ? isValidDateTime(e) : /^[0-9 ]*$/.test(asciiValue(e) || ''));
    case 'device': return e.tag === 0xa432 ? NUMERIC_TYPES.has(e.type) && n <= 64 : e.type === 2 && n <= 64;
    case 'copyright': case 'editHistory': return e.type === 2 && n <= 1024;
    case 'deviceId': case 'author': return (e.type === 2 || e.type === 1) && n <= 512;
    default: return true;
  }
}

// Protected technical tags: tiny, numeric, with the count their definition requires.
const VERSION_TAGS = new Set([0x9000, 0xa000]);
export function techTypeOk(e) {
  const n = e.data ? e.data.length : 0;
  if (VERSION_TAGS.has(e.tag)) return e.type === 7 && n === 4 && [...e.data].every((b) => b >= 0x30 && b <= 0x39);
  if (e.tag === 0x9101) return e.type === 7 && n === 4 && [...e.data].every((b) => b <= 6);
  return NUMERIC_TYPES.has(e.type) && n <= 32;
}

export const exifSegmentHeader = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0]);
export function withExifHeader(tiff) { return concat([exifSegmentHeader, tiff]); }
