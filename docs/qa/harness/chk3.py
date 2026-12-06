import json, io, piexif, sys
from PIL import Image
OUT='out3/'
M=json.load(open(OUT+'manifest.json')); UI=json.load(open(OUT+'ui-defaults.json'))
CATS=['location','datetime','device','deviceId','cameraSettings','author','copyright','editHistory','descriptionTags','thumbnail','makerNote','other']
DEF=[[1,0,0,1,0,1,0,1,1,1,1,1],[1]*12,[1,0,1,1,1,1,1,1,1,1,1,1],[1,0,0,1,0,1,0,1,1,1,1,0]]
print('UI defaults == plan v1.2:',[ [int(x) for x in u]==d for u,d in zip(UI,DEF)], 'removed counts',[sum(u) for u in UI])
S={'location':[b'SentinelGpsMethod'],'datetime':[b'2024:05:06 07:08:09',b'2024-05-06T07:08'],'device':[b'SentinelMakeCorp',b'SentinelModelX1',b'SentinelLensModel'],
 'deviceId':[b'SentinelBodySerial123'],'author':[b'SentinelArtistName',b'SentinelOwnerName',b'SentinelXmpCreator',b'SentinelIptcByline',b'SentinelPngAuthor'],
 'copyright':[b'SentinelCopyright2024',b'SentinelXmpRights',b'SentinelIptcCopyright'],'editHistory':[b'SentinelSoftware99',b'SentinelXmpTool',b'SentinelPngSoftware'],
 'descriptionTags':[b'SentinelDescriptionText',b'SentinelUserComment',b'SentinelXmpDescription',b'SentinelXmpKeyword',b'SentinelIptcCaption',b'SentinelIptcKeyword',b'SentinelPngDescription'],
 'makerNote':[b'SentinelMakerNoteBlob'],'other':[b'SentinelJpegComment',b'SentinelIptcCity']}
def present(b):
    r={c:any(s in b for s in S.get(c,[])) for c in CATS}
    # structured checks via independent parsers
    try:
        ex=piexif.load(b)
        if ex['GPS']: r['location']=True
        e=ex['Exif']
        if any(t in e for t in (33434,33437,34855)): r['cameraSettings']=True
        if ex.get('thumbnail'): r['thumbnail']=True
    except Exception: pass
    try:
        im=Image.open(io.BytesIO(b)); g=im.getexif()
        if g.get_ifd(0x8825): r['location']=True
        ei=g.get_ifd(0x8769)
        if any(t in ei for t in (0x829A,0x829D,0x8827)): r['cameraSettings']=True
    except Exception: pass
    # PNG tEXt keys / XMP also covered by byte search
    r['tz']= b'+09:00' in b
    return r
bad=[]; notes=[]
for m in M:
    p=m['p']; tag=m['tag']
    if 'out' not in m: bad.append((tag,'NO OUTPUT',m['errors'][:100])); continue
    b=open(OUT+m['out'],'rb').read(); pr=present(b)
    vals=m['vals']
    if pr['tz']: bad.append((tag,'TIMEZONE LEAK'))
    fails=[]; lost=[]
    for i,c in enumerate(CATS):
        if vals[i] and pr[c]: fails.append(c)          # marked remove but present
        if (not vals[i]) and not pr[c]: lost.append(c)  # marked keep but absent
    if fails: bad.append((tag,'REMOVE-LEAK',fails))
    if lost: notes.append((tag,m['file'],'keep-but-absent',lost,m['rep']))
    if p==3 and m['file']=='rich.jpg':
        try: im=Image.open(io.BytesIO(b)); 
        except Exception as e: bad.append((tag,'unreadable',str(e)))
print('runs',len(M),'| REMOVE LEAKS / failures:',len(bad)); [print(' ',x) for x in bad]
print('keep-but-absent (preservation loss) cases:',len(notes))
for n in notes[:80]: print(' ',n)
