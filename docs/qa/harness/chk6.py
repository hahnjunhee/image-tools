import struct, io, hashlib, zlib
from PIL import Image, ImageChops
def jpeg_img(b):
    out=[];i=2
    while i<len(b):
        assert b[i]==0xff; m=b[i+1]
        if m==0xd9: break
        L=struct.unpack('>H',b[i+2:i+4])[0]
        if m in (0xc0,0xc1,0xc2,0xc4,0xdb,0xdd): out.append(b[i:i+2+L])
        if m==0xda:
            j=i+2+L
            while True:
                j=b.index(b'\xff',j)
                if b[j+1]==0 or 0xd0<=b[j+1]<=0xd7: j+=2; continue
                break
            out.append(b[i:j]); i=j; continue
        i+=2+L
    return hashlib.sha256(b''.join(out)).hexdigest()
def png_img(b):
    i=8;out=[]
    while i<len(b):
        L,t=struct.unpack('>I4s',b[i:i+8])
        if t in (b'IHDR',b'PLTE',b'tRNS',b'IDAT',b'gAMA',b'cHRM',b'sRGB',b'iCCP',b'sBIT',b'pHYs',b'bKGD'): out.append(t+b[i+8:i+8+L])
        i+=12+L
    return hashlib.sha256(b''.join(out)).hexdigest(), [o[:4] for o in out]
def webp_img(b):
    i=12;out=[]
    while i<len(b):
        t=b[i:i+4];L=struct.unpack('<I',b[i+4:i+8])[0]
        if t in (b'VP8 ',b'VP8L',b'ALPH',b'ICCP'): out.append(t+b[i+8:i+8+L])
        i+=8+L+(L&1)
    return hashlib.sha256(b''.join(out)).hexdigest()
for f,fn in [('rich.jpg',jpeg_img),('rich.png',png_img),('rich.webp',webp_img),('rich-ll.webp',webp_img),('alpha.png',png_img)]:
    a=open('fx/'+f,'rb').read(); b=open('out678/orig_'+f,'rb').read()
    ha,hb=fn(a),fn(b)
    ia,ib=Image.open(io.BytesIO(a)),Image.open(io.BytesIO(b))
    ia.load(); ib.load()
    same = ia.size==ib.size and ia.mode==ib.mode and ImageChops.difference(ia.convert('RGBA'),ib.convert('RGBA')).getbbox() is None
    print(f, 'imagedata-equal', ha==hb, '| pixels-equal', same, '| size', len(a),'->',len(b), '| orientation', ia.getexif().get(274), '->', ib.getexif().get(274), '| in-metadata-stripped-bytes', len(a)-len(b))
