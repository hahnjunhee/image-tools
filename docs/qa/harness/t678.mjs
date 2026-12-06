import { chromium, serve, fx, newPage, setPreset, setPrivacy, runAndWait, saveDownload, text } from './lib.mjs';
import fs from 'node:fs';
const ROOT = process.env.QA_ROOT;
const OUT = (process.env.QA_WORK||'.')+'/out678'; fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const { srv, url } = await serve(ROOT, 8804);
const browser = await chromium.launch();
const R = {};
try {
  // ---------- T6 original mode
  { const { page } = await newPage(browser, url); await setPreset(page, 3);
    for (const f of ['rich.jpg', 'rich.png', 'rich.webp', 'rich-ll.webp', 'alpha.png', 'motion.jpg', 'trail.jpg', 'corrupt.jpg', 'notimg.jpg']) {
      await page.locator('#files').setInputFiles(fx(f)); await runAndWait(page);
      const rec = { errors: await text(page, '#errors'), rep: await text(page, '#report'), it: await page.locator('#items li label').allInnerTexts(), summary: await page.locator('#items summary').allInnerTexts(), warn: await page.locator('#items details p').evaluateAll(ps => ps.map(p => p.textContent).filter(t => /경고|warn|c2pa|zero|special|rejected|제거|꼬리/i.test(t) && !/제거$/.test(t))).catch(() => []) };
      if (!(await page.locator('#save').isDisabled())) { const d = await saveDownload(page); fs.writeFileSync(`${OUT}/orig_${f}`, d.bytes); rec.saved = d.name + ' ' + d.bytes.length; }
      R['T6_' + f] = rec;
    }
    R.T6_runLabel = await page.locator('#run').innerText();
    R.T6_compressionHidden = await page.locator('#compression').isHidden(); R.T6_advancedHidden = await page.locator('#advanced').isHidden();
    R.T6_errs = page.errs; await page.context().close(); }
  // ---------- T7 audit block
  { const { page } = await newPage(browser, url); await setPreset(page, 0);
    await page.locator('#files').setInputFiles([fx('rich.jpg'), fx('m0.jpg')]); await runAndWait(page);
    const tamper = kind => page.evaluate(k => { if (!window.__o) window.__o = Blob.prototype.arrayBuffer; const o = window.__o; Blob.prototype.arrayBuffer = async function () { const b = new Uint8Array(await o.call(this)); if (!k || this.type !== 'image/jpeg') return b.buffer; if (k === 'trail') { const n = new Uint8Array(b.length + 12); n.set(b); n.set(new TextEncoder().encode('SentinelLeak'), b.length); return n.buffer; } if (k === 'exif') { const p = new TextEncoder().encode('Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x0f\0\x02\0\0\0\x0b\0\0\0\x1aSentinelMake\0'); const seg = new Uint8Array(4 + p.length); seg.set([0xff, 0xe1, (p.length + 2) >> 8, (p.length + 2) & 255]); seg.set(p, 4); const n = new Uint8Array(b.length + seg.length); n.set(b.subarray(0, 2)); n.set(seg, 2); n.set(b.subarray(2), 2 + seg.length); return n.buffer; } return b.buffer; }; }, kind);
    for (const k of ['trail', 'exif']) {
      await tamper(k); const t0 = Date.now(); let dl = null;
      try { dl = await Promise.race([page.waitForEvent('download', { timeout: 4000 }).then(() => 'DOWNLOADED'), (async () => { await page.locator('#save').click(); await new Promise(r => setTimeout(r, 4500)); return 'blocked'; })()]); } catch { dl = 'blocked'; }
      R['T7_' + k] = { result: dl, errors: await text(page, '#errors'), saveEnabledAfter: !(await page.locator('#save').isDisabled()) };
      await page.evaluate(() => { document.getElementById('errors').replaceChildren(); });
    }
    await tamper(null); const d = await saveDownload(page); R.T7_control_untampered_download = d.name + ' ' + d.bytes.length;
    R.T7_errs = page.errs; await page.context().close(); }
  // ---------- T8 webp fallback
  { const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true }); await ctx.addInitScript(() => { const o = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (cb, type, q) { return o.call(this, cb, type === 'image/webp' ? 'image/png' : type, q); }; });
    const page = await ctx.newPage(); page.errs = []; page.on('pageerror', e => page.errs.push(String(e))); page.on('dialog', d => d.accept()); await page.goto(url);
    await setPreset(page, 1);
    for (const [files, lim] of [[['rich.jpg', 'alpha.png'], null], [['m0.jpg'], 100]]) {
      if (lim) { await page.locator('input[name=mode][value=each]').evaluate(e => e.click()); await page.locator('#size').fill(String(lim)); }
      await page.locator('#files').setInputFiles(files.map(fx)); await runAndWait(page);
      const rec = { rep: await text(page, '#report'), it: await page.locator('#items li label').allInnerTexts(), errors: await text(page, '#errors'), policyText: await text(page, '#policy'), warn: await page.locator('#items details p').evaluateAll(ps => ps.map(p => p.textContent).filter(t => /WebP|JPG/.test(t))) };
      const d = await saveDownload(page); fs.writeFileSync(`${OUT}/fb_${files[0]}.zip`, d.bytes); rec.saved = d.name; R['T8_' + files[0] + '_' + lim] = rec;
    }
    R.T8_errs = page.errs; await ctx.close(); }
} catch (e) { R.CRASH = String(e).slice(0, 400); }
fs.writeFileSync(OUT + '/result.json', JSON.stringify(R, null, 1)); console.log(JSON.stringify(R, null, 1));
await browser.close(); srv.close();
