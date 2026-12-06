import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../meta/index.js';
import { fixture, enc, cat, has, jpegSeg, jpegInsert, jpegAppend, xmpPacket, xmpSegment, iim, photoshopSegment, tiff, asciiEntry, shortEntry, be16 } from './helpers.js';

const S = {
  location: ['SentinelGpsCity', 'SentinelXmpGpsLat'],
  datetime: ['2024:05:06 07:08:09'],
  device: ['SentinelMakeCorp', 'SentinelModelX1', 'SentinelXmpMake'],
  deviceId: ['SentinelBodySerial123', 'SentinelXmpSerial'],
  author: ['SentinelArtistName', 'SentinelXmpCreator', 'SentinelByline'],
  copyright: ['SentinelCopyright 2024', 'SentinelIptcCopyright'],
  editHistory: ['SentinelSoftware 9.9', 'SentinelXmpHistory'],
  descriptionTags: ['SentinelDescriptionText', 'SentinelIptcCaption'],
  other: ['SentinelJpegComment', 'SentinelUnknownApp'],
};

function sentinelJpeg() {
  const exif = tiff(
    [asciiEntry(0x010f, 'SentinelMakeCorp'), asciiEntry(0x0110, 'SentinelModelX1'), asciiEntry(0x0131, 'SentinelSoftware 9.9'), asciiEntry(0x013b, 'SentinelArtistName'),
      asciiEntry(0x8298, 'SentinelCopyright 2024'), asciiEntry(0x010e, 'SentinelDescriptionText'), shortEntry(0x0112, 6)],
    [asciiEntry(0x9003, '2024:05:06 07:08:09'), asciiEntry(0x9011, '+09:00'), asciiEntry(0xa431, 'SentinelBodySerial123')],
    [asciiEntry(1, 'N')],
  );
  const xmp = xmpPacket('<dc:creator><rdf:Seq><rdf:li>SentinelXmpCreator</rdf:li></rdf:Seq></dc:creator>', 'exif:GPSLatitude="SentinelXmpGpsLat" xmpMM:DocumentID="SentinelXmpHistory" aux:SerialNumber="SentinelXmpSerial" tiff:Make="SentinelXmpMake"');
  const ps = photoshopSegment([[0x0404, iim([[2, 0, Uint8Array.of(0, 4)], [2, 80, 'SentinelByline'], [2, 90, 'SentinelGpsCity'], [2, 116, 'SentinelIptcCopyright'], [2, 120, 'SentinelIptcCaption'], [2, 55, '20240506']])]]);
  const icc = jpegSeg(0xe2, cat(enc('ICC_PROFILE\0'), Uint8Array.of(1, 1), enc('IccProfileBodyBytes-0123456789')));
  return jpegInsert(fixture('plain.jpg'),
    jpegSeg(0xe1, cat(enc('Exif\0\0'), exif)), xmpSegment(xmp), ps, icc,
    jpegSeg(0xfe, enc('SentinelJpegComment')), jpegSeg(0xe5, enc('VendorX\0SentinelUnknownApp')));
}
const allKeep = () => M.createPolicy('original', { remove: Object.fromEntries(M.CATEGORIES.map((c) => [c, false])) });
const allRemove = () => M.createPolicy('original', { preset: 'full' });
const sentinels = Object.values(S).flat();

test('analysis finds every category in the crafted file', () => {
  const a = M.analyzeMetadata(sentinelJpeg());
  assert.equal(a.ok, true);
  for (const c of ['location', 'datetime', 'device', 'deviceId', 'author', 'copyright', 'editHistory', 'descriptionTags', 'other']) assert.equal(a.categories[c].found, true, c);
  assert.equal(a.technical.orientation, 6);
  assert.equal(a.technical.icc, true);
  assert.equal(a.hasTimezone, true);
});

test('full removal: no sentinel survives, image data / ICC / orientation preserved, audit passes', () => {
  const src = sentinelJpeg();
  const r = M.applyOriginal(src, allRemove());
  assert.equal(r.ok, true, JSON.stringify(r.report?.verificationFailed));
  for (const s of sentinels) assert.equal(has(r.bytes, s), false, s);
  assert.equal(M.imageDataHash(r.bytes), M.imageDataHash(src));
  assert.ok(has(r.bytes, 'IccProfileBodyBytes'));
  assert.equal(M.analyzeMetadata(r.bytes).technical.orientation, 6);
  const audit = M.auditFile(r.bytes, allRemove(), r.expect);
  assert.equal(audit.pass, true);
  assert.ok(audit.probesChecked > 0);
  assert.deepEqual(r.report.kept, []);
  assert.ok(r.report.technicalKept.includes('orientation') && r.report.technicalKept.includes('icc'));
});

