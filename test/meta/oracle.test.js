import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as M from '../../meta/index.js';
import { fixture } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const probe = spawnSync('python3', ['-c', 'import PIL; print(PIL.__version__)'], { encoding: 'utf8' });
const available = probe.status === 0;

test('independent oracle (Pillow / ImageMagick) agrees with the engine', { skip: available ? false : 'python3 + Pillow not available' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meta-oracle-'));
  const manifest = [];
  const jobs = [
    ['rich.jpg', 'original'], ['rich.jpg', 'document'], ['rich.jpg', 'share'], ['rich.png', 'original'], ['rich.png', 'share'],
    ['rich.webp', 'original'], ['rich.webp', 'share'], ['rich-lossy.webp', 'original'], ['plain.jpg', 'original'], ['grey16.png', 'original'], ['palette.png', 'original'],
  ];
  for (const [name, mode] of jobs) {
    const policy = M.createPolicy(mode);
    const res = M.applyOriginal(fixture(name), policy);
    assert.equal(res.ok, true, `${name} ${mode}`);
    const base = `${name}.${mode}`;
    const srcPath = path.join(here, 'fixtures', name);
    const outPath = path.join(tmp, base + path.extname(name));
    fs.writeFileSync(outPath, res.bytes);
    const rich = name.startsWith('rich');
    const absent = ['0x010e', '0x013b', '0x0131'];
    manifest.push({
      name: base, src: srcPath, out: outPath, lossless: true, no_gps: rich, icc_same: true, absent: rich ? absent : [],
      present: rich && !policy.remove.datetime ? { '0x0112': null } : {}, absent_text: rich ? ['SentinelArtistName', 'SentinelBodySerial123'] : [],
    });
    if (rich && !policy.remove.datetime) manifest.at(-1).present['0x' + (0x8769 * 65536 + 0x9003).toString(16)] = '2024:05:06 07:08:09';
    if (rich && !policy.remove.device) manifest.at(-1).present['0x010f'] = 'SentinelMakeCorp';
  }
  const file = path.join(tmp, 'manifest.json');
  fs.writeFileSync(file, JSON.stringify(manifest));
  const run = spawnSync('python3', ['-I', path.join(here, 'oracle.py'), file], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const results = JSON.parse(run.stdout);
  for (const r of results) assert.deepEqual(r.errors, [], r.name);
  assert.equal(results.length, jobs.length);
});
