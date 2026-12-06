// XMP packet analysis and minimal rebuild. Regex/tokenizer based on purpose (no DOMParser in workers/node).
const URI_CANON = {
  'http://ns.adobe.com/exif/1.0/': 'exif', 'http://ns.adobe.com/tiff/1.0/': 'tiff', 'http://ns.adobe.com/xap/1.0/': 'xmp',
  'http://purl.org/dc/elements/1.1/': 'dc', 'http://ns.adobe.com/photoshop/1.0/': 'photoshop', 'http://ns.adobe.com/xap/1.0/mm/': 'xmpMM',
  'http://ns.adobe.com/exif/1.0/aux/': 'aux', 'http://cipa.jp/exif/1.0/': 'exifEX', 'http://ns.adobe.com/camera-raw-settings/1.0/': 'crs',
  'http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/': 'Iptc4xmpCore', 'http://iptc.org/std/Iptc4xmpExt/2008-02-29/': 'Iptc4xmpExt',
  'http://ns.adobe.com/xap/1.0/rights/': 'xmpRights', 'http://ns.adobe.com/xap/1.0/g/img/': 'xmpGImg',
  'http://ns.adobe.com/xap/1.0/sType/ResourceEvent#': 'stEvt', 'http://ns.adobe.com/xap/1.0/sType/ResourceRef#': 'stRef',
  'http://ns.adobe.com/hdr-gain-map/1.0/': 'hdrgm', 'http://ns.google.com/photos/1.0/camera/': 'GCamera',
  'http://ns.google.com/photos/1.0/container/': 'Container', 'http://ns.google.com/photos/1.0/container/item/': 'Item',
  'http://www.metadataworkinggroup.com/schemas/regions/': 'mwg-rs', 'http://ns.microsoft.com/photo/1.2/': 'MP',
  'http://ns.adobe.com/lightroom/1.0/': 'lr', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#': 'rdf', 'adobe:ns:meta/': 'x',
};
const DATE_NAMES = new Set(['exif:DateTimeOriginal', 'exif:DateTimeDigitized', 'xmp:CreateDate', 'photoshop:DateCreated']);
const TECH = new Set(['tiff:Orientation', 'tiff:XResolution', 'tiff:YResolution', 'tiff:ResolutionUnit', 'tiff:ImageWidth', 'tiff:ImageLength', 'tiff:BitsPerSample',
  'tiff:Compression', 'tiff:PhotometricInterpretation', 'tiff:SamplesPerPixel', 'tiff:YCbCrPositioning', 'exif:ColorSpace', 'exif:PixelXDimension', 'exif:PixelYDimension',
  'exif:ExifVersion', 'exif:FlashpixVersion', 'exif:ComponentsConfiguration', 'dc:format', 'photoshop:ColorMode', 'photoshop:ICCProfile', 'xmp:Rating']);
const PROTECTED = new Set(['tiff:Orientation', 'tiff:XResolution', 'tiff:YResolution', 'tiff:ResolutionUnit']);
const CAMERA = new Set(['exif:ExposureTime', 'exif:FNumber', 'exif:FocalLength', 'exif:FocalLengthIn35mmFilm', 'exif:ExposureProgram', 'exif:MeteringMode', 'exif:WhiteBalance', 'exif:ExposureBiasValue',
  'exif:ApertureValue', 'exif:ShutterSpeedValue', 'exif:BrightnessValue', 'exif:SceneCaptureType', 'exif:ISOSpeedRatings', 'exif:Flash', 'exif:LightSource', 'exif:SubjectDistance', 'exif:DigitalZoomRatio', 'exif:MaxApertureValue', 'exif:SensingMethod', 'exif:ExposureMode', 'exif:GainControl', 'exif:Contrast', 'exif:Saturation', 'exif:Sharpness']);
// Scalar values that may be rewritten into a fresh packet.
const REBUILD_SCALAR = new Set(['dc:rights', ...DATE_NAMES, 'tiff:Make', 'tiff:Model', 'exifEX:LensModel', 'exifEX:LensMake', ...PROTECTED, ...[...CAMERA].filter((n) => n !== 'exif:ISOSpeedRatings' && n !== 'exif:Flash')]);

