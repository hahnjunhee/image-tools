import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../meta/index.js';
import { buildTiff } from '../../meta/exif.js';
import { fixture, enc, cat, has, jpegSeg, jpegInsert } from './helpers.js';

const ascii = (ifd, tag, s) => ({ ifd, tag, type: 2, count: s.length + 1, data: cat(enc(s), Uint8Array.of(0)) });
const short = (ifd, tag, v, le) => ({ ifd, tag, type: 3, count: 1, data: le ? Uint8Array.of(v, 0) : Uint8Array.of(0, v) });
const withExif = (tiff) => jpegInsert(fixture('plain.jpg'), jpegSeg(0xe1, cat(enc('Exif\0\0'), tiff)));

test('big-endian EXIF: orientation and capture date survive, other values go', () => {
  const tiff = buildTiff({ le: false, entries: [ascii('ifd0', 0x010f, 'BEMake'), ascii('ifd0', 0x013b, 'SentinelBeArtist'), short('ifd0', 0x0112, 8, false), ascii('exif', 0x9003, '2022:02:03 04:05:06'), ascii('exif', 0x9011, '-05:00')] });
  const src = withExif(tiff);
  assert.equal(M.analyzeMetadata(src).technical.orientation, 8);
  const r = M.applyOriginal(src, M.createPolicy('original'));
  assert.equal(r.ok, true);
  assert.equal(M.analyzeMetadata(r.bytes).technical.orientation, 8);
  assert.ok(has(r.bytes, '2022:02:03 04:05:06') && has(r.bytes, 'BEMake'));
  assert.equal(has(r.bytes, 'SentinelBeArtist'), false);
  assert.equal(has(r.bytes, '-05:00'), false);
  assert.equal(M.auditFile(r.bytes, M.createPolicy('original'), r.expect).pass, true);
});

test('EXIF thumbnail (IFD1) is removed or kept as a whole, and flagged when kept', () => {
  const thumb = cat(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0), enc('SentinelThumbPixels'), Uint8Array.of(0xff, 0xd9));
  const tiff = buildTiff({ le: true, entries: [ascii('ifd0', 0x010f, 'ThumbMake'), short('ifd0', 0x0112, 1, true)], thumbnail: thumb });
  const src = withExif(tiff);
  assert.equal(M.analyzeMetadata(src).categories.thumbnail.found, true);
  const removed = M.applyOriginal(src, M.createPolicy('original'));
  assert.equal(has(removed.bytes, 'SentinelThumbPixels'), false);
  assert.equal(M.analyzeMetadata(removed.bytes).categories.thumbnail.found, false);
  assert.equal(M.auditFile(removed.bytes, M.createPolicy('original'), removed.expect).pass, true);
  const policy = M.createPolicy('original', { remove: { thumbnail: false } });
  const kept = M.applyOriginal(src, policy);
  assert.ok(has(kept.bytes, 'SentinelThumbPixels'));
  assert.ok(kept.report.warnings.some((w) => w.code === 'thumbnail-kept-unscanned'));
  assert.equal(kept.report.items.find((i) => i.category === 'thumbnail').outcome, 'kept');
  // re-encode flow: thumbnail kept by policy rides along into the new EXIF
  const ks = M.extractKeepSet(src, M.createPolicy('general', { remove: { thumbnail: false } }));
  const out = M.insertKeepSet(fixture('plain.jpg'), ks.keepSet, M.createPolicy('general', { remove: { thumbnail: false } }));
  assert.ok(has(out.bytes, 'SentinelThumbPixels'));
});

test('oversized EXIF cannot be written into a JPEG segment and is reported, not truncated', () => {
  const big = { ifd: 'ifd0', tag: 0x8298, type: 2, count: 70001, data: cat(new Uint8Array(70000).fill(0x41), Uint8Array.of(0)) };
  const ks = { v: 1, sourceFormat: 'jpeg', exif: { le: true, entries: [big], thumbnail: null }, xmp: null, iptc: null, verbatim: [], failed: [], written: ['copyright'], removed: [], found: { copyright: true }, probes: [], warnings: [], special: [], timezone: false };
  const r = M.insertKeepSet(fixture('plain.jpg'), ks, M.createPolicy('general'));
  assert.equal(r.ok, true);
  assert.ok(r.report.preservationFailed.some((f) => f.reason === 'exif-too-large'));
  assert.deepEqual(r.bytes, fixture('plain.jpg'));
});
