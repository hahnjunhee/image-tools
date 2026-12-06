import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const fixture = (name) => new Uint8Array(fs.readFileSync(path.join(dir, name)));
export const enc = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
export const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
export const be16 = (n) => Uint8Array.of((n >> 8) & 255, n & 255);
export const be32 = (n) => Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
export const le32 = (n) => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
export const has = (bytes, str) => Buffer.from(bytes).includes(Buffer.from(str, 'latin1'));

// ---- JPEG helpers ----
export const jpegSeg = (marker, payload) => cat(Uint8Array.of(0xff, marker), be16(payload.length + 2), payload);
// Inserts raw segments right after SOI (or after JFIF if present).
export function jpegInsert(jpeg, ...segments) {
  let at = 2;
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0) at = 4 + ((jpeg[4] << 8) | jpeg[5]);
  return cat(jpeg.subarray(0, at), ...segments, jpeg.subarray(at));
}
export const jpegAppend = (jpeg, tail) => cat(jpeg, tail);
export function jpegStripAllApp(jpeg) {
  const out = [jpeg.subarray(0, 2)];
  let o = 2;
  while (o < jpeg.length) {
    const m = jpeg[o + 1];
    if (m === 0xda) { out.push(jpeg.subarray(o)); break; }
    const len = (jpeg[o + 2] << 8) | jpeg[o + 3];
    if (!((m >= 0xe0 && m <= 0xef) || m === 0xfe)) out.push(jpeg.subarray(o, o + 2 + len));
    o += 2 + len;
  }
  return cat(...out);
}

export const xmpPacket = (body, attrs = '') => enc(`<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/" ${attrs}>${body}</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`);
export const xmpSegment = (packet) => jpegSeg(0xe1, cat(enc('http://ns.adobe.com/xap/1.0/\0'), packet));

export function iim(datasets) {
  return cat(...datasets.map(([rec, ds, value]) => { const v = typeof value === 'string' ? enc(value) : value; return cat(Uint8Array.of(0x1c, rec, ds), be16(v.length), v); }));
}
export function photoshopSegment(resources) {
  const parts = [enc('Photoshop 3.0\0')];
  for (const [id, data] of resources) { parts.push(enc('8BIM'), be16(id), Uint8Array.of(0, 0), be32(data.length), data); if (data.length % 2) parts.push(Uint8Array.of(0)); }
  return jpegSeg(0xed, cat(...parts));
}

// ---- PNG helpers ----
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
export const pngChunk = (type, data) => cat(be32(data.length), enc(type), data, be32(crc(cat(enc(type), data))));
export function pngInsertBeforeIdat(png, ...chunks) {
  let o = 8;
  while (o < png.length) {
    const len = (png[o] << 24 | png[o + 1] << 16 | png[o + 2] << 8 | png[o + 3]) >>> 0;
    const type = String.fromCharCode(...png.subarray(o + 4, o + 8));
    if (type === 'IDAT') return cat(png.subarray(0, o), ...chunks, png.subarray(o));
    o += 12 + len;
  }
  throw new Error('no IDAT');
}

// ---- WebP helpers ----
export const riffChunk = (type, data) => cat(enc(type), le32(data.length), data, data.length % 2 ? Uint8Array.of(0) : new Uint8Array(0));
export function riffWrap(chunks) { const body = cat(...chunks); return cat(enc('RIFF'), le32(body.length + 4), enc('WEBP'), body); }
export function webpChunks(webp) {
  const out = [];
  let o = 12;
  while (o + 8 <= webp.length) {
    const type = String.fromCharCode(...webp.subarray(o, o + 4));
    const size = (webp[o + 4] | webp[o + 5] << 8 | webp[o + 6] << 16 | webp[o + 7] << 24) >>> 0;
    out.push({ type, data: webp.subarray(o + 8, o + 8 + size) });
    o += 8 + size + (size & 1);
  }
  return out;
}

// Tiny TIFF/EXIF builder used only by tests to craft inputs (little endian, ASCII entries)
export function tiff(ifd0 /* [[tag,type,count,Uint8Array]] */, exif = [], gps = []) {
  // layout: header(8) ifd0 exif gps data
  const entryCount = (list, extra) => list.length + extra;
  const nIfd0 = entryCount(ifd0, (exif.length ? 1 : 0) + (gps.length ? 1 : 0));
  const sizeIfd = (n) => 2 + n * 12 + 4;
  const off0 = 8, offExif = off0 + sizeIfd(nIfd0), offGps = offExif + (exif.length ? sizeIfd(exif.length) : 0);
  let dataOff = offGps + (gps.length ? sizeIfd(gps.length) : 0);
  const data = [];
  const writeIfd = (list, extras) => {
    const all = [...list, ...extras].sort((a, b) => a[0] - b[0]);
    const buf = [Uint8Array.of(all.length & 255, all.length >> 8)];
    for (const [tag, type, count, value] of all) {
      let field;
      if (value.length <= 4) field = cat(value, new Uint8Array(4 - value.length));
      else { field = le32(dataOff); data.push(value); dataOff += value.length + (value.length & 1); if (value.length & 1) data.push(Uint8Array.of(0)); }
      buf.push(Uint8Array.of(tag & 255, tag >> 8, type & 255, type >> 8), le32(count), field);
    }
    buf.push(le32(0));
    return cat(...buf);
  };
  const ptr = [];
  if (exif.length) ptr.push([0x8769, 4, 1, le32(offExif)]);
  if (gps.length) ptr.push([0x8825, 4, 1, le32(offGps)]);
  const parts = [writeIfd(ifd0, ptr)];
  if (exif.length) parts.push(writeIfd(exif, []));
  if (gps.length) parts.push(writeIfd(gps, []));
  return cat(enc('II'), Uint8Array.of(42, 0), le32(8), ...parts, ...data);
}
export const asciiEntry = (tag, s) => [tag, 2, s.length + 1, cat(enc(s), Uint8Array.of(0))];
export const shortEntry = (tag, v) => [tag, 3, 1, Uint8Array.of(v & 255, v >> 8)];
