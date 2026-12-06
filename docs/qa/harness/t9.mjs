import { chromium, serve, fx, newPage, setPreset, setPrivacy, runAndWait, text } from './lib.mjs';
import fs from 'node:fs';
const { srv, url } = await serve(process.env.QA_ROOT, 8806);
const browser = await chromium.launch(); const R = {};
const audit = page => page.evaluate(() => {
  const vis = e => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !e.closest('[hidden]') && !e.closest('details:not([open])>*:not(summary)'); };
  const out = { scrollW: document.documentElement.scrollWidth, innerW: innerWidth, small: [], clipped: [], fonts: [] };
  const targets = [...document.querySelectorAll('button,select,summary,label,input[type=number],input[type=text],a')].filter(vis);
  for (const e of targets) { if (e.matches('label') && e.closest('#drop') === null && e.querySelector('input') === null && !e.closest('details')) continue; const r = e.getBoundingClientRect(); if (r.height < 43.5 || r.width < 43.5) out.small.push((e.id || e.tagName + ':' + (e.textContent || '').trim().slice(0, 14)) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); }
  for (const e of document.querySelectorAll('.presets label,.modes label,.actions button,.privacy-actions button,#privacyGrid label')) { if (!vis(e)) continue; if (e.scrollWidth > e.clientWidth + 1) out.clipped.push(e.textContent.trim().slice(0, 14) + ' sw' + e.scrollWidth + '>cw' + e.clientWidth); }
  for (const e of document.querySelectorAll('.presets label,#privacyGrid label,#items label,#policy,#report')) { if (vis(e)) { const f = parseFloat(getComputedStyle(e).fontSize); out.fonts.push(Math.round(f * 10) / 10); } }
  out.minFont = Math.min(...out.fonts); delete out.fonts;
  const ft = document.querySelector('footer').getBoundingClientRect(); out.footerTop = Math.round(ft.top); out.footerBottomGap = Math.round(innerHeight - ft.bottom);
  const lastPanel = [...document.querySelectorAll('main > *')].filter(vis).pop().getBoundingClientRect(); out.lastContentBottom = Math.round(lastPanel.bottom + scrollY);
  out.docH = document.documentElement.scrollHeight;
  const over = [...document.querySelectorAll('body *')].filter(vis).filter(e => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('footer') ).map(e => e.tagName + '#' + e.id + '.' + e.className).slice(0, 5); out.overflowEls = over;
  return out;
});
try {
  for (const w of [320, 360, 430]) {
    const { ctx, page } = await newPage(browser, url, { width: w, height: 760 }); const r = {};
    r.initial = await audit(page); await page.screenshot({ path: `shots/w${w}_initial.png`, fullPage: true });
    await page.evaluate(() => { document.getElementById('advanced').open = true; }); r.advancedOpen = await audit(page);
    await setPreset(page, 3); r.originalPreset = await audit(page); await page.screenshot({ path: `shots/w${w}_original.png`, fullPage: true });
    await setPreset(page, 1); await page.evaluate(() => { document.getElementById('privacy').open = true; }); r.privacyOpen = await audit(page);
    await page.locator('input[name=mode][value=each]').evaluate(e => e.click()); await page.locator('#size').fill('90'); r.limitShown = await audit(page);
    await setPreset(page, 0);
    await page.locator('#files').setInputFiles(['alpha.png', 'noisy.jpg', 'm0.jpg', 'rich.jpg', 'a_very_long_file_name_that_should_wrap_cleanly_in_the_result_list_without_overflow.jpg'.replace(/.*/, 'rich.jpg')].map(fx)); await runAndWait(page);
    await page.locator('#items details summary').first().click();
    r.results = await audit(page); await page.screenshot({ path: `shots/w${w}_results.png`, fullPage: true });
    await page.locator('#files').setInputFiles(fx('rich.jpg')); await page.evaluate(() => { document.getElementById('prefix').value = '여행'.repeat(30); });
    R['w' + w] = r; R['w' + w].errs = page.errs; await ctx.close();
  }
} catch (e) { R.CRASH = String(e).slice(0, 400); }
console.log(JSON.stringify(R, null, 1)); fs.writeFileSync('t9.json', JSON.stringify(R, null, 1));
await browser.close(); srv.close();