export function classifyXmp(canonName, canon) {
  if (canonName === 'exif:GPSVersionID' || canonName.startsWith('exif:GPS')) return { category: 'location' };
  if (DATE_NAMES.has(canonName)) return { category: 'datetime', date: true };
  if (canonName === 'xmp:ModifyDate' || canonName === 'xmp:MetadataDate' || canonName === 'xmp:CreatorTool') return { category: 'editHistory' };
  if (PROTECTED.has(canonName)) return { category: null, protected: true };
  if (TECH.has(canonName)) return { category: null };
  if (canonName === 'tiff:Make' || canonName === 'tiff:Model' || canonName === 'exifEX:LensModel' || canonName === 'exifEX:LensMake' || canonName === 'exifEX:LensSpecification' || canon === 'aux' && /^(Lens|LensInfo|Firmware|LensID|Flash)$/.test(canonName.slice(4))) return { category: 'device' };
  if (/^(aux:(SerialNumber|LensSerialNumber|ImageNumber)|exifEX:(BodySerialNumber|LensSerialNumber|ImageUniqueID)|exif:ImageUniqueID)$/.test(canonName)) return { category: 'deviceId' };
  if (canonName === 'aux:OwnerName' || canonName === 'exifEX:CameraOwnerName' || canonName === 'exifEX:Photographer' || canonName === 'tiff:Artist' || canonName === 'dc:creator' || canonName === 'photoshop:Credit' || canonName === 'photoshop:Source' || canonName === 'photoshop:AuthorsPosition' || canonName === 'photoshop:CaptionWriter' || canon === 'Iptc4xmpCore' && /Creator/.test(canonName) || canonName === 'xmpRights:Owner') return { category: 'author' };
  if (canonName === 'dc:rights' || canonName === 'tiff:Copyright' || canonName === 'xmpRights:UsageTerms' || canonName === 'xmpRights:WebStatement' || canonName === 'xmpRights:Marked') return { category: 'copyright' };
  if (canonName === 'exif:UserComment') return { category: 'descriptionTags' };
  if (CAMERA.has(canonName) || canon === 'exif' && !TECH.has(canonName)) return { category: 'cameraSettings' };
  if (canon === 'photoshop' && /^(City|State|Country)$/.test(canonName.slice(10)) || canon === 'Iptc4xmpCore' && /Location|CountryCode/.test(canonName) || canon === 'Iptc4xmpExt' && /Location/.test(canonName)) return { category: 'location' };
  if (['dc:description', 'dc:title', 'dc:subject', 'tiff:ImageDescription', 'photoshop:Headline', 'photoshop:Instructions', 'photoshop:Category', 'photoshop:SupplementalCategories', 'xmp:Label', 'xmp:Nickname', 'xmp:Identifier'].includes(canonName) || canon === 'mwg-rs' || canon === 'MP') return { category: 'descriptionTags' };
  if (canon === 'xmpMM' || canon === 'crs' || canon === 'lr' || canon === 'stEvt' || canon === 'stRef') return { category: 'editHistory' };
  if (canon === 'xmpGImg' || canonName === 'xmp:Thumbnails') return { category: 'thumbnail' };
  if (canon === 'hdrgm') return { category: 'other', special: 'ultra-hdr' };
  if (canon === 'GCamera' || canon === 'Container' || canon === 'Item') return { category: 'other', special: /Micro|Motion|Video|Container|Item/.test(canonName) ? 'motion-photo' : null };
  if (canon === 'photoshop' && /^(DateCreated)$/.test(canonName.slice(10))) return { category: 'datetime', date: true };
  return { category: 'other' };
}

export const decodeEntities = (s) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, g) => {
  if (g[0] === '#') { const cp = g[1] === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10); return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : ''; }
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[g];
});
export const escapeXml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