test('keeping exactly one category keeps its values and nothing else', () => {
  const src = sentinelJpeg();
  const expectKept = { datetime: ['2024:05:06 07:08:09'], device: ['SentinelMakeCorp', 'SentinelModelX1', 'SentinelXmpMake'], deviceId: ['SentinelBodySerial123'], author: ['SentinelArtistName', 'SentinelByline'], copyright: ['SentinelCopyright 2024', 'SentinelIptcCopyright'], editHistory: ['SentinelSoftware 9.9'], descriptionTags: ['SentinelDescriptionText', 'SentinelIptcCaption'], other: ['SentinelJpegComment', 'SentinelUnknownApp'], location: ['SentinelGpsCity'] };
  for (const [cat_, values] of Object.entries(expectKept)) {
    const policy = M.createPolicy('original', { preset: 'full', remove: { [cat_]: false } });
    const r = M.applyOriginal(src, policy);
    assert.equal(r.ok, true, cat_);
    for (const v of values) assert.equal(has(r.bytes, v), true, `${cat_} should keep ${v}`);
    for (const [other, vals] of Object.entries(S)) if (other !== cat_) for (const v of vals) if (!values.includes(v)) assert.equal(has(r.bytes, v), false, `${cat_} kept → ${v} must be gone`);
    assert.equal(M.auditFile(r.bytes, policy, r.expect).pass, true, cat_);
    assert.equal(r.report.items.find((i) => i.category === cat_).outcome === 'kept' || r.report.items.find((i) => i.category === cat_).outcome === 'preservation-failed', true, cat_);
  }
});

test('XMP-only values that cannot be rebuilt safely are reported, never copied through', () => {
  const policy = M.createPolicy('original', { preset: 'full', remove: { author: false, deviceId: false, location: false, editHistory: false } });
  const r = M.applyOriginal(sentinelJpeg(), policy);
  assert.equal(r.ok, true);
  for (const v of ['SentinelXmpCreator', 'SentinelXmpSerial', 'SentinelXmpGpsLat', 'SentinelXmpHistory']) assert.equal(has(r.bytes, v), false, v);
  const reasons = r.report.preservationFailed.map((f) => f.reason);
  assert.ok(reasons.includes('xmp-unsupported-property'));
  assert.equal(r.status, 'ok-with-warnings');
});

test('MakerNote kept but file must be rebuilt → reported as failed, not silently broken', () => {
  const src = fixture('rich.jpg');
  const policy = M.createPolicy('original', { preset: 'full', remove: { makerNote: false, datetime: false } });
  const r = M.applyOriginal(src, policy);
  assert.equal(r.ok, true);
  assert.ok(r.report.preservationFailed.some((f) => f.category === 'makerNote' && f.reason === 'makernote-offsets'));
  assert.equal(has(r.bytes, 'SentinelMakerNoteBlob'), false);
});

test('policy that removes nothing leaves a file without time zone byte-identical', () => {
  const src = fixture('plain.jpg');
  const r = M.applyOriginal(src, allKeep());
  assert.equal(r.ok, true);
  assert.deepEqual(r.bytes, src);
  const rich = jpegInsert(src, jpegSeg(0xfe, enc('hello world comment')));
  const r2 = M.applyOriginal(rich, allKeep());
  assert.deepEqual(r2.bytes, rich);
});

test('time zone is always removed, DateTimeOriginal stays', () => {
  const src = sentinelJpeg();
  const policy = M.createPolicy('original', { preset: 'full', remove: { datetime: false } });
  const r = M.applyOriginal(src, policy);
  assert.ok(has(r.bytes, '2024:05:06 07:08:09'));
  assert.equal(has(r.bytes, '+09:00'), false);
  assert.ok(r.report.warnings.some((w) => w.code === 'timezone-removed'));
});

test('JFIF thumbnail and EXIF thumbnail follow the thumbnail setting', () => {
  const base = fixture('plain.jpg');
  // JFIF header with a 2x2 thumbnail
  const jfif = jpegSeg(0xe0, cat(enc('JFIF\0'), Uint8Array.of(1, 1, 0), be16(1), be16(1), Uint8Array.of(3, 5), cat(enc('THUMBNAILBYTES'), new Uint8Array(31))));
  const withThumb = cat(base.subarray(0, 2), jfif, base.subarray(base.indexOf(0xdb)  - 1));
  const src = M.analyzeMetadata(withThumb);
  assert.equal(src.categories.thumbnail.found, true);
  const removed = M.applyOriginal(withThumb, M.createPolicy('original'));
  assert.equal(has(removed.bytes, 'THUMBNAILBYTES'), false);
  assert.equal(M.analyzeMetadata(removed.bytes).categories.thumbnail.found, false);
  const keptRes = M.applyOriginal(withThumb, M.createPolicy('original', { remove: { thumbnail: false } }));
  assert.ok(has(keptRes.bytes, 'THUMBNAILBYTES'));
});

