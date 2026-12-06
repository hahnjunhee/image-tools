import { chromium, serve, fx, newPage, setPreset, runAndWait, saveDownload, text } from './lib.mjs';
import fs from 'node:fs';
const S = process.env.QA_SCRATCH + '/';
const root = { dir: S + 'qanew' };
const { srv, url } = await serve(root, 8805);
const browser = await chromium.launch();
const R = {};
const state = page => page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); return { controller: !!navigator.serviceWorker.controller, active: reg?.active?.state, waiting: reg?.waiting?.state, installing: reg?.installing?.state, caches: await caches.keys(), presets: document.querySelectorAll('#presets input').length, title: document.querySelector('header p')?.textContent }; });
try {
  // ---- A: first load, cache contents, offline run
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true });
  const page = await ctx.newPage(); page.errs = []; page.on('pageerror', e => page.errs.push(String(e))); page.on('dialog', d => d.accept());
  await page.goto(url); await page.waitForFunction(() => navigator.serviceWorker.controller || false, null, { timeout: 15000 }).catch(() => {});
  await page.reload(); await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  R.A_state = await state(page);
  R.A_cachedUrls = await page.evaluate(async () => { const k = (await caches.keys())[0]; return (await (await caches.open(k)).keys()).map(r => new URL(r.url).pathname); });
  const cdp = await ctx.newCDPSession(page); R.A_installability = await cdp.send('Page.getInstallabilityErrors');
  await ctx.setOffline(true);
  await page.reload(); await page.waitForSelector('#presets');
  R.A_offline_reload = { title: await text(page, 'h1'), presets: await page.locator('#presets input').count() };
  await setPreset(page, 0); await page.locator('#files').setInputFiles(fx('rich.jpg')); await runAndWait(page);
  R.A_offline_compress = { rep: await text(page, '#report'), errors: await text(page, '#errors') };
  const d = await saveDownload(page); R.A_offline_save = d.name + ' ' + d.bytes.length;
  // offline original-mode via fresh navigation to a deep URL
  await page.goto(url + 'index.html'); R.A_offline_indexhtml = await page.locator('h1').innerText();
  await page.goto(url + '?utm=1'); R.A_offline_query = await page.locator('h1').innerText().catch(e => 'FAIL ' + String(e).slice(0, 60));
  R.A_errs = page.errs; await ctx.setOffline(false);
  // ---- B: update dev3 -> dev4 (single tab)
  let sw = fs.readFileSync(S + 'qanew/sw.js', 'utf8'); fs.writeFileSync(S + 'qanew/sw.js', sw.replace('v1.1.0-dev3', 'v1.1.0-dev4'));
  fs.writeFileSync(S + 'qanew/index.html', fs.readFileSync(S + 'qanew/index.html', 'utf8').replace('v1.1 개발판', 'v1.1 개발판 NEW'));
  await page.goto(url); await page.waitForTimeout(1500);
  R.B_afterReload_sameTab = { ...(await state(page)), hdr: await page.locator('header p').innerText() };
  await page.reload(); await page.waitForTimeout(1500);
  R.B_afterSecondReload = { ...(await state(page)), hdr: await page.locator('header p').innerText() };
  // new tab while old tab open
  const p2 = await ctx.newPage(); await p2.goto(url); await p2.waitForTimeout(1500);
  R.B_newTabWhileOldOpen = { ...(await state(p2)), hdr: await p2.locator('header p').innerText() };
  await page.close(); await p2.close();
  const p3 = await ctx.newPage(); await p3.goto(url); await p3.waitForTimeout(2500); await p3.reload(); await p3.waitForTimeout(800);
  R.B_afterAllTabsClosed = { ...(await state(p3)), hdr: await p3.locator('header p').innerText() };
  await ctx.close();
  // ---- C: upgrade from v1.0 (main) to v1.1
  root.dir = S + 'qaold';
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 800 } }); const q = await ctx2.newPage(); await q.goto(url); await q.reload(); await q.waitForFunction(() => !!navigator.serviceWorker.controller);
  R.C_v10 = await state(q);
  root.dir = S + 'qanew'; fs.writeFileSync(S + 'qanew/sw.js', sw); fs.writeFileSync(S + 'qanew/index.html', fs.readFileSync(S + 'qanew/index.html', 'utf8').replace(' NEW', ''));
  await q.reload(); await q.waitForTimeout(2000); R.C_after1Reload = await state(q);
  await q.close(); const q2 = await ctx2.newPage(); await q2.goto(url); await q2.waitForTimeout(2500); await q2.reload(); R.C_afterClose = await state(q2);
  await ctx2.close();
} catch (e) { R.CRASH = String(e).slice(0, 500); }
console.log(JSON.stringify(R, null, 1));
fs.writeFileSync(S + 'qaw/t10.json', JSON.stringify(R, null, 1));
await browser.close(); srv.close();
