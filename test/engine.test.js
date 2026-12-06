import test from 'node:test';
import assert from 'node:assert/strict';
import { planImageResize } from '../engine.js';
import { zip } from '../zip.js';

// Reuses the existing my-claude ratio and no-upscale test cases.
test('preserves aspect ratio without upscaling', () => {
  assert.deepEqual(planImageResize(4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(planImageResize(3000, 6000), { width: 800, height: 1600 });
  assert.deepEqual(planImageResize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(planImageResize(1, 6000, 64), { width: 1, height: 64 });
});

test('writes ZIP directory and CRC for UTF-8 filename', async () => {
  const archive = await zip([{ blob: new Blob(['123456789']), name: '여행.jpg' }]);
  const bytes = await archive.arrayBuffer();
  const view = new DataView(bytes);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(14, true), 0xcbf43926);
  assert.equal(view.getUint16(6, true), 0x800);
  const offset = view.getUint32(bytes.byteLength - 6, true);
  assert.equal(view.getUint32(offset, true), 0x02014b50);
  assert.equal(new TextDecoder().decode(bytes.slice(offset + 46, -22)), '여행.jpg');
});
