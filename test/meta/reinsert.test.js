import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../meta/index.js';
import { fixture, enc, cat, has, jpegSeg, jpegInsert, jpegAppend, pngChunk, pngInsertBeforeIdat, tiff, asciiEntry, shortEntry } from './helpers.js';

const targets = { jpeg: 'plain.jpg', png: 'plain.png', webp: 'plain.webp' };

function run(srcName, mode, target, options) {
  const policy = M.createPolicy(mode, options);
  const ks = M.extractKeepSet(fixture(srcName), policy);
  assert.equal(ks.ok, true);
  const out = M.insertKeepSet(fixture(targets[target]), ks.keepSet, policy);
  return { policy, ks, out };
}

test('re-encode flow: general mode keeps datetime/device/camera/copyright, drops the rest, no orientation', () => {
  for (const src of ['rich.jpg', 'rich.png', 'rich.webp']) {
    for (const target of ['jpeg', 'png', 'webp']) {
      const { policy, out } = run(src, 'general', target);
      assert.equal(out.ok, true, `${src}→${target}: ${JSON.stringify(out.report?.verificationFailed)}`);
      for (const v of ['2024:05:06 07:08:09', 'SentinelMakeCorp', 'SentinelModelX1', 'SentinelCopyright 2024']) assert.ok(has(out.bytes, v), `${src}→${target} ${v}`);
      for (const v of ['SentinelArtistName', 'SentinelBodySerial123', 'SentinelSoftware', 'SentinelDescriptionText', 'SentinelUserComment', 'SentinelMakerNoteBlob', '+09:00', 'SentinelOwnerName']) assert.equal(has(out.bytes, v), false, `${src}→${target} ${v}`);
      const a = M.analyzeMetadata(out.bytes);
      assert.equal(a.categories.location.found, false);
      assert.equal(a.technical.orientation, undefined, 'orientation must not be re-inserted');
      assert.equal(M.auditFile(out.bytes, policy, out.expect).pass, true);
      assert.equal(M.imageDataHash(out.bytes), M.imageDataHash(fixture(targets[target])), 'encoded pixels untouched');
      assert.deepEqual(out.report.removed.sort(), ['author', 'deviceId', 'descriptionTags', 'editHistory', 'location', 'makerNote', 'other'].filter((c) => out.report.items.find((i) => i.category === c).found).sort());
    }
  }
});

test('document mode keeps only the capture date; share mode adds nothing', () => {
  const d = run('rich.jpg', 'document', 'jpeg');
  assert.ok(has(d.out.bytes, '2024:05:06 07:08:09'));
  assert.equal(has(d.out.bytes, 'SentinelMakeCorp'), false);
  assert.equal(has(d.out.bytes, 'SentinelCopyright'), false);
  const s = run('rich.jpg', 'share', 'jpeg');
  assert.deepEqual(s.out.bytes, fixture('plain.jpg'));
  assert.equal(M.estimateOverhead(s.ks.keepSet, 'jpeg'), 0);
});

test('estimateOverhead matches the real growth (exact for JPEG/PNG, upper bound for WebP)', () => {
  for (const src of ['rich.jpg', 'rich.png', 'rich.webp']) {
    for (const target of ['jpeg', 'png', 'webp']) {
      const { ks, out } = run(src, 'general', target);
      const est = M.estimateOverhead(ks.keepSet, target);
      const actual = out.bytes.length - fixture(targets[target]).length;
      if (target === 'webp') assert.ok(est >= actual && est - actual <= 18, `${src}→${target} est ${est} actual ${actual}`);
      else assert.equal(est, actual, `${src}→${target}`);
      assert.equal(out.overheadBytes, actual);
    }
  }
});

test('metadata already present in the freshly encoded file is stripped', () => {
  const gps = tiff([asciiEntry(0x013b, 'SentinelEncoderArtist'), shortEntry(0x0112, 6)], [], [asciiEntry(1, 'S')]);
  const dirty = jpegInsert(fixture('plain.jpg'), jpegSeg(0xe1, cat(enc('Exif\0\0'), gps)), jpegSeg(0xfe, enc('SentinelEncoderComment')));
  const policy = M.createPolicy('share');
  const ks = M.extractKeepSet(fixture('plain.jpg'), policy);
  const r = M.insertKeepSet(dirty, ks.keepSet, policy);
  assert.equal(r.ok, true);
  assert.deepEqual(r.bytes, fixture('plain.jpg'));
});

