"""PWA checks: offline shell, update button, new-version activation, failed install, upgrade from v1.0 naming.

Run: python3 test/browser-pwa.py   (copies the app to a temp folder and edits sw.js/index.html there to simulate new releases)
"""
import os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from browser_helpers import *  # noqa: F401,F403

T = Results('browser-pwa')
site = Site()
VERSION = re.search(r"const version = prefix \+ '([^']+)'", open(os.path.join(site.dir, 'sw.js'), encoding='utf-8').read()).group(1)
state_js = """async () => { const r = await navigator.serviceWorker.getRegistration(); return { controller: !!navigator.serviceWorker.controller, active: r?.active?.state || null, waiting: r?.waiting?.state || null, caches: await caches.keys(), header: document.querySelector('header p').textContent, update: !document.getElementById('updateApp').hidden }; }"""
SMALL = file('small.jpg', jpeg_bytes(300, 200, 8))
HEAVY = file('heavy.jpg', jpeg_bytes(3000, 2000, 1, .8, 92))
release = {'n': 0}


def publish(tag):
    """Simulate a new release: new cache name and a visible marker in the header."""
    release['n'] += 1
    text = open(os.path.join(site.dir, 'sw.js'), encoding='utf-8').read()
    current = re.search(r"const version = prefix \+ '([^']+)'", text).group(1)
    site.edit('sw.js', f"prefix + '{current}'", f"prefix + '{VERSION}-{tag}'")
    index = open(os.path.join(site.dir, 'index.html'), encoding='utf-8').read()
    marker = re.search(r'<p>(v[0-9][^<]*)</p>', index).group(1)
    site.edit('index.html', f'<p>{marker}</p>', f'<p>{VERSION} {tag}</p>')


