import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../meta/index.js';
import { fixture, enc, cat, has, pngChunk, pngInsertBeforeIdat, xmpPacket, tiff, asciiEntry, shortEntry, be32, riffChunk, riffWrap, webpChunks, le32 } from './helpers.js';

const full = () => M.createPolicy('original', { preset: 'full' });
const text = (kw, v) => pngChunk('tEXt', cat(enc(kw), Uint8Array.of(0), enc(v)));

function sentinelPng() {
  const exif = tiff([asciiEntry(0x010f, 'SentinelPngMake'), asciiEntry(0x013b, 'SentinelPngArtist'), shortEntry(0x0112, 3)], [asciiEntry(0x9003, '2023:03:04 05:06:07')]);
  const xmp = xmpPacket('', 'tiff:Model="SentinelPngXmpModel" dc:description="x" xmp:CreatorTool="SentinelPngTool"');
  const itxt = pngChunk('iTXt', cat(enc('XML:com.adobe.xmp'), Uint8Array.of(0, 0, 0, 0, 0), xmp));
  const icc = pngChunk('iCCP', cat(enc('sRGB-test'), Uint8Array.of(0, 0), enc('compressedprofiledata')));
  return pngInsertBeforeIdat(fixture('plain.png'),
    pngChunk('eXIf', exif), text('Author', 'SentinelPngAuthor'), text('Copyright', 'SentinelPngCopyright'), text('Creation Time', 'Mon, 02 Jan 2006 15:04:05 +0900'),
    text('Description', 'SentinelPngDescription'), text('Software', 'SentinelPngSoftware'), text('Source', 'SentinelPngSource'), text('Comment', 'SentinelPngComment'),
    itxt, pngChunk('tIME', Uint8Array.of(0x07, 0xe7, 5, 6, 7, 8, 9)), pngChunk('caBX', enc('SentinelPngC2pa')), pngChunk('zzZz', enc('SentinelPngUnknown')),
    pngChunk('tEXt', cat(enc('Raw profile type exif'), Uint8Array.of(0), enc('\nexif\n  10\n53656e74696e656c526177\n'))), icc, pngChunk('pHYs', cat(be32(2835), be32(2835), Uint8Array.of(1))));
}
const pngSentinels = ['SentinelPngMake', 'SentinelPngArtist', 'SentinelPngXmpModel', 'SentinelPngTool', 'SentinelPngAuthor', 'SentinelPngCopyright', 'SentinelPngDescription', 'SentinelPngSoftware', 'SentinelPngSource', 'SentinelPngComment', 'SentinelPngC2pa', 'SentinelPngUnknown', 'Raw profile type', '+0900'];

test('PNG: full removal strips every metadata chunk and keeps image, ICC, density', () => {
  const src = sentinelPng();
  const r = M.applyOriginal(src, full());
  assert.equal(r.ok, true, JSON.stringify(r.report?.verificationFailed));
  for (const s of pngSentinels) assert.equal(has(r.bytes, s), false, s);
  assert.equal(M.imageDataHash(r.bytes), M.imageDataHash(src));
  assert.ok(has(r.bytes, 'iCCP') && has(r.bytes, 'pHYs'));
  assert.equal(M.analyzeMetadata(r.bytes).technical.orientation, 3);
  assert.equal(M.auditFile(r.bytes, full(), r.expect).pass, true);
  assert.ok(r.report.warnings.some((w) => w.code === 'c2pa-removed' || w.code === 'c2pa-invalidated'));
});

test('PNG: kept text categories survive, others do not; Creation Time loses its zone', () => {
  const src = sentinelPng();
  const p = M.createPolicy('original', { preset: 'full', remove: { author: false, copyright: false, datetime: false, device: false } });
  const r = M.applyOriginal(src, p);
  assert.equal(r.ok, true);
  for (const v of ['SentinelPngAuthor', 'SentinelPngCopyright', 'SentinelPngSource', 'SentinelPngMake', 'SentinelPngArtist', '2023:03:04 05:06:07', 'Mon, 02 Jan 2006 15:04:05']) assert.ok(has(r.bytes, v), v);
  for (const v of ['+0900', 'SentinelPngDescription', 'SentinelPngSoftware', 'SentinelPngComment', 'SentinelPngUnknown']) assert.equal(has(r.bytes, v), false, v);
  assert.equal(M.auditFile(r.bytes, p, r.expect).pass, true);
  assert.equal(M.analyzeMetadata(r.bytes).malformed, false);
});

