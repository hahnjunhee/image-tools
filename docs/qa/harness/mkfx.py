import io, struct, piexif, numpy as np
from PIL import Image, ImageFilter
from PIL.PngImagePlugin import PngInfo
rng = np.random.default_rng(7)
def photo(w, h, alpha=False, noise=22):
    y, x = np.mgrid[0:h, 0:w]
    r = (128 + 100*np.sin(x/97.0) * np.cos(y/131.0)).astype(float)
    g = (128 + 100*np.sin((x+y)/173.0)).astype(float)
    b = (128 + 100*np.cos(x/59.0 + y/211.0)).astype(float)
    a = np.stack([r, g, b], -1) + rng.normal(0, noise, (h, w, 3))
    im = Image.fromarray(np.clip(a, 0, 255).astype('uint8'), 'RGB')
    if alpha:
        al = Image.fromarray((np.clip(128 + 127*np.sin(x/40.0), 0, 255)).astype('uint8'), 'L')
        im.putalpha(al)
    return im
R = lambda a, b=1: (a, b)
def exif_bytes(ori=6, thumb=True):
    zero = {
        piexif.ImageIFD.Make: b'SentinelMakeCorp', piexif.ImageIFD.Model: b'SentinelModelX1',
        piexif.ImageIFD.Software: b'SentinelSoftware99', piexif.ImageIFD.DateTime: b'2024:05:06 07:08:09',
        piexif.ImageIFD.Artist: b'SentinelArtistName', piexif.ImageIFD.Copyright: b'SentinelCopyright2024',
        piexif.ImageIFD.ImageDescription: b'SentinelDescriptionText', piexif.ImageIFD.Orientation: ori}
    ex = {
        piexif.ExifIFD.DateTimeOriginal: b'2024:05:06 07:08:09', piexif.ExifIFD.DateTimeDigitized: b'2024:05:06 07:08:10',
        piexif.ExifIFD.OffsetTimeOriginal: b'+09:00',
        piexif.ExifIFD.ExposureTime: R(1, 250), piexif.ExifIFD.FNumber: R(18, 10), piexif.ExifIFD.ISOSpeedRatings: 200,
        piexif.ExifIFD.BodySerialNumber: b'SentinelBodySerial123', piexif.ExifIFD.LensModel: b'SentinelLensModel',
        piexif.ExifIFD.CameraOwnerName: b'SentinelOwnerName',
        piexif.ExifIFD.UserComment: b'ASCII\0\0\0SentinelUserComment',
        piexif.ExifIFD.MakerNote: b'SentinelMakerNoteBlob-0123456789abcdef'}
    gps = {piexif.GPSIFD.GPSLatitudeRef: b'N', piexif.GPSIFD.GPSLatitude: (R(37), R(30), R(0)),
           piexif.GPSIFD.GPSLongitudeRef: b'E', piexif.GPSIFD.GPSLongitude: (R(127), R(1), R(0)),
           piexif.GPSIFD.GPSProcessingMethod: b'ASCII\0\0\0SentinelGpsMethod'}
    d = {'0th': zero, 'Exif': ex, 'GPS': gps, '1st': {}, 'thumbnail': None}
    if thumb:
        t = io.BytesIO(); Image.new('RGB', (16, 12), (200, 30, 30)).save(t, 'JPEG')
        d['1st'] = {piexif.ImageIFD.Compression: 6, piexif.ImageIFD.XResolution: R(72), piexif.ImageIFD.YResolution: R(72)}
        d['thumbnail'] = t.getvalue()
    return piexif.dump(d)
XMP = b'''<?xpacket begin="\xef\xbb\xbf" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:xmpRights="http://ns.adobe.com/xap/1.0/rights/" xmp:CreatorTool="SentinelXmpTool" xmp:CreateDate="2024-05-06T07:08:09+09:00"><dc:creator><rdf:Seq><rdf:li>SentinelXmpCreator</rdf:li></rdf:Seq></dc:creator><dc:description><rdf:Alt><rdf:li xml:lang="x-default">SentinelXmpDescription</rdf:li></rdf:Alt></dc:description><dc:subject><rdf:Bag><rdf:li>SentinelXmpKeyword</rdf:li></rdf:Bag></dc:subject><dc:rights><rdf:Alt><rdf:li xml:lang="x-default">SentinelXmpRights</rdf:li></rdf:Alt></dc:rights></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>'''
def iim(rec, ds, val): return bytes([0x1c, rec, ds]) + struct.pack('>H', len(val)) + val
IPTC = iim(2, 80, b'SentinelIptcByline') + iim(2, 116, b'SentinelIptcCopyright') + iim(2, 120, b'SentinelIptcCaption') + iim(2, 25, b'SentinelIptcKeyword') + iim(2, 90, b'SentinelIptcCity')
def seg(marker, payload): return bytes([0xff, marker]) + struct.pack('>H', len(payload) + 2) + payload
def rich_jpeg(w, h, ori=6, q=92, noise=22, name=None, thumb=True):
    im = photo(w, h, noise=noise); b = io.BytesIO(); im.save(b, 'JPEG', quality=q, exif=exif_bytes(ori, thumb)); d = b.getvalue()
    # insert XMP, Photoshop/IPTC, COM after SOI+APP1(exif)
    i = 2
    while d[i] == 0xff and d[i+1] in (0xe0, 0xe1):
        i += 2 + struct.unpack('>H', d[i+2:i+4])[0]
    extra = seg(0xe1, b'http://ns.adobe.com/xap/1.0/\0' + XMP) + seg(0xed, b'Photoshop 3.0\0' + b'8BIM' + b'\x04\x04' + b'\0\0' + struct.pack('>I', len(IPTC)) + IPTC + (b'\0' if len(IPTC) % 2 else b'')) + seg(0xfe, b'SentinelJpegComment')
    d = d[:i] + extra + d[i:]
    if name: open('fx/' + name, 'wb').write(d)
    return d
def rich_png(w, h, name):
    im = photo(w, h, alpha=True); info = PngInfo()
    info.add_text('Author', 'SentinelPngAuthor'); info.add_text('Software', 'SentinelPngSoftware'); info.add_text('Description', 'SentinelPngDescription')
    info.add_itxt('XML:com.adobe.xmp', XMP.decode('utf-8', 'ignore'))
    im.save('fx/' + name, 'PNG', pnginfo=info, exif=exif_bytes(1, False))
def rich_webp(w, h, name, lossless=False):
    im = photo(w, h, alpha=lossless)
    im.save('fx/' + name, 'WEBP', quality=85, lossless=lossless, exif=exif_bytes(1, False), xmp=XMP)
rich_jpeg(1200, 900, 6, name='rich.jpg')
rich_jpeg(4000, 3000, 1, q=95, noise=30, name='big.jpg')       # large, hard to hit 500KB w/o resizing
rich_jpeg(3000, 2000, 1, q=92, noise=60, name='noisy.jpg')     # very noisy -> forces over-limit under strict floor
for i in range(4): rich_jpeg(2400 + i*100, 1600, 1, q=92, noise=20 + i*8, name=f'm{i}.jpg')
rich_png(1000, 700, 'rich.png'); rich_webp(1000, 700, 'rich.webp'); rich_webp(600, 400, 'rich-ll.webp', True)
photo(300, 200, alpha=True).save('fx/alpha.png')
open('fx/corrupt.jpg', 'wb').write(b'\xff\xd8\xff\xe1\x00\x10Exif\0\0broken')
open('fx/notimg.jpg', 'wb').write(b'hello world, not an image at all')
print('done')
