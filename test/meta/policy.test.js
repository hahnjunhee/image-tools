import test from 'node:test';
import assert from 'node:assert/strict';
import { createPolicy, removedCount, CATEGORIES, ORIGINAL_PRESETS } from '../../meta/index.js';

const kept = (p) => CATEGORIES.filter((c) => !p.remove[c]);

test('remove counts follow plan v1.2 (8 / 12 / 11 / 7)', () => {
  assert.equal(removedCount(createPolicy('general')), 8);
  assert.equal(removedCount(createPolicy('share')), 12);
  assert.equal(removedCount(createPolicy('document')), 11);
  assert.equal(removedCount(createPolicy('original')), 7);
});

test('per-mode defaults keep the documented categories', () => {
  assert.deepEqual(kept(createPolicy('general')), ['datetime', 'device', 'cameraSettings', 'copyright']);
  assert.deepEqual(kept(createPolicy('share')), []);
  assert.deepEqual(kept(createPolicy('document')), ['datetime']);
  assert.deepEqual(kept(createPolicy('original')), ['datetime', 'device', 'cameraSettings', 'copyright', 'other']);
});

test('original presets remove 7 / 10 / 12', () => {
  assert.equal(removedCount(createPolicy('original', { preset: 'basic' })), 7);
  assert.equal(removedCount(createPolicy('original', { preset: 'enhanced' })), 10);
  assert.equal(removedCount(createPolicy('original', { preset: 'full' })), 12);
  assert.deepEqual(ORIGINAL_PRESETS.enhanced.filter((c) => !ORIGINAL_PRESETS.basic.includes(c)).sort(), ['datetime', 'device', 'other']);
});

test('per-category overrides are independent per policy object', () => {
  const a = createPolicy('document', { remove: { datetime: true } });
  const b = createPolicy('document');
  assert.equal(a.remove.datetime, true);
  assert.equal(b.remove.datetime, false);
  assert.equal(createPolicy('general', { remove: { location: false } }).remove.location, false);
});

test('invalid input is rejected instead of silently keeping data', () => {
  assert.throws(() => createPolicy('nope'));
  assert.throws(() => createPolicy('general', { preset: 'basic' }));
  assert.throws(() => createPolicy('original', { preset: 'x' }));
  assert.throws(() => createPolicy('original', { remove: { bogus: true } }));
});
