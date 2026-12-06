import { chromium, serve, fx, newPage, setPreset, setPrivacy, getPrivacy, runAndWait, saveDownload, text } from './lib.mjs';
import fs from 'node:fs';
const ROOT = process.env.QA_ROOT;
const OUT = (process.env.QA_WORK||'.')+'/out3'; fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const { srv, url } = await serve(ROOT, 8801);
const browser = await chromium.launch();
const { page } = await newPage(browser, url);
const DEF = [[1,0,0,1,0,1,0,1,1,1,1,1],[1,1,1,1,1,1,1,1,1,1,1,1],[1,0,1,1,1,1,1,1,1,1,1,1],[1,0,0,1,0,1,0,1,1,1,1,0]];
const manifest = [];
const uiDefaults = [];
for (let p = 0; p < 4; p++) { await setPreset(page, p); uiDefaults.push(await getPrivacy(page)); }
fs.writeFileSync(OUT + '/ui-defaults.json', JSON.stringify(uiDefaults));
async function one(p, vals, file, tag) {
  await setPreset(page, p); await setPrivacy(page, vals);
  await page.locator('#files').setInputFiles(fx(file));
  await runAndWait(page);
  const errors = await text(page, '#errors');
  const rep = await page.locator('#items summary').allInnerTexts().catch(() => []);
  const detail = await page.locator('#items details p').allInnerTexts().catch(() => []);
  let rec = { p, tag, file, vals, errors, rep: rep.join('|'), detail };
  if (!(await page.locator('#save').isDisabled())) { const d = await saveDownload(page); rec.out = `${tag}.bin`; rec.name = d.name; fs.writeFileSync(`${OUT}/${rec.out}`, d.bytes); }
  manifest.push(rec);
}
for (let p = 0; p < 4; p++) {
  await one(p, DEF[p], 'rich.jpg', `p${p}_base`);
  for (let f = 0; f < 12; f++) { const v = DEF[p].slice(); v[f] = v[f] ? 0 : 1; await one(p, v, 'rich.jpg', `p${p}_flip${f}`); }
  await one(p, Array(12).fill(1), 'rich.jpg', `p${p}_all`); await one(p, Array(12).fill(0), 'rich.jpg', `p${p}_none`);
  for (const f of ['rich.png', 'rich.webp', 'rich-ll.webp']) await one(p, DEF[p], f, `p${p}_base_${f.replace(/\W/g, '')}`);
}
fs.writeFileSync(OUT + '/manifest.json', JSON.stringify(manifest, null, 1));
console.log('runs', manifest.length, 'pageerrors', page.errs);
await browser.close(); srv.close();
