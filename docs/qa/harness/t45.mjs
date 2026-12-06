import { chromium, serve, fx, newPage, setPreset, setPrivacy, runAndWait, saveDownload, text } from './lib.mjs';
import fs from 'node:fs';
const ROOT = process.env.QA_ROOT;
const OUT = (process.env.QA_WORK||'.')+'/out45'; fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const { srv, url } = await serve(ROOT, 8802);
const browser = await chromium.launch();
const { page } = await newPage(browser, url);
const R = {};
const items = () => page.locator('#items li label').allInnerTexts();
async function mode(m, size, unit = 'KB') { await page.locator(`input[name=mode][value=${m}]`).evaluate(e => e.click()); if (m !== 'auto') { await page.locator('#size').fill(String(size)); await page.locator('#unit').selectOption(unit); } }
const files = n => n.map(fx);
try {
// ---- T4a per-image 500KB, each preset
for (const p of [0, 1, 2]) {
  await setPreset(page, p); await mode('each', 500);
  await page.locator('#files').setInputFiles(files(['rich.jpg', 'big.jpg', 'm0.jpg']));
  await runAndWait(page);
  const rep = await text(page, '#report'); const it = await items();
  let sizes = [];
  if (!(await page.locator('#save').isDisabled())) {
    page.autoConfirm = true; const d = await saveDownload(page); fs.writeFileSync(`${OUT}/t4a_p${p}.zip`, d.bytes); sizes.push(d.name);
  }
  R[`T4a_preset${p}`] = { rep, it, saved: sizes, errors: await text(page, '#errors'), dialogs: page.dialogs.splice(0) };
}
// ---- T4b total 1MB over 4 images
for (const p of [0, 1]) {
  await setPreset(page, p); await mode('total', 1, 'MB');
  await page.locator('#files').setInputFiles(files(['m0.jpg', 'm1.jpg', 'm2.jpg', 'm3.jpg']));
  await runAndWait(page);
  const rep = await text(page, '#report'), it = await items(), sel = await text(page, '#selectedSummary');
  let saved = null; if (!(await page.locator('#save').isDisabled())) { const d = await saveDownload(page); fs.writeFileSync(`${OUT}/t4b_p${p}.zip`, d.bytes); saved = d.name; }
  R[`T4b_total1MB_preset${p}`] = { rep, it, sel, saved, dialogs: page.dialogs.splice(0), errors: await text(page, '#errors') };
}
// ---- T4c boundary: KB vs KiB: exact 500 KB = 500000 bytes
// ---- T5 over-limit candidate: tiny limit forces candidate
await setPreset(page, 0); await mode('each', 200);
await page.locator('#files').setInputFiles(files(['rich.jpg', 'noisy.jpg', 'm0.jpg']));
await runAndWait(page);
R.T5_initial = { rep: await text(page, '#report'), it: await items(), sel: await text(page, '#selectedSummary'), saveLabel: await page.locator('#save').innerText(), retryVisible: await page.locator('#retryPanel').isVisible() };
// partial save: exclude over-limit ones -> confirm dialog
page.autoConfirm = false; await page.locator('#save').click(); await page.waitForTimeout(300);
R.T5_save_dismissed = { dialogs: page.dialogs.splice(0) };
page.autoConfirm = true;
R.T5_pre = {save: await page.locator('#save').isDisabled()};
const d1 = await saveDownload(page); fs.writeFileSync(`${OUT}/t5_partial.bin`, d1.bytes); R.T5_partial_saved = { name: d1.name, size: d1.bytes.length, dialogs: page.dialogs.splice(0) };
// include over-limit
await page.locator('#includeOver').check();
R.T5_include = { it: await items(), sel: await text(page, '#selectedSummary'), save: await page.locator('#save').innerText() };
// retry the over-limit candidates only with method 'resize'
const before = await items();
await page.locator('#retryMethod').selectOption('auto'); await page.locator('#retry').click();
await page.waitForFunction(() => !document.querySelector('#run').disabled && !/처리 중/.test(document.querySelector('#report').textContent) && !document.querySelector('#retry').disabled);
R.T5_retry_auto = { before, after: await items(), rep: await text(page, '#report'), errors: await text(page, '#errors'), sel: await text(page, '#selectedSummary') };
// ZIP save after retry
page.autoConfirm = true; const d2 = await saveDownload(page); fs.writeFileSync(`${OUT}/t5_after_retry.zip`, d2.bytes); R.T5_zip = { name: d2.name, size: d2.bytes.length, dialogs: page.dialogs.splice(0) };
} catch (e) { R.CRASH = String(e).slice(0, 300); }
R.pageerrors = page.errs;
fs.writeFileSync(OUT + '/result.json', JSON.stringify(R, null, 1));
console.log(JSON.stringify(R, null, 1));
await browser.close(); srv.close();
