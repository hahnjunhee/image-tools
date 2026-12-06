import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTiff, buildTiff, classifyEntry } from '../../meta/exif.js';
import { tiff, asciiEntry, shortEntry, le32, cat, enc, fixture } from './helpers.js';

test('parses IFD0, Exif IFD and GPS IFD and classifies tags', () => {
  const t = parseTiff(tiff([asciiEntry(0x010f, 'MakeX'), shortEntry(0x0112, 6)], [asciiEntry(0x9003, '2024:01:02 03:04:05')], [asciiEntry(1, 'N')]));
  assert.equal(t.ok, true);
  assert.equal(t.malformed, false);
  const byTag = Object.fromEntries(t.entries.filter((e) => !e.pointer).map((e) => [`${e.ifd}:${e.tag}`, classifyEntry(e)]));
  assert.equal(byTag['ifd0:271'].category, 'device');
  assert.equal(byTag['ifd0:274'].category, null);
  assert.equal(byTag['exif:36867'].category, 'datetime');
  assert.equal(byTag['gps:1'].category, 'location');
});

test('self-referencing IFD chain is detected and does not loop', () => {
  // IFD0 whose next-IFD pointer points at itself.
  const buf = cat(enc('II'), Uint8Array.of(42, 0), le32(8), Uint8Array.of(0, 0), le32(8));
  const t = parseTiff(buf);
  assert.equal(t.malformed, true);
  assert.ok(t.errors.includes('ifd-loop'));
});

test('out-of-range offsets, bad types and absurd counts are flagged, not thrown', () => {
  const bad = tiff([asciiEntry(0x010f, 'LongerValueThan4')]);
  const cut = bad.subarray(0, bad.length - 8); // value area truncated
  assert.equal(parseTiff(cut).malformed, true);
  assert.equal(parseTiff(Uint8Array.of(1, 2, 3)).ok, false);
  assert.equal(parseTiff(cat(enc('XX'), Uint8Array.of(0, 42), le32(8))).ok, false);
});

test('writer round-trips selected entries and regenerates pointers', () => {
  const src = parseTiff(tiff([asciiEntry(0x010f, 'MakeX'), asciiEntry(0x013b, 'Artist')], [asciiEntry(0x9003, '2024:01:02 03:04:05')], [asciiEntry(1, 'N')]));
  const keep = src.entries.filter((e) => !e.pointer && (e.tag === 0x010f || e.tag === 0x9003));
  const out = buildTiff({ le: true, entries: keep });
  const back = parseTiff(out);
  assert.equal(back.malformed, false);
  assert.deepEqual(back.entries.filter((e) => !e.pointer).map((e) => `${e.ifd}:${e.tag}`).sort(), ['exif:36867', 'ifd0:271']);
  assert.ok(!Buffer.from(out).includes('Artist'));
});

test('thumbnail IFD1 is regenerated with a valid JPEG pointer', () => {
  const t = parseTiff(buildTiff({ le: true, entries: [], thumbnail: Uint8Array.of(0xff, 0xd8, 0xff, 0xd9) }));
  assert.equal(t.malformed, false);
  assert.deepEqual([...t.thumbnail], [0xff, 0xd8, 0xff, 0xd9]);
});

test('Pillow-written fixture parses without structural errors', () => {
  const jpg = fixture('rich.jpg');
  const start = Buffer.from(jpg).indexOf('Exif\0\0') + 6;
  const t = parseTiff(jpg.subarray(start));
  assert.equal(t.malformed, false, t.errors.join());
  const cats = new Set(t.entries.filter((e) => !e.pointer).map((e) => classifyEntry(e).category));
  for (const c of ['location', 'datetime', 'device', 'deviceId', 'cameraSettings', 'author', 'copyright', 'editHistory', 'descriptionTags', 'makerNote']) assert.ok(cats.has(c), c);
});