test('cross-format and unsupported carriers are reported, never faked', () => {
  const png = pngInsertBeforeIdat(fixture('plain.png'), pngChunk('tEXt', cat(enc('Author'), Uint8Array.of(0), enc('SentinelPngAuthor'))));
  const policy = M.createPolicy('general', { remove: { author: false } });
  const ks = M.extractKeepSet(png, policy);
  const toPng = M.insertKeepSet(fixture('plain.png'), ks.keepSet, policy);
  assert.ok(has(toPng.bytes, 'SentinelPngAuthor'));
  const toJpeg = M.insertKeepSet(fixture('plain.jpg'), ks.keepSet, policy);
  assert.equal(toJpeg.ok, true);
  assert.equal(has(toJpeg.bytes, 'SentinelPngAuthor'), false);
  assert.ok(toJpeg.report.preservationFailed.some((f) => f.category === 'author' && f.reason === 'cross-format-unsupported'));
  assert.equal(toJpeg.report.items.find((i) => i.category === 'author').outcome, 'preservation-failed');
  // JPEG comment can ride along only into JPEG
  const jpg = jpegInsert(fixture('plain.jpg'), jpegSeg(0xfe, enc('SentinelCarriedComment')));
  const p2 = M.createPolicy('general', { remove: { other: false } });
  const k2 = M.extractKeepSet(jpg, p2);
  assert.ok(has(M.insertKeepSet(fixture('plain.jpg'), k2.keepSet, p2).bytes, 'SentinelCarriedComment'));
  assert.ok(M.insertKeepSet(fixture('plain.png'), k2.keepSet, p2).report.preservationFailed.length > 0);
});

test('keepSet survives structuredClone (worker transfer) and produces identical output', () => {
  const { policy, ks, out } = run('rich.jpg', 'general', 'jpeg');
  const clone = structuredClone(ks.keepSet);
  const again = M.insertKeepSet(fixture('plain.jpg'), clone, policy);
  assert.deepEqual(again.bytes, out.bytes);
});

test('unreadable source metadata: removal stays safe, kept categories are reported as lost', () => {
  const policy = M.createPolicy('general');
  const broken = fixture('rich.jpg').subarray(0, 300);
  const ks = M.extractKeepSet(broken, policy);
  assert.equal(ks.ok, true);
  assert.deepEqual(ks.keepSet.failed.map((f) => f.category).sort(), ['cameraSettings', 'copyright', 'datetime', 'device']);
  const out = M.insertKeepSet(fixture('plain.jpg'), ks.keepSet, policy);
  assert.equal(out.ok, true);
  assert.equal(out.report.preservationFailed.length, 4);
  assert.equal(M.extractKeepSet(enc('not an image at all'), policy).ok, false);
});

test('special source data is reported as dropped in the re-encode flow', () => {
  const seft = jpegAppend(fixture('plain.jpg'), cat(enc('SEFH'), enc('x'), enc('SEFT')));
  const ks = M.extractKeepSet(seft, M.createPolicy('general'));
  assert.equal(ks.ok, true);
  assert.ok(ks.keepSet.special.some((s) => s.kind === 'seft' && s.action === 'dropped'));
});

test('too-large and malformed keepSet are programming errors', () => {
  assert.throws(() => M.insertKeepSet(fixture('plain.jpg'), {}, M.createPolicy('general')));
  assert.throws(() => M.estimateOverhead({ v: 1 }, 'gif'));
});

test('source dimensions are available before decoding JPEG, PNG and WebP', () => {
  for (const name of ['plain.jpg', 'rich.jpg', 'plain.png', 'plain.webp', 'rich.webp', 'rich-lossy.webp']) {
    const source = M.extractKeepSet(fixture(name), M.createPolicy('share'));
    assert.equal(source.ok, true, name);
    assert.deepEqual([source.width, source.height], [48, 32], name);
  }
});
