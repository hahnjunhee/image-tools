import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire('' + (process.env.PW_MODULES||'/opt/node-tools/node_modules/') + '');
export const { chromium } = require('playwright');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.md': 'text/plain' };
export function serve(root, port) {
  const hits = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); let p = decodeURIComponent(u.pathname); if (p.endsWith('/')) p += 'index.html';
    const f = path.join(root.dir ?? root, p); hits.push(p);
    if (!f.startsWith(root.dir ?? root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(fs.readFileSync(f));
  });
  return new Promise(r => srv.listen(port, '127.0.0.1', () => r({ srv, hits, url: `http://127.0.0.1:${port}/` })));
}
export const FX = '' + (process.env.QA_WORK || '.') + '/fx/';
export const fx = n => FX + n;
export async function newPage(browser, url, { width = 390, height = 800, offline = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, acceptDownloads: true });
  const page = await ctx.newPage(); page.setDefaultTimeout(60000);
  page.errs = []; page.on('pageerror', e => page.errs.push(String(e))); page.on('console', m => { if (m.type() === 'error') page.errs.push('console:' + m.text()); });
  page.dialogs = []; page.autoConfirm = true;
  page.on('dialog', d => { page.dialogs.push(d.message()); page.autoConfirm ? d.accept() : d.dismiss(); });
  await page.goto(url);
  return { ctx, page };
}
export async function setPreset(page, i) { await page.locator('#presets label').nth(i).click(); }
export async function setPrivacy(page, vals) {
  await page.evaluate(() => { document.getElementById('privacy').open = true; });
  for (let i = 0; i < 12; i++) await page.locator('#privacyGrid input').nth(i).setChecked(!!vals[i], { force: true });
}
export const getPrivacy = page => page.evaluate(() => [...document.querySelectorAll('#privacyGrid input')].map(x => x.checked));
export async function runAndWait(page) {
  await page.locator('#run').click();
  await page.waitForFunction(() => !document.querySelector('#run').disabled && !/처리 중/.test(document.querySelector('#report').textContent));
}
export async function saveDownload(page) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
  const p = await d.path(); return { name: d.suggestedFilename(), bytes: fs.readFileSync(p) };
}
export const text = (page, sel) => page.locator(sel).innerText();