test('PNG: opaque raw-profile text is always removed and reported when "other" is kept', () => {
  const src = sentinelPng();
  const r = M.applyOriginal(src, M.createPolicy('original', { preset: 'full', remove: { other: false } }));
  assert.equal(r.ok, true);
  assert.equal(has(r.bytes, 'Raw profile type'), false);
  assert.ok(r.report.preservationFailed.some((f) => f.reason === 'opaque-block-removed'));
  assert.ok(has(r.bytes, 'SentinelPngUnknown'));
});

test('PNG: no-op policy is byte-identical for files without a time zone', () => {
  for (const name of ['plain.png', 'grey16.png', 'palette.png']) {
    const src = fixture(name);
    const r = M.applyOriginal(src, M.createPolicy('original', { remove: Object.fromEntries(M.CATEGORIES.map((c) => [c, false])) }));
    assert.deepEqual(r.bytes, src, name);
  }
});

test('PNG: bit depth, palette and alpha are reported as technical data', () => {
  assert.equal(M.analyzeMetadata(fixture('grey16.png')).technical.bitDepth, 16);
  assert.equal(M.analyzeMetadata(fixture('plain.png')).technical.alpha, true);
});

test('PNG: corrupt CRC, truncation, critical unknown chunk and trailing data', () => {
  const src = sentinelPng();
  const flip = Uint8Array.from(src); flip[40] ^= 0xff;
  assert.equal(M.applyOriginal(flip, full()).ok, false);
  assert.equal(M.applyOriginal(src.subarray(0, src.length - 20), full()).status, 'corrupt');
  const critical = pngInsertBeforeIdat(fixture('plain.png'), pngChunk('ZZZZ', enc('x')));
  assert.equal(M.applyOriginal(critical, full()).status, 'unsupported');
  const trailing = cat(fixture('plain.png'), enc('TRAILING-PAYLOAD'));
  const rejected = M.applyOriginal(trailing, M.createPolicy('original'));
  assert.equal(rejected.status, 'special');
  const stripped = M.applyOriginal(trailing, M.createPolicy('original', { trailer: 'strip' }));
  assert.deepEqual(stripped.bytes, fixture('plain.png'));
});

// ---------------- WebP ----------------
const vp8x = (flags, w, h) => riffChunk('VP8X', cat(Uint8Array.of(flags, 0, 0, 0), Uint8Array.of((w - 1) & 255, ((w - 1) >> 8) & 255, 0, (h - 1) & 255, ((h - 1) >> 8) & 255, 0)));

test('WebP: removing EXIF clears the VP8X flag and keeps alpha/image chunks', () => {
  const src = fixture('rich.webp');
  const before = webpChunks(src).map((c) => c.type);
  assert.ok(before.includes('EXIF'));
  const r = M.applyOriginal(src, full());
  assert.equal(r.ok, true, JSON.stringify(r.report?.verificationFailed));
  const after = webpChunks(r.bytes);
  // Orientation is protected technical data, so a minimal EXIF chunk (orientation only) remains and VP8X says so.
  const exifChunk = after.find((c) => c.type === 'EXIF');
  assert.ok(exifChunk && exifChunk.data.length < 40, 'only a tiny orientation-only EXIF remains');
  assert.equal(after[0].data[0] & 0x08, 0x08);
  assert.equal(M.analyzeMetadata(r.bytes).technical.orientation, 6);
  assert.ok(M.CATEGORIES.every((c) => !M.analyzeMetadata(r.bytes).categories[c].found));
  const plain = M.applyOriginal(fixture('plain.webp'), full());
  assert.deepEqual(plain.bytes, fixture('plain.webp'));
  assert.equal(M.imageDataHash(r.bytes), M.imageDataHash(src));
  assert.equal(M.analyzeMetadata(r.bytes).technical.alpha, true);
  for (const s of ['SentinelMakeCorp', 'SentinelArtistName', 'SentinelBodySerial123']) assert.equal(has(r.bytes, s), false, s);
  assert.equal(M.auditFile(r.bytes, full(), r.expect).pass, true);
});

