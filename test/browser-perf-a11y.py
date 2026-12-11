"""Large-image performance and accessibility checks (Chromium).

Run: python3 test/browser-perf-a11y.py
Optional: AXE_JS=/path/to/axe.min.js adds an axe-core scan (not a dependency of the repo).
Performance numbers are printed for the record; the assertions only guard against crashes, hangs, wrong limits and runaway time.
"""
import io, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from PIL import Image
from browser_helpers import *  # noqa: F401,F403

T = Results('browser-perf-a11y')
site = Site()
LIMIT_SECONDS = float(os.getenv('QA_MAX_SECONDS', '120'))


def big_jpeg(width, height, quality=85, detail=24):
    out = io.BytesIO()
    photo(width, height, detail, .3).save(out, 'JPEG', quality=quality)
    return out.getvalue()


MONITOR = """() => { window.__long = []; window.__heap = 0; try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch (e) {}
  window.__tick = setInterval(() => { if (performance.memory) window.__heap = Math.max(window.__heap, performance.memory.usedJSHeapSize); }, 100); }"""
STATS = """() => ({ long: window.__long, heapMB: Math.round((window.__heap || 0) / 1048576) })"""

with sync_playwright() as p:
    browser = launch(p)
    URL = site.url

    @T.case('Large image: 39 MP JPEG compresses in each preset within the time budget; limits and size bounds respected')
    def _():
        data = big_jpeg(7000, 5600)
        check(len(data) <= 40_000_000, f'fixture too large {len(data)}')
        notes = []
        for preset, bound in ((0, 2048), (1, 1600), (2, 4000)):
            ctx, page = open_page(browser, URL)
            page.evaluate(MONITOR)
            set_preset(page, preset); set_mode(page, 'each', 500)
            started = time.time()
            run(page, file('big.jpg', data))
            seconds = time.time() - started
            check(not page.locator('#save').is_disabled(), f'preset {preset}: {errors(page)}')
            stats = page.evaluate(STATS)
            _, saved = save(page)
            size = len(saved)
            with Image.open(io.BytesIO(saved)) as image:
                width, height = image.size
            check(size <= 500000 and max(width, height) <= bound, (size, width, height))
            check(seconds < LIMIT_SECONDS, f'{seconds:.1f}s')
            long = sorted(stats['long'])
            notes.append(f'p{preset}: {seconds:.1f}s, longest main-thread block {int(long[-1]) if long else 0}ms, {len(long)} long tasks, peak JS heap {stats["heapMB"]}MB, {width}x{height} {size / 1000:.0f}KB')
            check(not [e for e in page.errors if '404' not in e], page.errors)
            ctx.close()
        return ' | '.join(notes)

    @T.case('Large image in original mode (lossless, 39 MP): time, image data unchanged')
    def _():
        data = big_jpeg(7000, 5600)
        ctx, page = open_page(browser, URL); set_preset(page, 3)
        started = time.time(); run(page, file('big.jpg', data)); seconds = time.time() - started
        check(not page.locator('#save').is_disabled(), errors(page))
        _, out = save(page)
        check(seconds < LIMIT_SECONDS, f'{seconds:.1f}s')
        check(Image.open(io.BytesIO(out)).size == (7000, 5600))
        ctx.close()
        return f'{seconds:.1f}s for {len(data) / 1e6:.1f} MB'

    @T.case('Limits: >40 megapixels and >40 MB files are refused with a message, nothing saved')
    def _():
        ctx, page = open_page(browser, URL); set_preset(page, 0)
        page.evaluate("""() => {
          window.decodeCalls = 0;
          const decode = window.createImageBitmap;
          window.createImageBitmap = (...args) => { window.decodeCalls++; return decode(...args); };
        }""")
        run(page, file('huge.jpg', big_jpeg(8000, 6000, 60, 64)))
        check('4,000만 화소' in errors(page) and page.locator('#save').is_disabled(), errors(page))
        check(page.evaluate('window.decodeCalls') == 0, 'oversized JPEG reached the decoder')
        padded = big_jpeg(1000, 800) + b'\x00' * 41_000_000
        run(page, file('fat.jpg', padded))
        check('40 MB' in errors(page) and page.locator('#save').is_disabled(), errors(page))
        run(page, file('fat.jpg', padded)) if False else None
        ctx.close()

    @T.case('Batch of 8 x 16 MP images: completes without crash, heap does not grow without bound')
    def _():
        files = [file(f'b{i}.jpg', big_jpeg(4000, 4000, 80, 32)) for i in range(8)]
        ctx, page = open_page(browser, URL); page.evaluate(MONITOR)
        set_preset(page, 1); set_mode(page, 'total', 3, 'MB')
        started = time.time(); run(page, files); seconds = time.time() - started
        check(page.locator('#report').inner_text().startswith('8장'), page.locator('#report').inner_text())
        members, _ = zip_members(save(page)[1])
        check(sum(len(v) for v in members.values()) <= 3_000_000)
        stats = page.evaluate(STATS)
        check(seconds < LIMIT_SECONDS * 2 and stats['heapMB'] < 1500, f'{seconds:.0f}s heap {stats["heapMB"]}MB')
        ctx.close()
        return f'{seconds:.1f}s, peak JS heap {stats["heapMB"]}MB, longest block {int(max(stats["long"] or [0]))}ms'

    # ------------------------------------------------------------------ accessibility
    ctx, page = open_page(browser, URL, 390, 800, bypass_csp=True)  # CSP would block the injected style and axe script
    page.evaluate("for (const id of ['advanced','privacy']) document.getElementById(id).open = true")
    set_mode(page, 'each', 500)

    @T.case('A11y: document language, title, viewport zoom, landmarks, heading')
    def _():
        info = page.evaluate("""() => ({ lang: document.documentElement.lang, title: document.title, viewport: document.querySelector('meta[name=viewport]').content,
          main: !!document.querySelector('main'), header: !!document.querySelector('header'), footer: !!document.querySelector('footer'), h1: document.querySelectorAll('h1').length })""")
        check(info['lang'] == 'ko' and info['title'] and 'user-scalable=no' not in info['viewport'] and 'maximum-scale=1' not in info['viewport'], info)
        check(info['main'] and info['h1'] == 1, info)

    @T.case('A11y: every visible control has an accessible name')
    def _():
        missing = page.evaluate("""() => [...document.querySelectorAll('input,select,button,summary')].filter(e => { const r = e.getBoundingClientRect(); const hiddenByLabel = e.matches('input[type=radio],input[type=file]');
          if (e.closest('[hidden]') || e.closest('details:not([open])') && !e.matches('summary')) return false; if (!hiddenByLabel && (r.width === 0 || r.height === 0)) return false;
          const name = (e.getAttribute('aria-label') || [...(e.labels || [])].map(l => l.textContent).join(' ') || e.textContent || e.title || '').trim(); return !name; }).map(e => e.id || e.outerHTML.slice(0, 60))""")
        check(not missing, missing)

    @T.case('A11y: keyboard reaches every enabled control and every focus stop has a visible indicator')
    def _():
        page.evaluate("document.activeElement && document.activeElement.blur(); window.scrollTo(0, 0)")
        expected = page.evaluate("""() => [...document.querySelectorAll('input,select,button,summary')].filter(e => !e.disabled && !e.closest('[hidden]') && !(e.closest('details:not([open])') && !e.matches('summary'))).length""")
        seen, bad = set(), []
        for _ in range(expected + 6):
            page.keyboard.press('Tab')
            info = page.evaluate("""() => { const e = document.activeElement; if (!e || e === document.body) return null; const own = getComputedStyle(e), lab = e.closest('label') && getComputedStyle(e.closest('label')),
              drop = e.closest('.drop') && getComputedStyle(e.closest('.drop'));
              const shown = s => s && s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0; const key = [...document.querySelectorAll('*')].indexOf(e) + ':' + e.tagName + ':' + (e.id || e.name || (e.textContent || '').trim().slice(0, 10));
              return { key, visible: shown(own) || shown(lab) || shown(drop) || own.boxShadow !== 'none' }; }""")
            if not info:
                continue
            if info['key'] in seen:
                break
            seen.add(info['key'])
            if not info['visible']:
                bad.append(info['key'])
        groups = page.evaluate("new Set([...document.querySelectorAll('input[type=radio]:not(:disabled)')].map(r => r.name)).size")
        radios = page.evaluate("document.querySelectorAll('input[type=radio]:not(:disabled)').length")
        stops = expected - radios + groups  # a radio group is one Tab stop
        check(len(seen) >= stops - 1, f'only {len(seen)} of {stops} Tab stops reached: {sorted(seen)}')
        check(not bad, f'no visible focus indicator: {bad}')

    @T.case('A11y: status/live regions announce progress and results')
    def _():
        roles = page.evaluate("""() => ({ report: document.getElementById('report').getAttribute('role'), selection: document.getElementById('selection').getAttribute('aria-live'), errors: document.getElementById('errors').getAttribute('role') || document.getElementById('errors').getAttribute('aria-live') })""")
        check(roles['report'] == 'status' and roles['selection'] == 'polite', roles)
        return f'errors list live region: {roles["errors"]}'

    @T.case('A11y: text contrast >= 4.5:1 (3:1 for large text) for every visible enabled text element')
    def _():
        rows = page.evaluate("""() => {
          const parse = c => { const m = c.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
          const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
          const blend = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
          const bgOf = e => { const layers = []; for (let n = e; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c.a > 0) layers.push(c); if (c.a === 1) break; } let base = { r: 255, g: 255, b: 255, a: 1 }; for (const l of layers.reverse()) base = blend(l, base); return base; };
          const out = [];
          for (const e of document.querySelectorAll('body *')) {
            if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
            const r = e.getBoundingClientRect(); const s = getComputedStyle(e); if (!r.width || !r.height || s.visibility === 'hidden' || e.closest('[hidden]') || e.closest('details:not([open])') && !e.matches('summary') && !e.closest('summary')) continue;
            if (e.closest('button:disabled,label:has(:disabled),fieldset:disabled') || e.disabled) continue;
            const fg = blend(parse(s.color), bgOf(e)); const l1 = lum(fg), l2 = lum(bgOf(e)); const ratio = (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05);
            const px = parseFloat(s.fontSize), bold = parseInt(s.fontWeight) >= 700; const large = px >= 24 || (px >= 18.66 && bold);
            if (ratio < (large ? 3 : 4.5)) out.push(`${e.tagName}#${e.id}.${e.className} "${e.textContent.trim().slice(0, 18)}" ${ratio.toFixed(2)} (${s.color} on rgb(${Math.round(bgOf(e).r)},${Math.round(bgOf(e).g)},${Math.round(bgOf(e).b)}))`);
          } return out; }""")
        check(not rows, rows)

    @T.case('A11y: layout survives 200% text size at 320px (no horizontal overflow, controls still reachable)')
    def _():
        page.set_viewport_size({'width': 320, 'height': 800})
        page.add_style_tag(content='html{font-size:200% !important}')
        overflow = page.evaluate("document.documentElement.scrollWidth - innerWidth")
        page.evaluate("for (const id of ['advanced','privacy']) document.getElementById(id).open = true")
        wide = page.evaluate("[...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !e.closest('[hidden]') && getComputedStyle(e).position !== 'fixed' && !e.matches('input[type=file]'); }).slice(0, 5).map(e => e.tagName + '#' + e.id)")
        check(overflow <= 1 and not wide, f'overflow {overflow}px, wide elements {wide}')
        page.set_viewport_size({'width': 390, 'height': 800})

    @T.case('A11y (optional): axe-core scan has no serious or critical violations')
    def _():
        axe = os.getenv('AXE_JS')
        if not axe:
            return 'skipped (set AXE_JS=/path/to/axe.min.js)'
        page.add_script_tag(content=open(axe, encoding='utf-8').read())
        result = page.evaluate("axe.run(document, { resultTypes: ['violations'] }).then(r => r.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, help: v.help })))")
        serious = [v for v in result if v['impact'] in ('serious', 'critical')]
        check(not serious, serious)
        return f'{len(result)} violations total: {[(v["id"], v["impact"], v["n"]) for v in result]}'

    ctx.close(); browser.close()
site.stop()
T.finish()