export function parseXmp(bytes) {
  const res = { ok: false, malformed: false, props: [], special: [], hasXpacket: false };
  let text;
  try { text = new TextDecoder('utf-8', { fatal: false }).decode(bytes); } catch { res.malformed = true; return res; }
  if (!/<x:xmpmeta|<rdf:RDF/.test(text)) { res.malformed = true; return res; }
  const nsMap = {};
  for (const m of text.matchAll(/xmlns:([\w.-]+)\s*=\s*"([^"]*)"/g)) nsMap[m[1]] = m[2];
  const canonOf = (prefix) => { const uri = nsMap[prefix]; return URI_CANON[uri] || (uri ? `ext:${uri}` : prefix); };
  const add = (prefix, name, value, scalar) => {
    const canon = canonOf(prefix);
    const canonName = `${canon}:${name}`;
    const cls = classifyXmp(canonName, canon);
    if (cls.special) res.special.push(cls.special);
    res.props.push({ canon, name, canonName, value, scalar, ...cls });
  };
  // attributes of rdf:Description
  for (const m of text.matchAll(/<rdf:Description\b([^>]*)>/g)) {
    for (const a of m[1].matchAll(/([A-Za-z_][\w.-]*):([A-Za-z_][\w.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      if (a[1] === 'xmlns' || a[1] === 'xml' || (a[1] === 'rdf' && (a[2] === 'about' || a[2] === 'parseType'))) continue;
      add(a[1], a[2], decodeEntities(a[3] ?? a[4] ?? ''), true);
    }
  }
  // child property elements of rdf:Description
  const stack = [];
  const tag = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([A-Za-z_][\w.-]*):([A-Za-z_][\w.-]*)([^>]*?)(\/?)>/g;
  let m, depthDesc = -1, current = null;
  while ((m = tag.exec(text))) {
    if (m[2] === undefined) continue;
    const [, close, prefix, name, , selfClose] = m;
    const full = `${prefix}:${name}`;
    if (!close) {
      if (full === 'rdf:Description') depthDesc = stack.length;
      if (depthDesc >= 0 && stack.length === depthDesc + 1 && !prefix.startsWith('rdf') && full !== 'rdf:Description') {
        current = { prefix, name, start: tag.lastIndex, hasChild: false, liTexts: [] };
        if (selfClose) { add(prefix, name, '', true); current = null; }
      } else if (current && stack.length > depthDesc + 1) current.hasChild = true;
      if (!selfClose) stack.push(full);
    } else {
      stack.pop();
      if (current && stack.length === depthDesc + 1 && current.prefix === prefix && current.name === name) {
        const inner = text.slice(current.start, m.index);
        if (!current.hasChild) add(prefix, name, decodeEntities(inner.trim()), true);
        else {
          const li = /<rdf:li\b[^>]*>([^<]*)<\/rdf:li>/.exec(inner);
          add(prefix, name, li ? decodeEntities(li[1]) : '', false);
          res.props[res.props.length - 1].structured = true;
        }
        current = null;
      }
      if (full === 'rdf:Description') depthDesc = -1;
    }
  }
  res.ok = true;
  return res;
}

const stripTz = (v) => v.replace(/(Z|[+-]\d{2}:?\d{2})$/, '');
export const stripXmpTimezone = stripTz;
const DATE_OK = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/;

// Which props can be written into a fresh packet, given the set of categories to keep.
export function planXmpRebuild(props, keep, { dropProtected = false } = {}) {
  const write = [], failed = [];
  for (const p of props) {
    if (p.special) continue;
    const keepIt = p.category ? keep(p.category) : (p.protected && !dropProtected);
    if (!keepIt) continue;
    if (!REBUILD_SCALAR.has(p.canonName) || !p.scalar && p.canonName !== 'dc:rights') {
      if (p.category) failed.push({ category: p.category, reason: 'xmp-unsupported-property', detail: p.canonName });
      continue;
    }
    let value = p.value;
    if (p.date) { value = stripTz(value); if (!DATE_OK.test(value)) { failed.push({ category: 'datetime', reason: 'xmp-invalid-date', detail: p.canonName }); continue; } }
    if (p.category === 'cameraSettings' && !/^[0-9/.+\- ,]{1,32}$/.test(value)) { failed.push({ category: 'cameraSettings', reason: 'xmp-unexpected-value', detail: p.canonName }); continue; }
    write.push({ canonName: p.canonName, canon: p.canon, name: p.name, value });
  }
  const copyright = props.find((p) => p.canonName === 'dc:rights');
  if (copyright && keep('copyright') && !write.some((w) => w.canonName === 'dc:rights')) failed.push({ category: 'copyright', reason: 'xmp-unsupported-property', detail: 'dc:rights' });
  return { write, failed };
}

const NS_URI = Object.fromEntries(Object.entries(URI_CANON).map(([uri, c]) => [c, uri]));
export function buildXmp(write) {
  if (!write.length) return null;
  const canons = [...new Set(write.map((w) => w.canon))];
  const attrs = [], children = [];
  for (const w of write) {
    if (w.canonName === 'dc:rights') children.push(`<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(w.value)}</rdf:li></rdf:Alt></dc:rights>`);
    else attrs.push(`${w.canon}:${w.name}="${escapeXml(w.value)}"`);
  }
  const xmlns = canons.map((c) => `xmlns:${c}="${NS_URI[c]}"`).join(' ');
  const body = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" ${xmlns} ${attrs.join(' ')}>${children.join('')}</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;
  return new TextEncoder().encode(body);
}
