import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../meta/index.js';
import { fixture, enc, cat, has, jpegSeg, jpegInsert, jpegAppend, tiff, asciiEntry, shortEntry, pngChunk, pngInsertBeforeIdat, riffChunk, riffWrap, webpChunks, xmpPacket, xmpSegment } from './helpers.js';

const full = () => M.createPolicy('original', { preset: 'full' });
const codes = (a) => a.findings.filter((f) => f.severity === 'fail').map((f) => f.code);

test('audit rejects each way a removed category can sneak back into a JPEG', () => {
  const clean = M.applyOriginal(fixture('rich.jpg'), full());
  assert.equal(M.auditFile(clean.bytes, full(), clean.expect).pass, true);
  const gps = jpegSeg(0xe1, cat(enc('Exif\0\0'), tiff([], [], [asciiEntry(1, 'N')])));
  assert.deepEqual(codes(M.auditFile(jpegInsert(clean.bytes, gps), full(), clean.expect)).includes('removed-category-present'), true);
  const comment = jpegInsert(clean.bytes, jpegSeg(0xfe, enc('anything')));
  assert.ok(codes(M.auditFile(comment, full(), clean.expect)).includes('removed-category-present'));
  const xmp = jpegInsert(clean.bytes, xmpSegment(xmpPacket('', 'dc:rights="x"')));
  assert.ok(codes(M.auditFile(xmp, full(), clean.expect)).includes('removed-category-present'));
  const trailing = jpegAppend(clean.bytes, enc('hidden'));
  assert.ok(codes(M.auditFile(trailing, full(), clean.expect)).includes('trailing-data'));
  const garbled = jpegInsert(clean.bytes, jpegSeg(0xe1, cat(enc('Exif\0\0'), enc('II*\0garbage-garbage'))));
  assert.ok(codes(M.auditFile(garbled, full(), clean.expect)).includes('unverifiable-block'));
  const tz = jpegInsert(clean.bytes, jpegSeg(0xe1, cat(enc('Exif\0\0'), tiff([], [asciiEntry(0x9011, '+09:00')]))));
  assert.ok(codes(M.auditFile(tz, M.createPolicy('original', { preset: 'full', remove: { datetime: false } }), clean.expect)).includes('timezone-present'));
});

test('audit catches leaked values by raw byte search even outside known containers', () => {
  const src = fixture('rich.jpg');
  const r = M.applyOriginal(src, full());
  assert.ok(r.expect.probes.length > 0);
  // hide a removed value inside an otherwise harmless place: inside an ICC chunk
  const leak = jpegInsert(r.bytes, jpegSeg(0xe2, cat(enc('ICC_PROFILE\0'), Uint8Array.of(1, 1), enc('xxSentinelArtistNamexx'))));
  assert.ok(codes(M.auditFile(leak, full(), r.expect)).includes('probe-leak'));
});

test('empty GPS rationals do not cause a false leak in JPEG padding', () => {
  const policy = M.createPolicy('share');
  const plain = fixture('plain.jpg');
  const gps = jpegSeg(0xe1, cat(enc('Exif\0\0'), tiff([], [], [
    [2, 5, 3, new Uint8Array(24)],
    [6, 5, 1, new Uint8Array(8)],
  ])));
  const source = jpegInsert(plain, gps);
  const extracted = M.extractKeepSet(source, policy);
  assert.equal(extracted.ok, true);
  assert.equal(extracted.keepSet.found.location, true);
  const padded = jpegInsert(plain, jpegSeg(0xe2, cat(enc('ICC_PROFILE\0'), Uint8Array.of(1, 1), new Uint8Array(24))));
  const result = M.insertKeepSet(padded, extracted.keepSet, policy);
  assert.equal(result.ok, true, JSON.stringify(result.report?.verificationFailed));
  assert.equal(M.auditFile(result.bytes, policy, result.expect).pass, true);
  const restored = M.auditFile(jpegInsert(result.bytes, gps), policy, result.expect);
  assert.ok(codes(restored).includes('removed-category-present'));
});

test('audit detects changed image data, orientation and ICC in lossless mode', () => {
  const src = fixture('rich.jpg');
  const r = M.applyOriginal(src, full());
  const damaged = Uint8Array.from(r.bytes); damaged[damaged.length - 40] ^= 0x55;
  assert.ok(codes(M.auditFile(damaged, full(), r.expect)).includes('image-data-changed'));
  const noOri = M.applyOriginal(src, full());
  const stripped = jpegInsert(fixture('plain.jpg'));
  assert.ok(codes(M.auditFile(stripped, full(), noOri.expect)).includes('image-data-changed') || codes(M.auditFile(stripped, full(), noOri.expect)).includes('orientation-changed'));
});

test('audit: re-encoded output must not carry a rotation', () => {
  const policy = M.createPolicy('general');
  const withOri = jpegInsert(fixture('plain.jpg'), jpegSeg(0xe1, cat(enc('Exif\0\0'), tiff([shortEntry(0x0112, 6)]))));
  const a = M.auditFile(withOri, policy, { lossless: false });
  assert.ok(codes(a).includes('orientation-not-normalized'));
});

test('audit reports kept categories that are missing after writing', () => {
  const policy = M.createPolicy('document');
  const a = M.auditFile(fixture('plain.jpg'), policy, { lossless: false, found: { datetime: true } });
  assert.deepEqual(a.keptMissing, ['datetime']);
  assert.equal(a.pass, true);
});

test('audit never passes a structurally broken file', () => {
  const policy = full();
  assert.equal(M.auditFile(enc('nope'), policy).pass, false);
  const j = fixture('rich.jpg');
  assert.equal(M.auditFile(j.subarray(0, j.length - 4), policy).pass, false);
  const p = fixture('rich.png');
  const bad = Uint8Array.from(p); bad[bad.length - 6] ^= 1;
  assert.equal(M.auditFile(bad, policy).pass, false);
  assert.equal(M.auditFile(fixture('rich.webp').subarray(0, 30), policy).pass, false);
});

test('audit flags PNG text, tIME, C2PA and WebP chunks that must be gone', () => {
  const clean = M.applyOriginal(fixture('plain.png'), full());
  const t = pngInsertBeforeIdat(clean.bytes, pngChunk('tEXt', cat(enc('Author'), Uint8Array.of(0), enc('x'))));
  assert.ok(codes(M.auditFile(t, full())).includes('removed-category-present'));
  const time = pngInsertBeforeIdat(clean.bytes, pngChunk('tIME', Uint8Array.of(7, 0xe7, 1, 1, 1, 1, 1)));
  assert.ok(codes(M.auditFile(time, full())).includes('removed-category-present'));
  const w = fixture('plain.webp');
  const chunks = webpChunks(w).map((c) => riffChunk(c.type, c.data));
  const dirty = riffWrap([...chunks, riffChunk('XMP ', xmpPacket('', 'tiff:Make="x"'))]);
  assert.ok(codes(M.auditFile(dirty, full())).includes('removed-category-present'));
});
