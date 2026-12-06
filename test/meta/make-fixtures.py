# Generates small real-world-style fixtures with Pillow (an independent writer). Run: python3 test/meta/make-fixtures.py
import io, os, struct
from PIL import Image, ImageDraw, ExifTags
out = os.path.join(os.path.dirname(__file__), 'fixtures')
os.makedirs(out, exist_ok=True)

def base(w=48, h=32, alpha=False):
    im = Image.new('RGBA' if alpha else 'RGB', (w, h))
    px = im.load()
    for y in range(h):
        for x in range(w):
            px[x, y] = (x * 5 % 256, y * 7 % 256, (x * y) % 256) + ((128 + x * 3 % 128,) if alpha else ())
    ImageDraw.Draw(im).rectangle([4, 4, 20, 14], outline=(255, 255, 255))
    return im

from PIL.TiffImagePlugin import IFDRational
def rat(a, b=1): return IFDRational(a, b)
def rich_exif():
    ex = Image.Exif()
    ex[0x010F] = 'SentinelMakeCorp'
    ex[0x0110] = 'SentinelModelX1'
    ex[0x0131] = 'SentinelSoftware 9.9'
    ex[0x0132] = '2024:05:06 07:08:09'
    ex[0x013B] = 'SentinelArtistName'
    ex[0x8298] = 'SentinelCopyright 2024'
    ex[0x010E] = 'SentinelDescriptionText'
    ex[0x0112] = 6
    exif_ifd = ex.get_ifd(0x8769)
    exif_ifd[0x9003] = '2024:05:06 07:08:09'
    exif_ifd[0x9004] = '2024:05:06 07:08:10'
    exif_ifd[0x9011] = '+09:00'
    exif_ifd[0x829A] = rat(1, 250)
    exif_ifd[0x829D] = rat(18, 10)
    exif_ifd[0x8827] = 200
    exif_ifd[0xA431] = 'SentinelBodySerial123'
    exif_ifd[0xA434] = 'SentinelLensModel'
    exif_ifd[0xA430] = 'SentinelOwnerName'
    exif_ifd[0x9286] = b'ASCII\0\0\0SentinelUserComment'
    exif_ifd[0x927C] = b'SentinelMakerNoteBlob-0123456789abcdef'
    gps = ex.get_ifd(0x8825)
    gps[1] = 'N'; gps[2] = (rat(37), rat(30), rat(0)); gps[3] = 'E'; gps[4] = (rat(127), rat(1), rat(0)); gps[29] = '2024:05:06'
    return ex

def save(name, im, fmt, **kw):
    im.save(os.path.join(out, name), fmt, **kw)

ex = rich_exif()
save('rich.jpg', base(), 'JPEG', quality=90, exif=ex.tobytes(), comment=b'SentinelJpegComment')
im = base(); save('plain.jpg', im, 'JPEG', quality=90)
ex_noori = rich_exif(); ex_noori[0x0112] = 1
save('rich.png', base(alpha=True), 'PNG', exif=ex.tobytes())
save('rich.webp', base(alpha=True), 'WEBP', lossless=True, exif=ex.tobytes())
save('rich-lossy.webp', base(), 'WEBP', quality=80, exif=ex.tobytes())
save('plain.png', base(alpha=True), 'PNG')
save('plain.webp', base(alpha=True), 'WEBP', lossless=True)
# 16-bit grey PNG and palette PNG to check technical data survives
g = Image.new('I;16', (16, 16)); g.putdata([i * 256 for i in range(256)]); g.save(os.path.join(out, 'grey16.png'))
p = base().convert('P'); p.save(os.path.join(out, 'palette.png'))
print('ok', sorted(os.listdir(out)))