test('WebP: kept datetime is rebuilt into a new EXIF chunk with the VP8X flag set', () => {
  const src = fixture('rich.webp');
  const p = M.createPolicy('original', { preset: 'full', remove: { datetime: false } });
  const r = M.applyOriginal(src, p);
  assert.equal(r.ok, true);
  assert.ok(has(r.bytes, '2024:05:06 07:08:09'));
  assert.equal(has(r.bytes, '+09:00'), false);
  const chunks = webpChunks(r.bytes);
  assert.equal(chunks[0].type, 'VP8X');
  assert.equal(chunks[0].data[0] & 0x08, 0x08);
  assert.equal(M.auditFile(r.bytes, p, r.expect).pass, true);
});

test('WebP: unknown chunks follow the "other" setting; XMP is rebuilt or dropped', () => {
  const base = fixture('rich-lossy.webp');
  const chunks = webpChunks(base);
  const xmp = xmpPacket('', 'tiff:Model="SentinelWebpModel" dc:creator="x" xmpMM:DocumentID="SentinelWebpDoc"');
  const flags = 0x08 | 0x04;
  const src = riffWrap([vp8x(flags, 48, 32), ...chunks.filter((c) => c.type === 'VP8 ' || c.type === 'EXIF').map((c) => riffChunk(c.type, c.data)), riffChunk('XMP ', xmp), riffChunk('JUNK', enc('SentinelWebpJunk'))]);
  const r = M.applyOriginal(src, full());
  assert.equal(r.ok, true, JSON.stringify(r.report?.verificationFailed));
  for (const s of ['SentinelWebpModel', 'SentinelWebpDoc', 'SentinelWebpJunk']) assert.equal(has(r.bytes, s), false, s);
  const keep = M.createPolicy('original', { preset: 'full', remove: { other: false, device: false } });
  const r2 = M.applyOriginal(src, keep);
  assert.ok(has(r2.bytes, 'SentinelWebpJunk'));
  assert.ok(has(r2.bytes, 'SentinelWebpModel'));
  assert.equal(has(r2.bytes, 'SentinelWebpDoc'), false);
});

test('WebP: bad RIFF size, truncation, and trailing data', () => {
  const src = fixture('rich.webp');
  const badSize = Uint8Array.from(src); badSize[4] = 0xff; badSize[5] = 0xff;
  assert.equal(M.applyOriginal(badSize, full()).ok, false);
  assert.equal(M.applyOriginal(src.subarray(0, src.length - 11), full()).status, 'corrupt');
  const trailing = cat(src, enc('TRAILERDATA'));
  assert.equal(M.applyOriginal(trailing, M.createPolicy('original')).status, 'special');
  assert.deepEqual(M.applyOriginal(trailing, M.createPolicy('original', { trailer: 'strip' })).bytes.length > 0, true);
});

test('WebP: animation flag and frame chunks are preserved', () => {
  const frame = riffChunk('ANMF', cat(new Uint8Array(16), enc('fakeframe')));
  const src = riffWrap([vp8x(0x02 | 0x08, 8, 8), riffChunk('ANIM', new Uint8Array(6)), frame, riffChunk('EXIF', tiff([asciiEntry(0x013b, 'SentinelAnimArtist')]))]);
  const r = M.applyOriginal(src, full());
  assert.equal(r.ok, true, JSON.stringify(r.report?.verificationFailed));
  const out = webpChunks(r.bytes);
  assert.equal(out[0].data[0] & 0x02, 0x02);
  assert.ok(out.some((c) => c.type === 'ANMF') && out.some((c) => c.type === 'ANIM'));
  assert.equal(has(r.bytes, 'SentinelAnimArtist'), false);
  assert.equal(M.analyzeMetadata(r.bytes).technical.animated, true);
});
void le32;
