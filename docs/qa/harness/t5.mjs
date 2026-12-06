import { chromium, serve, fx, newPage, setPreset, setPrivacy, runAndWait, saveDownload, text } from './lib.mjs';
import fs from 'node:fs';
const ROOT = process.env.QA_ROOT;
const OUT = (process.env.QA_WORK||'.')+'/out5'; fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const { srv, url } = await serve(ROOT, 8803);
const browser = await chromium.launch();
const { page } = await newPage(browser, url);
const R = {};
const items = () => page.locator('#items li label').allInnerTexts();
async function mode(m, size, unit = 'KB') { await page.locator(`input[name=mode][value=${m}]`).evaluate(e => e.click()); if (m !== 'auto') { await page.locator('#size').fill(String(size)); await page.locator('#unit').selectOption(unit); } }
const files = n => n.map(fx);
try {

await setPreset(page, 0); await mode('each', 90);
await page.locator('#files').setInputFiles(files(['alpha.png', 'noisy.jpg', 'm0.jpg', 'rich.jpg']));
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
