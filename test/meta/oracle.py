"""Independent cross-check with Pillow (and ImageMagick when present). Usage: oracle.py manifest.json
manifest: [{src, out, lossless, present:{"exif tag hex": value|null}, absent:[tag...], no_gps:bool, png_icc_same:bool}]"""
import json, subprocess, sys, shutil
from PIL import Image, ImageChops

TAGS_GPS = 0x8825
def tagint(t): return int(t, 16)

def pixels_equal(a, b):
    with Image.open(a) as x, Image.open(b) as y:
        x.load(); y.load()
        if x.size != y.size or x.mode != y.mode: return False, f'size/mode {x.size}{x.mode} vs {y.size}{y.mode}'
        diff = ImageChops.difference(x.convert('RGBA'), y.convert('RGBA')).getbbox()
        return diff is None, f'diff bbox {diff}'

def exif_of(path):
    with Image.open(path) as im:
        ex = im.getexif()
        flat = {int(k): v for k, v in ex.items()}
        for ifd in (0x8769, 0x8825, 0xA005):
            try:
                for k, v in ex.get_ifd(ifd).items(): flat[(ifd << 16) | int(k)] = v
            except Exception: pass
        return flat, dict(im.info), len(ex.get_ifd(TAGS_GPS)) if TAGS_GPS in ex else 0

results = []
for item in json.load(open(sys.argv[1])):
    r = {'name': item['name'], 'errors': []}
    try:
        if item.get('lossless'):
            ok, why = pixels_equal(item['src'], item['out'])
            if not ok: r['errors'].append('pixels differ: ' + why)
        flat, info, gps = exif_of(item['out'])
        for tag, expected in (item.get('present') or {}).items():
            key = tagint(tag)
            if key not in flat: r['errors'].append(f'tag {tag} missing')
            elif expected is not None and str(flat[key]).strip('\x00') != str(expected): r['errors'].append(f'tag {tag} = {flat[key]!r}, wanted {expected!r}')
        for tag in item.get('absent') or []:
            if tagint(tag) in flat: r['errors'].append(f'tag {tag} still present')
        if item.get('no_gps') and gps: r['errors'].append('GPS IFD still present')
        if item.get('icc_same'):
            with Image.open(item['src']) as a, Image.open(item['out']) as b:
                if a.info.get('icc_profile') != b.info.get('icc_profile'): r['errors'].append('ICC differs')
        if item.get('no_text'):
            with Image.open(item['out']) as im:
                bad = [k for k in im.info if k in item['no_text']]
                if bad: r['errors'].append(f'text keys remain: {bad}')
        im_bin = shutil.which('identify')
        if im_bin and item.get('no_gps'):
            out = subprocess.run([im_bin, '-format', '%[EXIF:*]', item['out']], capture_output=True, text=True).stdout
            if 'GPS' in out: r['errors'].append('ImageMagick still sees GPS tags')
            if item.get('absent_text') and any(s in out for s in item['absent_text']): r['errors'].append('ImageMagick sees removed text')
    except Exception as e:
        r['errors'].append(f'exception {e!r}')
    results.append(r)
print(json.dumps(results))