test('corrupt and unsupported input is refused safely', () => {
  const src = sentinelJpeg();
  const policy = allRemove();
  assert.equal(M.applyOriginal(src.subarray(0, 40), policy).ok, false);
  assert.equal(M.applyOriginal(src.subarray(0, src.length - 3), policy).status, 'corrupt');
  assert.equal(M.applyOriginal(enc('GIF89a...........'), policy).status, 'unsupported');
  assert.equal(M.applyOriginal(new Uint8Array(0), policy).ok, false);
  const badLen = Uint8Array.from(src); badLen[4] = 0xff; badLen[5] = 0xff;
  assert.equal(M.applyOriginal(badLen, policy).ok, false);
  assert.throws(() => M.applyOriginal(src, { remove: {} }));
});

test('special data: SEFT, motion photo, unknown trailer and MPF are rejected by default', () => {
  const base = fixture('plain.jpg');
  const seft = jpegAppend(base, cat(enc('SEFH'), enc('Document_Scan_Info'), enc('SEFT')));
  const motion = jpegAppend(base, cat(Uint8Array.of(0, 0, 0, 24), enc('ftypmp42'), new Uint8Array(30)));
  const junk = jpegAppend(base, enc('some unknown trailing payload'));
  for (const [file, kind] of [[seft, 'seft'], [motion, 'motion-photo'], [junk, 'unknown-trailer']]) {
    const r = M.applyOriginal(file, M.createPolicy('original'));
    assert.equal(r.ok, false, kind);
    assert.equal(r.status, 'special');
    assert.equal(r.code, `special-${kind}`);
    assert.equal(r.blockSave, true);
    const ok = M.applyOriginal(file, M.createPolicy('original', { trailer: 'strip' }));
    assert.equal(ok.ok, true, kind);
    assert.deepEqual(ok.bytes, base);
    assert.ok(ok.report.special.some((s) => s.kind === kind && s.action === 'stripped'));
    assert.equal(M.imageDataHash(ok.bytes), M.imageDataHash(base));
  }
  const mpfSeg = jpegSeg(0xe2, cat(enc('MPF\0'), new Uint8Array(20)));
  const mpf = jpegAppend(jpegInsert(base, mpfSeg), cat(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)));
  const r = M.applyOriginal(mpf, M.createPolicy('original', { trailer: 'strip' }));
  assert.equal(r.ok, false);
  assert.equal(r.status, 'special');
});

test('zero padding after EOI is dropped with a warning', () => {
  const r = M.applyOriginal(jpegAppend(fixture('plain.jpg'), new Uint8Array(16)), M.createPolicy('original'));
  assert.equal(r.ok, true);
  assert.deepEqual(r.bytes, fixture('plain.jpg'));
  assert.ok(r.report.warnings.some((w) => w.code === 'zero-padding-removed'));
});

test('malformed EXIF with a loop is handled without hanging or leaking', () => {
  const loop = cat(enc('II'), Uint8Array.of(42, 0, 8, 0, 0, 0), Uint8Array.of(1, 0), Uint8Array.of(0x0f, 0x01, 2, 0, 20, 0, 0, 0, 26, 0, 0, 0), Uint8Array.of(8, 0, 0, 0), enc('LoopSentinelMake\0'));
  const src = jpegInsert(fixture('plain.jpg'), jpegSeg(0xe1, cat(enc('Exif\0\0'), loop)));
  const r = M.applyOriginal(src, allRemove());
  assert.equal(r.ok, true);
  assert.equal(has(r.bytes, 'LoopSentinelMake'), false);
});

test('second EXIF/XMP segments are dropped, never kept as duplicates', () => {
  const exif = tiff([asciiEntry(0x013b, 'SentinelArtistName')]);
  const dup = jpegSeg(0xe1, cat(enc('Exif\0\0'), exif));
  const src = jpegInsert(fixture('plain.jpg'), dup, dup);
  const r = M.applyOriginal(src, allRemove());
  assert.equal(r.ok, true);
  assert.equal(has(r.bytes, 'SentinelArtistName'), false);
});

test('C2PA stays only when the file is otherwise unmodified', () => {
  const jumbf = jpegSeg(0xeb, cat(enc('JP\0\0\0\0\0\0'), enc('jumb'), enc('c2pa-manifest-SentinelC2pa')));
  const src = jpegInsert(fixture('plain.jpg'), jumbf);
  const keepAll = M.applyOriginal(src, allKeep());
  assert.deepEqual(keepAll.bytes, src);
  assert.ok(keepAll.report.warnings.some((w) => w.code === 'c2pa-kept-unmodified'));
  // another change (a removed comment) invalidates the signature → removed with a warning
  const withComment = jpegInsert(src, jpegSeg(0xfe, enc('some comment text')));
  const p = M.createPolicy('original', { remove: Object.fromEntries(M.CATEGORIES.map((c) => [c, c === 'other'])) });
  const r = M.applyOriginal(withComment, p);
  assert.equal(has(r.bytes, 'SentinelC2pa'), false);
  assert.ok(r.report.warnings.some((w) => w.code === 'c2pa-invalidated'));
  // default original policy removes edit history → C2PA removed
  const d = M.applyOriginal(src, M.createPolicy('original'));
  assert.equal(has(d.bytes, 'SentinelC2pa'), false);
});