with sync_playwright() as p:
    browser = launch(p)
    ctx, page = open_page(browser, site.url)

    @T.case('First visit: service worker installs, no update button, shell fully cached, installable manifest')
    def _():
        page.evaluate('() => navigator.serviceWorker.ready.then(() => true)')
        page.reload(); page.wait_for_function('() => !!navigator.serviceWorker.controller')
        state = page.evaluate(state_js)
        check(not state['update'], 'update button shown on first install')
        check(state['caches'] == ['image-tools-' + VERSION], state)
        cached = page.evaluate("async () => { const k = (await caches.keys())[0]; return (await (await caches.open(k)).keys()).map(r => new URL(r.url).pathname); }")
        for needed in ['/index.html', '/app.js', '/engine.js', '/zip.js', '/style.css', '/manifest.webmanifest'] + [f'/meta/{n}.js' for n in 'index policy bytes exif xmp iptc jpeg png webp model select audit'.split()]:
            check(needed in cached, f'{needed} not cached')
        cdp = ctx.new_cdp_session(page)
        problems = [e for e in cdp.send('Page.getInstallabilityErrors')['installabilityErrors'] if e['errorId'] != 'in-incognito']  # Playwright contexts are incognito
        check(problems == [], problems)

    @T.case('Offline: reload and full compress + save work from the cache')
    def _():
        ctx.set_offline(True)
        page.reload(); page.wait_for_selector('#presets')
        set_preset(page, 0); run(page, SMALL)
        check(not page.locator('#save').is_disabled(), errors(page))
        save(page)
        page.goto(site.url + '?utm=1'); check(page.locator('h1').inner_text() == 'Image Tools', 'query URL not served offline')
        ctx.set_offline(False)

    @T.case('New release: update button appears, old version keeps running, selection is not lost')
    def _():
        publish('rc-test2')
        page.reload()
        page.wait_for_function("() => !document.getElementById('updateApp').hidden", timeout=20000)
        state = page.evaluate(state_js)
        check('rc-test2' not in state['header'], 'new header served before the user applied the update')
        check(state['waiting'] == 'installed' and len(state['caches']) == 2, state)
        page.locator('#files').set_input_files(SMALL)
        check('1장' in page.locator('#selection').inner_text())

    @T.case('Update button: cancelling the confirm keeps the old version, selection and button')
    def _():
        page.accept = False; page.dialogs.clear()
        page.locator('#updateApp').click(); page.wait_for_timeout(800)
        check(page.dialogs and '초기화' in page.dialogs[-1], page.dialogs)
        state = page.evaluate(state_js)
        check('rc-test2' not in state['header'] and state['update'], state)
        check('1장' in page.locator('#selection').inner_text(), 'selection lost although the update was cancelled')

    @T.case('Update button: confirming activates and reloads into the new version; old cache removed; button hidden')
    def _():
        page.accept = True
        with page.expect_navigation():
            page.locator('#updateApp').click()
        page.wait_for_function("() => !!navigator.serviceWorker.controller")
        state = page.evaluate(state_js)
        check('rc-test2' in state['header'], state)
        check(state['caches'] == [f'image-tools-{VERSION}-rc-test2'], state)
        check(not state['update'] and state['waiting'] is None, state)
        check(page.locator('#selection').inner_text() == '', 'selection should be reset after update')

    @T.case('Offline after update: the new version is served from its own cache')
    def _():
        ctx.set_offline(True); page.reload(); page.wait_for_selector('#presets')
        check('rc-test2' in page.locator('header p').inner_text())
        set_preset(page, 1); run(page, SMALL); check(not page.locator('#save').is_disabled(), errors(page))
        ctx.set_offline(False)

    @T.case('Update without files or results: no confirmation dialog')
    def _():
        publish('rc-test3'); page.reload()
        page.wait_for_function("() => !document.getElementById('updateApp').hidden", timeout=20000)
        page.dialogs.clear(); page.accept = True
        with page.expect_navigation():
            page.locator('#updateApp').click()
        check(not page.dialogs, f'unexpected dialog: {page.dialogs}')
        page.wait_for_function("() => !!navigator.serviceWorker.controller")
        check('rc-test3' in page.locator('header p').inner_text())

    @T.case('Update button during processing is ignored (no dialog, no reload, processing finishes)')
    def _():
        publish('rc-test4'); page.reload()
        page.wait_for_function("() => !document.getElementById('updateApp').hidden", timeout=20000)
        page.dialogs.clear()
        set_preset(page, 0); set_mode(page, 'each', 60)
        page.locator('#files').set_input_files([HEAVY, HEAVY, HEAVY])
        page.locator('#run').click()
        page.wait_for_function("() => document.querySelector('#run').disabled")
        page.evaluate("document.getElementById('updateApp').click()")
        wait_idle(page)
        check(not page.dialogs, page.dialogs)
        check('rc-test4' not in page.locator('header p').inner_text(), 'page reloaded during processing')
        check(page.locator('#report').inner_text().startswith('3장'), page.locator('#report').inner_text())

    @T.case('Other open tab is not force-reloaded when one tab applies the update')
    def _():
        page2 = ctx.new_page(); page2.goto(site.url); page2.wait_for_selector('#presets')
        page2.evaluate("document.title = 'tab2-marker'")
        page.accept = True
        with page.expect_navigation():
            page.locator('#updateApp').click()
        page2.wait_for_timeout(1500)
        check(page2.title() == 'tab2-marker', 'second tab was reloaded unexpectedly')
        page2.reload(); check('rc-test4' in page2.locator('header p').inner_text(), 'second tab does not get the new version after its own reload')
        page2.close()

    @T.case('Failed install of a broken release (missing shell file): no update offered, current version keeps working offline')
    def _():
        page.reload(); page.wait_for_function("() => !!navigator.serviceWorker.controller")
        before = page.evaluate(state_js)
        os.rename(os.path.join(site.dir, 'meta', 'audit.js'), os.path.join(site.dir, 'meta', 'audit.js.off'))
        publish('rc-broken')
        page.reload(); page.wait_for_timeout(2500)
        state = page.evaluate(state_js)
        check(not state['update'] and state['waiting'] is None, f'broken release offered: {state}')
        check(before['caches'][0] in state['caches'], state)  # an empty leftover cache from the failed install may exist until the next activation
        ctx.set_offline(True); page.reload(); page.wait_for_selector('#presets')
        set_preset(page, 0); run(page, SMALL); check(not page.locator('#save').is_disabled(), errors(page))
        ctx.set_offline(False)
        os.rename(os.path.join(site.dir, 'meta', 'audit.js.off'), os.path.join(site.dir, 'meta', 'audit.js'))

    @T.case('No page errors during the whole PWA session')
    def _():
        check(not [e for e in page.errors if '404' not in e and 'favicon' not in e and 'Failed to fetch' not in e and 'ERR_INTERNET_DISCONNECTED' not in e], page.errors)

    ctx.close(); browser.close()
site.stop()
T.finish()
