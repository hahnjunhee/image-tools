import io, random, zipfile
import os
from PIL import Image
from playwright.sync_api import sync_playwright
raw = random.Random(42).randbytes(960*640*3)
photo = Image.frombytes('RGB', (960,640), raw)
exif = photo.getexif()
exif[274] = 6
exif[315] = 'Private Person'
data = io.BytesIO()
photo.save(data, 'JPEG', quality=94, exif=exif)
def fixture(name, payload=None):
    return {'name':name,'mimeType':'image/jpeg','buffer':data.getvalue() if payload is None else payload}
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.getenv('IMAGE_TOOLS_CHROMIUM'), args=['--no-sandbox'])
    context=browser.new_context(viewport={'width':360,'height':780}, is_mobile=True, has_touch=True, accept_downloads=True)
    page=context.new_page()
    page.set_default_timeout(5000)
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    url=os.getenv('IMAGE_TOOLS_TEST_URL', 'http://127.0.0.1:8768/')
    page.goto(url)
    page.wait_for_function('() => navigator.serviceWorker.controller')
    assert page.locator('#presets input').count()==6
    assert page.evaluate('document.documentElement.scrollWidth === innerWidth')
    assert page.locator('footer').evaluate('(e) => Math.abs(e.getBoundingClientRect().bottom - innerHeight) < 1')
    cdp=context.new_cdp_session(page)
    print('PWA installability',cdp.send('Page.getInstallabilityErrors'))
    def run(expected):
        page.locator('#run').click()
        page.wait_for_function('(text) => document.querySelector("#report").textContent.includes(text)',arg=expected)
    def save():
        with page.expect_download() as download:
            page.locator('#save').click()
        return download.value.path()
    page.locator('#files').set_input_files(fixture('원본.jpg'))
    run('1장 완료')
    saved=Image.open(save())
    assert saved.size == (640,960)
    assert not saved.getexif() and 'xmp' not in saved.info
    print('Auto, EXIF orientation and metadata removal passed')
    page.get_by_text('장당 제한',exact=True).click()
    page.locator('#size').fill('170')
    run('1장 완료')
    assert save().stat().st_size <= 170*1024
    page.locator('#size').fill('0.001')
    run('0장 완료')
    assert page.locator('#save').is_disabled()
    assert '최소 화질' in page.locator('#errors').inner_text()
    print('Per-image limit and impossible limit passed')
    page.get_by_text('전체 제한',exact=True).click()
    page.locator('#size').fill('0.40')
    page.locator('#unit').select_option('MB')
    page.locator('#files').set_input_files([fixture('사진.jpg'),fixture('사진.jpg'),fixture('bad.jpg',b'broken')])
    run('2장 완료 · 1장 제외')
    with zipfile.ZipFile(save()) as archive:
        assert archive.testzip() is None
        assert archive.namelist()==['사진.webp','사진-2.webp']
        assert sum(item.file_size for item in archive.infolist())<=int(.40*1048576)
    print('Batch budget in MB, exception, UTF-8 ZIP and duplicate names passed')
    context.set_offline(True)
    page.reload()
    page.locator('#files').set_input_files(fixture('offline.jpg'))
    page.get_by_text('파일명 변경',exact=True).click()
    page.locator('#prefix').fill('여행')
    page.get_by_text('고급 설정',exact=True).click()
    page.locator('#format').select_option('image/jpeg')
    page.locator('#side').fill('400')
    run('1장 완료')
    with page.expect_download() as download:
        page.locator('#save').click()
    assert download.value.suggested_filename=='여행-01.jpg'
    assert max(Image.open(download.value.path()).size)==400
    assert not errors,errors
    print('Offline reload, offline compression/save, filename and advanced overrides passed')
