import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../meta/index.js';
import { fixture, has } from './helpers.js';

// Small deterministic PRNG so failures are reproducible.
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const names = ['rich.jpg', 'rich.png', 'rich.webp', 'rich-lossy.webp', 'plain.jpg', 'palette.png'];
const sentinels = ['SentinelMakeCorp', 'SentinelArtistName', 'SentinelBodySerial123', 'SentinelSoftware', 'SentinelDescriptionText', 'SentinelOwnerName', 'SentinelJpegComment'];

test('mutated and truncated inputs never throw and never produce an unverified "ok" result', () => {
  const rand = rng(20240607);
  let ok = 0, refused = 0;
  for (const name of names) {
    const src = fixture(name);
    for (let i = 0; i < 400; i++) {
      const b = Uint8Array.from(src);
      const kind = i % 4;
      let input = b;
      if (kind === 0) { const n = 1 + Math.floor(rand() * 4); for (let k = 0; k < n; k++) b[Math.floor(rand() * b.length)] = Math.floor(rand() * 256); }
      else if (kind === 1) input = b.subarray(0, Math.floor(rand() * b.length));
      else if (kind === 2) { const at = Math.floor(rand() * b.length); b.fill(0xff, at, Math.min(b.length, at + 1 + Math.floor(rand() * 8))); }
      else { const at = Math.floor(rand() * b.length); const len = Math.floor(rand() * 32); input = Uint8Array.from([...b.subarray(0, at), ...b.subarray(Math.min(b.length, at + len))]); }
      for (const mode of ['original', 'share', 'general']) {
        const policy = M.createPolicy(mode, mode === 'original' ? { preset: 'full' } : {});
        let r;
        assert.doesNotThrow(() => { r = M.applyOriginal(input, policy); }, `${name}#${i} ${mode}`);
        if (r.ok) {
          ok++;
          assert.equal(M.auditFile(r.bytes, policy, r.expect).pass, true, `${name}#${i} ${mode}`);
          if (mode !== 'general') for (const s of sentinels) assert.equal(has(r.bytes, s), false, `${name}#${i} ${mode} leaked ${s}`);
        } else { refused++; assert.equal(r.blockSave, true); }
        assert.doesNotThrow(() => M.analyzeMetadata(input));
        assert.doesNotThrow(() => M.extractKeepSet(input, policy));
        assert.doesNotThrow(() => M.auditFile(input, policy));
      }
    }
  }
  assert.ok(ok > 0 && refused > 0, `ok=${ok} refused=${refused}`);
});

test('re-encode flow is also safe on mutated sources', () => {
  const rand = rng(99);
  const target = fixture('plain.jpg');
  for (const name of ['rich.jpg', 'rich.png', 'rich.webp']) {
    const src = fixture(name);
    for (let i = 0; i < 200; i++) {
      const b = Uint8Array.from(src);
      for (let k = 0; k < 3; k++) b[Math.floor(rand() * b.length)] = Math.floor(rand() * 256);
      const policy = M.createPolicy('general');
      const ks = M.extractKeepSet(b, policy);
      if (!ks.ok) continue;
      const out = M.insertKeepSet(target, ks.keepSet, policy);
      if (out.ok) {
        assert.equal(M.auditFile(out.bytes, policy, out.expect).pass, true);
        // Tag IDs are trusted: a tampered file that relabels a value as a kept tag is outside the guarantee (see docs).
      } else assert.equal(out.blockSave, true);
    }
  }
});
