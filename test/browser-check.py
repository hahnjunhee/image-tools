"""Chromium end-to-end checks for the v1.1 UI.

Run: python3 test/browser-check.py          (needs `pip install playwright pillow`; IMAGE_TOOLS_CHROMIUM optional)
Covers: UI structure, presets and the 12 privacy settings, per-image/total limits, over-limit candidates, re-compression
methods, total-limit retry, original mode, audit block, WebP fallback, animated images, ZIP, and the QA #4 regressions.
PWA update flow is in test/browser-pwa.py, performance and accessibility in test/browser-perf-a11y.py.
"""
import io, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from PIL import Image
from browser_helpers import *  # noqa: F401,F403

T = Results('browser-check')
site = Site()
with sync_playwright() as p:
    browser = launch(p)
    URL = site.url
    SMALL = file('small.jpg', jpeg_bytes(400, 300, 8))
    HEAVY = file('heavy.jpg', jpeg_bytes(3000, 2000, 1, .8, 92))

    def fresh(width=390, height=800):
        ctx, page = open_page(browser, URL, width, height)
        return ctx, page

    def overlimit_page(limit_kb=60, files=None):
        """Per-image limit that the heavy photo cannot meet at the general preset's floor."""
        ctx, page = fresh()
        set_preset(page, 0); set_mode(page, 'each', limit_kb)
        run(page, files or [SMALL, HEAVY])
        return ctx, page

    # ------------------------------------------------------------------ structure
    @T.case('UI: 4 presets, 12 privacy settings, default removal counts 8/12/11/7 and independent state')
    def _():
        ctx, page = fresh()
        check(page.locator('#presets input').count() == 4)
        counts = []
        for i in range(4):
            set_preset(page, i)
            page.evaluate("document.getElementById('privacy').open = true")
            check(page.locator('#privacyGrid input').count() == 12)
            check([int(v) for v in get_privacy(page)] == DEFAULT_REMOVE[i], f'preset {i} defaults')
            counts.append(sum(get_privacy(page)))
        check(counts == [8, 12, 11, 7], counts)
        set_preset(page, 0); page.locator('.privacy-actions button', has_text='전체 해제').click()
        set_preset(page, 1); check(sum(get_privacy(page)) == 12, 'share state leaked from general')
        set_preset(page, 0); check(sum(get_privacy(page)) == 0, 'general state not remembered')
        set_preset(page, 3)
        check(page.locator('#privacyPresets').is_visible())
        page.locator('#privacyPresets button', has_text='강화 보호').click()
        check([int(v) for v in get_privacy(page)] == [1, 1, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1], 'enhanced original preset')
        page.locator('#privacyPresets button', has_text='전체 제거').click(); check(sum(get_privacy(page)) == 12)
        page.locator('#privacyPresets button', has_text='기본 보호').click(); check(sum(get_privacy(page)) == 7)
        check(not page.locator('#compression').is_visible() and not page.locator('#advanced').is_visible(), 'original hides compression settings')
        check(not [e for e in page.errors if 'favicon' not in e and '404' not in e], page.errors)
        ctx.close()

    @T.case('Privacy matrix (JPEG): every preset x every setting flipped, independent byte/EXIF check')
    def _():
        ctx, page = fresh()
        leaks, lost = [], []
        data = file('rich.jpg', jpeg_bytes(500, 340, 8))
        for preset in range(4):
            set_preset(page, preset)
            for flip in [None] + list(range(12)):
                values = DEFAULT_REMOVE[preset][:]
                if flip is not None:
                    values[flip] ^= 1
                set_privacy(page, values)
                run(page, data)
                check(not page.locator('#save').is_disabled(), f'p{preset} flip{flip}: nothing saved: {errors(page)}')
                _, out = save(page)
                found = present(out)
                check(not found['timezone'], 'timezone leaked')
                for i, category in enumerate(CATEGORIES):
                    if category in found and values[i] and found[category] and category != 'thumbnail':
                        # EXIF modify date (editHistory) and IPTC city (location) share bytes with datetime/other sentinels
                        leaks.append((preset, flip, category))
                    if category in found and not values[i] and not found[category] and category not in ('thumbnail',):
                        lost.append((preset, flip, category))
                        # a kept-but-absent category is acceptable only when the UI reports a preservation failure for the image
                        summary = page.locator('#items summary').first.inner_text()
                        check(not summary.endswith('보존 실패 0'), f'p{preset} flip{flip} {category}: silently dropped, summary={summary!r}')
        check(not leaks, f'removed-but-present: {leaks}')
        # kept-but-absent is allowed only when the UI reported a preservation failure (MakerNote); here none are expected except makerNote
        ctx.close()
        return f'{4 * 13} runs; kept-but-absent (all reported as 보존 실패): {sorted(set(x[2] for x in lost))}'

    # ------------------------------------------------------------------ limits
    @T.case('Per-image limit 500 KB (=500,000 bytes) and total limit 1 MB (=1,000,000 bytes) hold for every re-encode preset')
    def _():
        notes = []
        for preset in (0, 1, 2):
            ctx, page = fresh()
            set_preset(page, preset); set_mode(page, 'each', 500)
            run(page, [file(f'a{i}.jpg', jpeg_bytes(2400, 1600, 8, .3, 92, seed=i)) for i in range(3)])
            members, _ = zip_members(save(page)[1])
            check(len(members) == 3 and all(len(v) <= 500000 for v in members.values()), {k: len(v) for k, v in members.items()})
            set_mode(page, 'total', 1, 'MB')
            run(page, [file(f'b{i}.jpg', jpeg_bytes(2400, 1600, 8, .3, 92, seed=10 + i)) for i in range(4)])
            members, _ = zip_members(save(page)[1])
            total = sum(len(v) for v in members.values())
            check(len(members) == 4 and total <= 1000000, total)
            notes.append(total)
            ctx.close()
        return f'totals {notes}'

    @T.case('Bad file is isolated, names are de-duplicated, UTF-8 ZIP names, mixed formats')
    def _():
        ctx, page = fresh()
        set_preset(page, 1)
        run(page, [file('사진.jpg', jpeg_bytes(300, 200)), file('사진.png', png_bytes(200, 100)), file('깨짐.jpg', b'broken'), file('x.webp', webp_bytes(200, 100))])
        check('처리 실패 1장' in page.locator('#report').inner_text(), page.locator('#report').inner_text())
        members, archive = zip_members(save(page)[1])
        # x.webp is smaller than its JPG re-encode, so it keeps its own format (#8); the PNG still becomes JPG and collides with 사진.jpg
        check(sorted(members) == ['x.webp', '사진-2.jpg', '사진.jpg'], sorted(members))
        check(all(i.date_time == (1980, 1, 1, 0, 0, 0) for i in archive.infolist()), 'ZIP must keep the neutral 1980-01-01 date (no source time)')
        ctx.close()

    @T.case('Share defaults to JPG and WebP updates preview and bytes while retaining an edited name')
    def _():
        ctx, page = fresh()
        set_preset(page, 1)
        page.locator('#files').set_input_files(file('original.jpg', jpeg_bytes(300, 200)))
        check(page.locator('#prefix').is_visible() and page.locator('#prefix').input_value() == 'original')
        check('original.jpg' in page.locator('#namePreview').inner_text())
        page.locator('#prefix').fill('renamed')
        page.locator('#webp').check()
        check('renamed.webp' in page.locator('#namePreview').inner_text())
        page.locator('#webp').uncheck()
        check('renamed.jpg' in page.locator('#namePreview').inner_text())
        page.locator('#webp').check()
        run(page)
        name, data = save(page)
        check(name == 'renamed.webp' and Image.open(io.BytesIO(data)).format == 'WEBP', name)
        ctx.close()

    @T.case('Each filename downloads its own JPEG independently of ZIP selection')
    def _():
        ctx, page = fresh()
        run(page, [file('first.jpg', jpeg_bytes(300, 200)), file('second.jpg', jpeg_bytes(200, 300))])
        page.get_by_role('checkbox', name='first.jpg 일괄 저장에 포함').uncheck()
        for name in ['first.jpg', 'second.jpg']:
            with page.expect_download() as downloaded:
                page.get_by_role('button', name=name + ' 다운로드').click()
            assert downloaded.value.suggested_filename == name
            with Image.open(downloaded.value.path()) as image:
                assert image.format == 'JPEG'
        check(page.locator('#save').inner_text() == '1 / 2장 저장')
        page.get_by_role('checkbox', name='first.jpg 일괄 저장에 포함').check()
        members, _ = zip_members(save(page)[1])
        check(set(members) == {'first.jpg', 'second.jpg'})
        ctx.close()

    # ------------------------------------------------------------------ over-limit flow and retries
    def table(page):
        return page.locator('#items .result-file').all_inner_texts()

    @T.case('Over-limit candidate: partial save needs confirmation, include checkbox, selection counts')
    def _():
        ctx, page = overlimit_page()
        rows = table(page)
        check(len(rows) == 2 and '기준 초과' in rows[1] and '기준 초과' not in rows[0], rows)
        check(page.locator('#save').inner_text() == '1 / 2장 저장')
        page.accept = False; page.locator('#save').click(); page.wait_for_timeout(300)
        check(page.dialogs and '저장 1/2장' in page.dialogs[-1], page.dialogs)
        page.accept = True; page.dialogs.clear()
        name, data = save(page)
        check(name == 'small.jpg' and Image.open(io.BytesIO(data)).format == 'JPEG', name)
        page.locator('#includeOver').check()
        check(page.locator('#save').inner_text() == '2 / 2장 저장')
        page.dialogs.clear(); save(page)
        check(page.dialogs and '용량 기준 초과 포함' in page.dialogs[-1], page.dialogs)
        ctx.close()

    def retry(page, method):
        before = table(page)
        page.locator('#retryMethod').select_option(method)
        page.locator('#retry').click(); wait_idle(page)
        return before, table(page)

    @T.case('Retry "resize": only the over-limit image changes, becomes smaller, fits the limit')
    def _():
        ctx, page = overlimit_page()
        before, after = retry(page, 'resize')
        check(after[0] == before[0], 'normal image changed')
        check('기준 초과' not in after[1], after[1])
        check(kb(after[1]) <= 60000 and kb(after[1]) < kb(before[1]))
        check(page.locator('#retryPanel').is_hidden())
        ctx.close()

    @T.case('Retry "quality": dimensions stay, size does not grow, normal image untouched')
    def _():
        ctx, page = overlimit_page()
        before, after = retry(page, 'quality')
        dims = lambda s: s.split(' · ')[2]
        check(after[0] == before[0] and dims(after[1]) == dims(before[1]), (before, after))
        check(kb(after[1]) <= kb(before[1]), (before, after))
        ctx.close()

    @T.case('Retry "WebP": output/extension agree and the candidate never gets larger')
    def _():
        ctx, page = overlimit_page()
        before, after = retry(page, 'webp')
        check(after[0] == before[0])
        check(kb(after[1]) <= kb(before[1]), (before, after))
        page.locator('#includeOver').check() if page.locator('#includeOver').is_visible() else None
        _, data = save(page)
        members, _ = zip_members(data)
        for name, blob in members.items():
            actual = Image.open(io.BytesIO(blob)).format
            check((name.endswith('.webp') and actual == 'WEBP') or (name.endswith('.jpg') and actual == 'JPEG'), (name, actual))
        ctx.close()
        return str(after[1])

    @T.case('Retry failure keeps the previous candidate and reports it')
    def _():
        ctx, page = overlimit_page()
        before = table(page)
        page.evaluate("() => { window.createImageBitmap = () => Promise.reject(new Error('boom')); }")
        page.locator('#retry').click(); wait_idle(page)
        check('재시도 실패' in errors(page), errors(page))
        check(table(page) == before, 'candidate changed after failed retry')
        check(page.locator('#retryPanel').is_visible())
        ctx.close()

    @T.case('Total 310 KB admits both files in either order using the default quality floors')
    def _():
        blank = io.BytesIO()
        Image.new('RGB', (1000, 750), 'white').save(blank, 'JPEG')
        pair = [file('texture.jpg', jpeg_bytes(4000, 3000, detail=4, mix=.65)),
                file('white.jpg', blank.getvalue())]
        for order in (pair, pair[::-1]):
            ctx, page = fresh()
            set_preset(page, 0); set_mode(page, 'total', 310)
            run(page, order)
            check('기준 충족 2장' in page.locator('#report').inner_text(), items(page))
            members, _ = zip_members(save(page)[1])
            check(list(members) == [f['name'] for f in order], list(members))
            check(sum(map(len, members.values())) <= 310000, 'ZIP members exceed total budget')
            ctx.close()

    @T.case('Total limit retry: only over-limit images retried from the original, remaining budget respected')
    def _():
        ctx, page = fresh()
        set_preset(page, 0); set_mode(page, 'total', 200)
        files = [file('s1.jpg', jpeg_bytes(300, 200, 8)), HEAVY, file('s2.jpg', jpeg_bytes(300, 200, 8, seed=3)), file('heavy2.jpg', jpeg_bytes(3000, 2000, 1, .8, 92, seed=9))]
        run(page, files)
        before = table(page)
        check('기준 초과' in before[1] and '기준 초과' in before[3] and '기준 초과' not in before[0], before)
        normal_total = kb(before[0]) + kb(before[2])
        for method in ('auto',):
            page.locator('#retryMethod').select_option(method); page.locator('#retry').click(); wait_idle(page)
        after = table(page)
        check(after[0] == before[0] and after[2] == before[2], 'normal images changed during retry')
        check(all('기준 초과' not in row for row in after), after)
        total = sum(kb(r) for r in after)
        check(total <= 200000, f'{total} > 200000')
        members, _ = zip_members(save(page)[1])
        check(sum(len(v) for v in members.values()) <= 200000, 'saved total exceeds limit')
        ctx.close()
        return f'{normal_total:.0f} -> {total:.0f} bytes'

    # ------------------------------------------------------------------ original mode, audit, fallback
    @T.case('Original mode keeps compressed image data (JPEG/PNG/WebP): bytes of image chunks and decoded pixels identical')
    def _():
        import hashlib, struct
        def jpeg_scan(b):
            out, i = [], 2
            while i < len(b):
                m = b[i + 1]
                if m == 0xD9: break
                n = struct.unpack('>H', b[i + 2:i + 4])[0]
                if m in (0xC0, 0xC1, 0xC2, 0xC4, 0xDB, 0xDD): out.append(b[i:i + 2 + n])
                if m == 0xDA:
                    j = i + 2 + n
                    while True:
                        j = b.index(b'\xff', j)
                        if b[j + 1] == 0 or 0xD0 <= b[j + 1] <= 0xD7: j += 2; continue
                        break
                    out.append(b[i:j]); i = j; continue
                i += 2 + n
            return b''.join(out)
        def png_data(b):
            i, out = 8, []
            while i < len(b):
                n, t = struct.unpack('>I4s', b[i:i + 8])
                if t in (b'IHDR', b'PLTE', b'tRNS', b'IDAT', b'gAMA', b'sRGB', b'iCCP'): out.append(t + b[i + 8:i + 8 + n])
                i += 12 + n
            return b''.join(out)
        def webp_data(b):
            i, out = 12, []
            while i < len(b):
                t, n = b[i:i + 4], struct.unpack('<I', b[i + 4:i + 8])[0]
                if t in (b'VP8 ', b'VP8L', b'ALPH', b'ICCP'): out.append(t + b[i + 8:i + 8 + n])
                i += 8 + n + (n & 1)
            return b''.join(out)
        ctx, page = fresh(); set_preset(page, 3)
        for f, extract in ((file('o.jpg', jpeg_bytes(500, 340, 8, orientation=6)), jpeg_scan), (file('o.png', png_bytes()), png_data), (file('o.webp', webp_bytes()), webp_data), (file('ol.webp', webp_bytes(lossless=True)), webp_data)):
            run(page, f)
            check(not page.locator('#save').is_disabled(), f"{f['name']}: {errors(page)}")
            name, out = save(page)
            check(hashlib.sha256(extract(f['buffer'])).digest() == hashlib.sha256(extract(out)).digest(), f"{f['name']} image data changed")
            check(same_pixels(f['buffer'], out), f"{f['name']} pixels changed")
            check(len(out) < len(f['buffer']), 'metadata was not removed')
            found = present(out)
            check(not found['location'] and not found['deviceId'] and not found['author'] and not found['timezone'], found)
        ctx.close()

    @T.case('Original mode: orientation kept and special/tail data is refused with a message that offers no missing option (#4 M3)')
    def _():
        base = jpeg_bytes(300, 200, 8, orientation=6)
        ctx, page = fresh(); set_preset(page, 3)
        run(page, file('o.jpg', base)); _, out = save(page)
        check(Image.open(io.BytesIO(out)).getexif().get(274) == 6, 'orientation lost')
        mpf = base[:2] + b'\xff\xe2\x00\x10MPF\x00' + b'\x00' * 9 + base[2:]
        for name, blob in (('motion.jpg', base + b'\x00\x00\x00\x18ftypmp42' + b'\x00' * 40 + b'SentinelMotionVideo' * 20), ('trail.jpg', base + b'SentinelTrailingJunk'), ('mpf.jpg', mpf)):
            run(page, file(name, blob))
            message = errors(page)
            check(page.locator('#save').is_disabled(), f'{name} was saved')
            check(name in message and '꼬리 제거 허용' not in message, message)
            if name != 'mpf.jpg':
                check('원본 유지 불가' in message and '일반 압축 모드' in message, message)
        ctx.close()

    @T.case('Final save audit blocks tampered bytes (trailing data, injected EXIF) and allows untampered bytes')
    def _():
        ctx, page = fresh(); set_preset(page, 0)
        run(page, [file('a.jpg', jpeg_bytes(300, 200, 8)), file('b.jpg', jpeg_bytes(300, 200, 8, seed=2))])
        script = """kind => { if (!window.__o) window.__o = Blob.prototype.arrayBuffer; const o = window.__o;
          Blob.prototype.arrayBuffer = async function () { const b = new Uint8Array(await o.call(this)); if (!kind || this.type !== 'image/jpeg') return b.buffer;
            if (kind === 'trail') { const n = new Uint8Array(b.length + 12); n.set(b); n.set(new TextEncoder().encode('SentinelLeak'), b.length); return n.buffer; }
            const p = new TextEncoder().encode('Exif\\0\\0MM\\0*\\0\\0\\0\\x08\\0\\x01\\x01\\x0f\\0\\x02\\0\\0\\0\\x0b\\0\\0\\0\\x1aSentinelMake\\0'); const seg = new Uint8Array(4 + p.length);
            seg.set([0xff, 0xe1, (p.length + 2) >> 8, (p.length + 2) & 255]); seg.set(p, 4); const n = new Uint8Array(b.length + seg.length); n.set(b.subarray(0, 2)); n.set(seg, 2); n.set(b.subarray(2), 2 + seg.length); return n.buffer; }; }"""
        for kind in ('trail', 'exif'):
            page.evaluate(script, kind)
            page.evaluate("document.getElementById('errors').replaceChildren()")
            downloads = []
            page.on('download', lambda d: downloads.append(d))
            page.locator('#save').click(); page.wait_for_timeout(1500)
            check(not downloads, f'{kind}: download happened')
            check('저장 차단' in errors(page) and '개인정보 감사 실패' in errors(page), errors(page))
            page.remove_listener('download', downloads.append) if False else None
        page.evaluate(script, None)
        members, _ = zip_members(save(page)[1]); check(len(members) == 2)
        ctx.close()

    @T.case('WebP unavailable: JPG fallback, white-filled transparency, .jpg name and a visible warning (#4 L1)')
    def _():
        ctx = browser.new_context(viewport={'width': 390, 'height': 800}, accept_downloads=True)
        ctx.add_init_script("{ const o = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (cb, t, q) { return o.call(this, cb, t === 'image/webp' ? 'image/png' : t, q); }; }")
        page = ctx.new_page(); page.set_default_timeout(60000); page.on('dialog', lambda d: d.accept()); page.goto(URL)
        set_preset(page, 1)
        page.locator('#webp').check()
        run(page, [file('p.png', png_bytes(200, 120)), file('m.jpg', jpeg_bytes(300, 200, 8))])
        warnings = page.locator('#items .format-warning')
        check(warnings.count() == 2 and 'WebP 미지원' in warnings.first.inner_text() and warnings.first.is_visible(), warnings.count())
        members, _ = zip_members(save(page)[1])
        check(sorted(members) == ['m.jpg', 'p.jpg'], sorted(members))
        corner = Image.open(io.BytesIO(members['p.jpg'])).convert('RGB').getpixel((0, 0))
        check(min(corner) > 235, f'transparent corner not white: {corner}')
        ctx.close()

    # ------------------------------------------------------------------ animated images
    def same_pixels_im(a, b):
        from PIL import ImageChops
        return ImageChops.difference(a.convert('RGBA'), b.convert('RGBA')).getbbox() is None

    @T.case('Animated PNG and animated WebP are refused in re-encode modes; nothing is saved')
    def _():
        ctx, page = fresh()
        for preset in (0, 1, 2):
            set_preset(page, preset)
            run(page, file('anim.png', apng_bytes()))
            check('움직이는 PNG' in errors(page) and page.locator('#save').is_disabled(), errors(page))
            run(page, file('anim.webp', animated_webp_bytes()))
            check('움직이는 WebP' in errors(page) and page.locator('#save').is_disabled(), errors(page))
        ctx.close()

    @T.case('Animated PNG/WebP in original mode: either refused or saved with identical frames (never silently flattened)')
    def _():
        ctx, page = fresh(); set_preset(page, 3); notes = []
        for name, data in (('anim.png', apng_bytes()), ('anim.webp', animated_webp_bytes())):
            run(page, file(name, data))
            if page.locator('#save').is_disabled():
                check(errors(page).strip(), 'no output and no message'); notes.append(f'{name}: refused')
            else:
                _, out = save(page)
                a, b = Image.open(io.BytesIO(data)), Image.open(io.BytesIO(out))
                check(getattr(a, 'n_frames', 1) == getattr(b, 'n_frames', 1) == 3, 'frames changed')
                for n in range(3):
                    a.seek(n); b.seek(n); check(same_pixels_im(a, b), f'frame {n} differs')
                notes.append(f'{name}: saved, 3 frames identical')
        ctx.close()
        return '; '.join(notes)

    # ------------------------------------------------------------------ QA #4 regressions (7 fixes)
    @T.case('#4 M1: touch targets >= 44px (summary, inputs, selects, result rows, include checkbox) at 320/360/430')
    def _():
        small = []
        for width in (320, 360, 430):
            ctx, page = overlimit_page()
            page.set_viewport_size({'width': width, 'height': 800})
            page.evaluate("for (const id of ['advanced','privacy']) document.getElementById(id).open = true; document.querySelector('details:not([id])').open = true")
            page.locator('input[name=mode][value=each]').evaluate('e => e.click()')
            bad = page.evaluate("""() => [...document.querySelectorAll('summary,select,button,input:not([type=radio]):not([type=checkbox]):not([type=file]),#items .result-file,#retryPanel>label,#privacyGrid label,.presets label,.modes label')]
              .filter(e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[hidden]') && (r.height < 43.5 || r.width < 43.5); })
              .map(e => (e.id || e.tagName) + ':' + (e.textContent || '').trim().slice(0, 12) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height))""")
            small += [f'{width}px {b}' for b in bad]
            check(page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'{width}px horizontal overflow')
            ctx.close()
        check(not small, small)

    @T.case('#4 M2: advanced-settings note no longer claims all EXIF/GPS/IPTC/XMP is removed')
    def _():
        ctx, page = fresh()
        note = page.locator('#advanced p').text_content()
        check('제외하고 저장' not in note and '개인정보 설정' in note, note)
        ctx.close(); return note

    @T.case('#4 L2 / decisions: release version, cache name and top-level compression menu')
    def _():
        ctx, page = fresh()
        header = page.locator('header p').inner_text()
        check(header.startswith('v') and all(part.isdigit() for part in header[1:].split('.')), header)
        check(page.evaluate("caches.keys()") is not None)
        page.wait_for_function("navigator.serviceWorker.controller || caches.keys().then(k => k.length > 0)")
        names = page.evaluate("caches.keys()")
        check('image-tools-' + header in names, names)
        check(page.locator('#advanced #compression').count() == 0 and page.locator('#compression').count() == 1)
        ctx.close()

    @T.case('#4 L3: re-compression controls are not clipped at 320px (select and button stack full width)')
    def _():
        ctx, page = overlimit_page()
        page.set_viewport_size({'width': 320, 'height': 800})
        info = page.evaluate("""() => { const s = document.getElementById('retryMethod'), b = document.getElementById('retry'), r = s.getBoundingClientRect(), q = b.getBoundingClientRect(), c = s.closest('.retry-row').getBoundingClientRect();
          return { selW: r.width, rowW: c.width, btnW: q.width, stacked: q.top >= r.bottom - 1, clipped: s.scrollWidth > s.clientWidth + 1, overflow: document.documentElement.scrollWidth > innerWidth }; }""")
        check(info['stacked'] and info['selW'] >= info['rowW'] - 2 and not info['overflow'], info)
        ctx.close()

    @T.case('#8: a re-encode that would grow the image keeps the original pixels and format, strips metadata and warns')
    def _():
        ctx, page = fresh()
        low = jpeg_bytes(1200, 900, 8, .35, 30)                      # already low quality: re-encoding at the general preset's 0.85 grows it
        set_preset(page, 0)
        run(page, file('low.jpg', low))
        check(not page.locator('#save').is_disabled(), errors(page))
        name, out = save(page)
        check(name == 'low.jpg' and len(out) <= len(low), f'{name}: {len(low)} -> {len(out)}')
        check(same_pixels(low, out), 'pixels must be untouched')
        found = present(out)
        check(not found['location'] and not found['deviceId'], found)   # general preset removes location and device id
        check('원본 유지' in ' '.join(page.locator('#items .format-warning').all_inner_texts()), page.locator('#items').inner_text())
        # a per-image limit the original already meets behaves the same
        set_mode(page, 'each', 900); run(page)
        check(len(save(page)[1]) <= 900000, 'limit must still hold')
        # option 2 of #8: the original format is kept even when it differs from the chosen output (small WebP on the JPG-default share preset)
        set_preset(page, 1); set_mode(page, 'auto')
        webp = webp_bytes(200, 100)
        run(page, file('x.webp', webp))
        name2, out2 = save(page)
        check(name2 == 'x.webp' and out2[:4] == b'RIFF' and out2[8:12] == b'WEBP' and len(out2) <= len(webp), f'{name2}: {len(webp)} -> {len(out2)}')
        check('형식 WebP 유지' in ' '.join(page.locator('#items .format-warning').all_inner_texts()), page.locator('#items').inner_text())
        # a source whose re-encode is smaller still follows the chosen output format
        run(page, file('big.png', png_bytes(900, 600, alpha=False)))
        check(save(page)[1][:3] == b'\xff\xd8\xff', 'a PNG that shrinks as JPG must still be saved as JPG')
        check(not [e for e in page.errors if 'favicon' not in e and '404' not in e], page.errors)
        ctx.close()

    # ------------------------------------------------------------------ errors
    @T.case('No uncaught page errors or console errors across a normal session')
    def _():
        ctx, page = fresh()
        set_preset(page, 0); run(page, SMALL); save(page)
        check(not page.errors, page.errors)
        ctx.close()

    browser.close()
site.stop()
T.finish()
