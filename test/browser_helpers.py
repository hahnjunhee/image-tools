"""Shared helpers for the Chromium browser tests (python3 + playwright + Pillow).

Environment: IMAGE_TOOLS_CHROMIUM = path to a Chromium binary (optional if Playwright's own browser is installed).
"""
import functools, http.server, io, mimetypes, os, random, shutil, sys, tempfile, threading, traceback, zipfile
from PIL import Image, ImageChops
from PIL.TiffImagePlugin import IFDRational

ROOT = os.getenv('IMAGE_TOOLS_ROOT') or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # app folder under test
APP_FILES = ['index.html', 'style.css', 'app.js', 'engine.js', 'zip.js', 'sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'meta']
mimetypes.add_type('text/javascript', '.js')
mimetypes.add_type('application/manifest+json', '.webmanifest')


# ---------- results ----------
class Results:
    def __init__(self, title):
        self.title, self.rows = title, []

    def case(self, name):
        def deco(fn):
            try:
                note = fn()
                self.rows.append((name, True, note or ''))
                print('PASS', name, ('· ' + note) if note else '')
            except Exception as error:  # noqa: BLE001 - report every failure and keep going
                self.rows.append((name, False, f'{type(error).__name__}: {error}'))
                print('FAIL', name, '·', f'{type(error).__name__}: {error}')
                if os.getenv('QA_TRACE'):
                    traceback.print_exc()
            return fn
        return deco

    def finish(self):
        failed = [r for r in self.rows if not r[1]]
        print(f'\n{self.title}: {len(self.rows) - len(failed)}/{len(self.rows)} passed')
        for name, _, note in failed:
            print('  FAILED', name, note)
        sys.exit(1 if failed else 0)


def check(condition, message='assertion failed'):
    if not condition:
        raise AssertionError(message)


# ---------- static server with a switchable root ----------
class Site:
    def __init__(self, directory=None):
        self.dir = directory or make_copy()
        site = self

        class Handler(http.server.SimpleHTTPRequestHandler):
            def translate_path(self, path):
                return os.path.join(site.dir, os.path.normpath(path.split('?')[0].lstrip('/') or 'index.html'))

            def end_headers(self):
                self.send_header('Cache-Control', 'no-cache')
                super().end_headers()

            def log_message(self, *a):
                pass

        self.server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.url = f'http://127.0.0.1:{self.server.server_address[1]}/'
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop(self):
        self.server.shutdown()

    def edit(self, name, old, new):
        path = os.path.join(self.dir, name)
        text = open(path, encoding='utf-8').read()
        check(old in text, f'{name} does not contain {old!r}')
        open(path, 'w', encoding='utf-8').write(text.replace(old, new))


def make_copy():
    target = tempfile.mkdtemp(prefix='image-tools-site-')
    for name in APP_FILES:
        source = os.path.join(ROOT, name)
        (shutil.copytree if os.path.isdir(source) else shutil.copy)(source, os.path.join(target, name))
    return target


def launch(playwright):
    return playwright.chromium.launch(executable_path=os.getenv('IMAGE_TOOLS_CHROMIUM') or None, args=['--no-sandbox'])


# ---------- fixtures (Pillow only) ----------
def photo(width, height, detail=8, mix=.35, seed=1):
    """Smooth gradient plus blocky noise. detail=1 is incompressible, larger detail compresses well."""
    rng = random.Random(seed)
    base = Image.linear_gradient('L').resize((width, height), Image.BILINEAR)
    base = Image.merge('RGB', (base, base.transpose(Image.FLIP_TOP_BOTTOM), base.transpose(Image.FLIP_LEFT_RIGHT)))
    small = Image.frombytes('RGB', (max(1, width // detail), max(1, height // detail)), rng.randbytes(max(1, width // detail) * max(1, height // detail) * 3))
    return Image.blend(base, small.resize((width, height), Image.BILINEAR), mix)


R = lambda a, b=1: IFDRational(a, b)
SENTINELS = {
    'location': b'SentinelGpsMethod', 'datetime': b'2024:05:06 07:08:09', 'device': b'SentinelMakeCorp', 'deviceId': b'SentinelBodySerial123',
    'author': b'SentinelArtistName', 'copyright': b'SentinelCopyright2024', 'editHistory': b'SentinelSoftware99',
    'descriptionTags': b'SentinelDescriptionText', 'makerNote': b'SentinelMakerNoteBlob', 'other': b'SentinelJpegComment',
}
CATEGORIES = ['location', 'datetime', 'device', 'deviceId', 'cameraSettings', 'author', 'copyright', 'editHistory', 'descriptionTags', 'thumbnail', 'makerNote', 'other']
DEFAULT_REMOVE = [[1, 0, 0, 1, 0, 1, 0, 1, 1, 1, 1, 1], [1] * 12, [1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], [1, 0, 0, 1, 0, 1, 0, 1, 1, 1, 1, 0]]


def rich_exif(orientation=1):
    ex = Image.Exif()
    ex[0x010F] = 'SentinelMakeCorp'; ex[0x0110] = 'SentinelModelX1'; ex[0x0131] = 'SentinelSoftware99'; ex[0x0132] = '2024:05:06 07:08:11'
    ex[0x013B] = 'SentinelArtistName'; ex[0x8298] = 'SentinelCopyright2024'; ex[0x010E] = 'SentinelDescriptionText'; ex[0x0112] = orientation
    e = ex.get_ifd(0x8769)
    e[0x9003] = '2024:05:06 07:08:09'; e[0x9011] = '+09:00'; e[0x829A] = R(1, 250); e[0x829D] = R(18, 10); e[0x8827] = 200
    e[0xA431] = 'SentinelBodySerial123'; e[0x927C] = b'SentinelMakerNoteBlob-0123456789abcdef'
    g = ex.get_ifd(0x8825)
    g[1] = 'N'; g[2] = (R(37), R(30), R(0)); g[3] = 'E'; g[4] = (R(127), R(1), R(0)); g[27] = b'ASCII\0\0\0SentinelGpsMethod'
    return ex


def jpeg_bytes(width=600, height=400, detail=8, mix=.35, quality=90, orientation=1, comment=True, seed=1):
    out = io.BytesIO()
    kwargs = {'comment': b'SentinelJpegComment'} if comment else {}
    photo(width, height, detail, mix, seed).save(out, 'JPEG', quality=quality, exif=rich_exif(orientation).tobytes(), **kwargs)
    return out.getvalue()


def png_bytes(width=300, height=200, alpha=True, exif=True):
    out = io.BytesIO()
    image = photo(width, height, 8)
    if alpha:
        image.putalpha(Image.linear_gradient('L').resize((width, height)))
    image.save(out, 'PNG', **({'exif': rich_exif().tobytes()} if exif else {}))
    return out.getvalue()


def webp_bytes(width=400, height=300, lossless=False):
    out = io.BytesIO()
    photo(width, height, 8).save(out, 'WEBP', quality=80, lossless=lossless, exif=rich_exif().tobytes())
    return out.getvalue()


def apng_bytes():
    out = io.BytesIO()
    frames = [photo(120, 90, 8, seed=s) for s in (1, 2, 3)]
    frames[0].save(out, 'PNG', save_all=True, append_images=frames[1:], duration=100, loop=0)
    return out.getvalue()


def animated_webp_bytes():
    out = io.BytesIO()
    frames = [photo(120, 90, 8, seed=s) for s in (1, 2, 3)]
    frames[0].save(out, 'WEBP', save_all=True, append_images=frames[1:], duration=100, loop=0, lossless=True)
    return out.getvalue()


def file(name, data, mime=None):
    mime = mime or ('image/png' if name.endswith('.png') else 'image/webp' if name.endswith('.webp') else 'image/jpeg')
    return {'name': name, 'mimeType': mime, 'buffer': data}


def present(data):
    """Which sentinel categories are still inside the bytes (independent of the app's own parser)."""
    found = {c: s in data for c, s in SENTINELS.items()}
    try:
        exif = Image.open(io.BytesIO(data)).getexif()
        found['location'] = found['location'] or bool(exif.get_ifd(0x8825))
        found['cameraSettings'] = any(t in exif.get_ifd(0x8769) for t in (0x829A, 0x829D, 0x8827))
    except Exception:  # noqa: BLE001
        found['cameraSettings'] = False
    found['timezone'] = b'+09:00' in data
    found['thumbnail'] = False
    return found


def same_pixels(a, b):
    ia, ib = Image.open(io.BytesIO(a)), Image.open(io.BytesIO(b))
    ia.load(); ib.load()
    return ia.size == ib.size and ImageChops.difference(ia.convert('RGBA'), ib.convert('RGBA')).getbbox() is None


# ---------- page helpers ----------
def open_page(browser, url, width=390, height=800, offline_ok=True, **context):
    ctx = browser.new_context(viewport={'width': width, 'height': height}, is_mobile=True, has_touch=True, accept_downloads=True, **context)
    page = ctx.new_page()
    page.set_default_timeout(60000)
    page.errors, page.dialogs, page.accept = [], [], True
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    page.on('console', lambda m: page.errors.append('console:' + m.text) if m.type == 'error' else None)

    def on_dialog(dialog):
        page.dialogs.append(dialog.message)
        dialog.accept() if page.accept else dialog.dismiss()

    page.on('dialog', on_dialog)
    page.goto(url)
    return ctx, page


def set_preset(page, index):
    page.locator('#presets label').nth(index).click()


def set_privacy(page, values):
    page.evaluate("document.getElementById('privacy').open = true")
    boxes = page.locator('#privacyGrid input')
    for i, value in enumerate(values):  # programmatic click: the fixed footer can cover the box and swallow a real click
        boxes.nth(i).evaluate('(e, v) => { if (e.checked !== v) e.click(); }', bool(value))
    check([int(v) for v in get_privacy(page)] == [int(bool(v)) for v in values], 'privacy checkboxes did not take the requested state')


def get_privacy(page):
    return page.evaluate("[...document.querySelectorAll('#privacyGrid input')].map(x => x.checked)")


def set_mode(page, mode, size=None, unit='KB'):
    page.locator(f'input[name=mode][value={mode}]').evaluate('e => e.click()')
    if size is not None:
        page.locator('#size').fill(str(size))
        page.locator('#unit').select_option(unit)


def wait_idle(page):
    page.wait_for_function("() => !document.querySelector('#run').disabled && !/처리 중/.test(document.querySelector('#report').textContent) && !document.querySelector('#retry').disabled")


def run(page, files=None):
    if files is not None:
        page.locator('#files').set_input_files(files)
    page.locator('#run').click()
    wait_idle(page)


def items(page):
    return page.locator('#items .result-file').all_inner_texts()


def errors(page):
    return page.locator('#errors').inner_text()


def save(page):
    with page.expect_download() as download:
        page.locator('#save').click()
    path = download.value.path()
    return download.value.suggested_filename, open(path, 'rb').read()


def zip_members(data):
    archive = zipfile.ZipFile(io.BytesIO(data))
    check(archive.testzip() is None, 'ZIP CRC error')
    return {info.filename: archive.read(info) for info in archive.infolist()}, archive


def kb(text):
    """'188.3 KB' / '2.12 MB' / '900 B' -> bytes (approximate, as displayed)."""
    import re
    m = re.search(r'([\d.]+) (B|KB|MB)', text)
    return float(m.group(1)) * {'B': 1, 'KB': 1000, 'MB': 1000000}[m.group(2)]
