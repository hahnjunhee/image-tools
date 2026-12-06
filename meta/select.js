// Decides, per block and per item, what is kept, rebuilt or removed under a policy.
import { classifyEntry, isCopyable, typeAllowed, techTypeOk, asciiValue } from './exif.js';
import { planXmpRebuild, stripXmpTimezone } from './xmp.js';
import { asciiAt } from './bytes.js';

const SAFE_UNKNOWN_TYPES = new Set([1, 2, 3, 5, 7, 8, 10]);
const orientationValue = (e, le) => (le ? e.data[0] | (e.data[1] << 8) : (e.data[0] << 8) | e.data[1]);
const TZ_TAIL = /\s*(GMT|UTC|Z|[+-]\d{2}:?\d{2})$/;

// lossless=true: file is rewritten in place (no re-encode). false: result is inserted into a fresh encode.
export function selectKeep(model, policy, lossless) {
  const keep = (c) => !policy.remove[c];
  const sel = {
    exif: null, xmp: null, iptc: null, simple: [], failed: [], written: new Set(), removed: new Set(),
    warnings: [], timezone: false,
  };
  const fail = (category, reason, detail) => {
    if (!sel.failed.some((f) => f.category === category && f.reason === reason && f.detail === detail)) sel.failed.push({ category, reason, detail });
  };
  const anyKept = Object.values(policy.remove).some((v) => !v);
  sel.fail = fail;

  // ---------- EXIF ----------
  const eb = model.exifBlock;
  if (eb) {
    const t = eb.tiff;
    const ex = { le: t.le, entries: [], thumbnail: null, verbatimOk: lossless && t.ok && !t.malformed, hasThumbEntries: false };
    sel.exif = ex;
    if (!t.ok) {
      if (anyKept) fail('other', 'exif-unreadable', 'EXIF 블록을 읽을 수 없어 유지하지 못했습니다');
    } else {
      if (t.malformed) { sel.warnings.push({ code: 'exif-malformed', message: 'EXIF 구조가 손상되어 읽을 수 있는 항목만 처리했습니다' }); if (anyKept) fail('other', 'exif-malformed', 'EXIF 일부를 읽을 수 없었습니다'); }
      const disp = [];
      for (const e of t.entries) {
        if (e.pointer) continue;
        const cls = classifyEntry(e);
        if (cls.category === null) {
          if (cls.flags === 'p' && lossless) {
            const valid = isCopyable(e) && techTypeOk(e) && (e.tag !== 0x0112 || (e.type === 3 && e.count === 1 && orientationValue(e, t.le) >= 1 && orientationValue(e, t.le) <= 8));
            if (valid) disp.push({ e, action: 'copy-tech' });
            else { disp.push({ e, action: 'fail', cat: null, reason: 'technical-tag-invalid' }); sel.warnings.push({ code: 'technical-tag-dropped', message: `기술 정보 0x${e.tag.toString(16)} 값이 올바르지 않아 제거했습니다` }); }
          }
          continue;
        }
        const cat = cls.category;
        if (cls.flags.includes('t')) { disp.push({ e, action: 'remove', cat, tz: true }); sel.timezone = true; continue; }
        if (!keep(cat)) { disp.push({ e, action: 'remove', cat }); sel.removed.add(cat); continue; }
        if (e.unreadable || !isCopyable(e)) { disp.push({ e, action: 'fail', cat, reason: 'exif-entry-unreadable' }); continue; }
        if (!typeAllowed(e, cat)) { disp.push({ e, action: 'fail', cat, reason: cat === 'datetime' ? 'invalid-datetime' : 'unexpected-value-type' }); continue; }
        if (cls.flags.includes('x') || cls.flags.includes('i')) { disp.push({ e, action: 'fail', cat, reason: 'embedded-block-dropped' }); continue; }
        disp.push({ e, action: 'copy', cat });
      }
      const loss = disp.some((d) => d.action === 'remove' || d.action === 'fail') || (!keep('thumbnail') && t.hasIfd1);
      if (loss) ex.verbatimOk = false;
      for (const d of disp) {
        if (d.action === 'fail') { if (d.cat) fail(d.cat, d.reason, `0x${d.e.tag.toString(16)}`); continue; }
        if (d.action === 'remove') { if (d.tz) sel.warnings.push({ code: 'timezone-removed', message: '시간대 정보를 제거했습니다' }); continue; }
        if (!ex.verbatimOk && d.cat === 'other' && !(SAFE_UNKNOWN_TYPES.has(d.e.type) && d.e.data.length <= 256)) { fail('other', 'unknown-tag-not-copyable', `0x${d.e.tag.toString(16)}`); continue; }
        if (!ex.verbatimOk && d.cat === 'makerNote') { fail('makerNote', 'makernote-offsets', '제조사 정보는 내부 위치 값에 의존해 재작성하면 깨집니다'); continue; }
        ex.entries.push(d.e);
        if (d.cat) sel.written.add(d.cat);
      }
      if (keep('thumbnail') && t.hasIfd1) { ex.thumbnail = t.thumbnail; if (t.entries.some((e) => e.ifd === 'ifd1')) sel.written.add('thumbnail'); }
      if (!keep('thumbnail') && t.hasIfd1) sel.removed.add('thumbnail');
      if (t.thumbnail && keep('thumbnail')) sel.warnings.push({ code: 'thumbnail-kept-unscanned', message: '유지한 내장 미리보기 안의 정보는 검사하지 않습니다' });
      if (ex.verbatimOk) for (const d of disp) if (d.cat) sel.written.add(d.cat);
    }
  }

  // ---------- XMP ----------
  const xb = model.xmpBlock;
  if (xb) {
    const p = xb.parsed;
    const xs = { write: [], verbatimOk: false };
    sel.xmp = xs;
    if (!p.ok || p.malformed) {
      if (anyKept) fail('other', 'xmp-unparseable', 'XMP를 해석할 수 없어 유지하지 못했습니다');
    } else {
      let loss = false;
      for (const prop of p.props) {
        if (prop.date && /(Z|[+-]\d{2}:?\d{2})$/.test(prop.value || '')) { loss = true; sel.timezone = true; sel.warnings.push({ code: 'timezone-removed', message: '시간대 정보를 제거했습니다' }); }
        if (prop.special === 'ultra-hdr' || prop.special === 'motion-photo') loss = true;
        if (prop.category && !keep(prop.category)) { loss = true; sel.removed.add(prop.category); }
      }
      xs.verbatimOk = lossless && !loss;
      if (xs.verbatimOk) { for (const prop of p.props) if (prop.category) sel.written.add(prop.category); }
      else {
        const plan = planXmpRebuild(p.props, keep, { dropProtected: !lossless });
        xs.write = plan.write;
        for (const f of plan.failed) fail(f.category, f.reason, f.detail);
        for (const w of plan.write) {
          const pr = p.props.find((q) => q.canonName === w.canonName);
          if (pr?.category) sel.written.add(pr.category);
        }
      }
    }
  }

  // ---------- IPTC / Photoshop ----------
  const ib = model.iptcBlock;
  if (ib) {
    const ps = ib.parsed;
    const is = { datasets: [], resources: [], verbatimOk: false };
    sel.iptc = is;
    if (ps.malformed) { if (anyKept) fail('other', 'iptc-unparseable', 'IPTC를 해석할 수 없어 유지하지 못했습니다'); }
    else {
      let loss = false;
      for (const d of ps.datasets) {
        if (d.category === null) { is.datasets.push(d); continue; }
        if (!keep(d.category)) { loss = true; sel.removed.add(d.category); continue; }
        if (d.category === 'datetime') {
          const text = String.fromCharCode(...d.value);
          const valid = d.ds === 55 || d.ds === 62 ? /^\d{8}$/.test(text) : /^\d{6}([+-]\d{4})?$/.test(text);
          if (!valid) { loss = true; fail('datetime', 'iptc-invalid-date', `2:${d.ds}`); continue; }
        }
        if (d.time && /[+-]\d{4}$/.test(String.fromCharCode(...d.value))) { loss = true; sel.timezone = true; sel.warnings.push({ code: 'timezone-removed', message: '시간대 정보를 제거했습니다' }); }
        is.datasets.push(d);
        sel.written.add(d.category);
      }
      for (const r of ps.resources) {
        if (r.id === 0x0404) continue;
        let cat = null;
        if (r.id === 0x0409 || r.id === 0x040c) cat = 'thumbnail';
        else if (r.id !== 0x03ed && r.id !== 0x040f && r.id !== 0x0421) cat = 'other';
        if (cat && !keep(cat)) { loss = true; sel.removed.add(cat); continue; }
        if (cat && !lossless) { fail(cat, 'photoshop-resource-not-carried', `8BIM 0x${r.id.toString(16)}`); continue; }
        if (!cat && !lossless) continue;
        is.resources.push(r);
        if (cat) sel.written.add(cat);
      }
      is.verbatimOk = lossless && !loss;
      if (!is.verbatimOk && !is.datasets.some((d) => d.category !== null)) is.datasets = [];
    }
  }

  // ---------- simple blocks (comments, text chunks, unknown segments, thumbnails) ----------
  for (const s of model.simple) {
    const d = { s, action: 'remove' };
    sel.simple.push(d);
    if (s.opaque) { sel.removed.add(s.category); if (keep(s.category)) fail(s.category, 'opaque-block-removed', s.keyword || s.kind); continue; }
    if (s.c2pa && !lossless) { sel.removed.add(s.category); sel.warnings.push({ code: 'c2pa-invalidated', message: 'C2PA(콘텐츠 자격 증명)는 재인코딩 후 유효하지 않아 제거했습니다' }); continue; }
    if (s.forced) { sel.removed.add(s.category); continue; }
    if (!keep(s.category)) { sel.removed.add(s.category); continue; }
    if (!lossless && !s.raw) { fail(s.category, 'not-carried-in-reencode', s.kind); continue; }
    d.action = 'keep';
    sel.written.add(s.category);
  }
  // C2PA signs the whole file: it can stay only when nothing else is modified.
  const c2pa = sel.simple.filter((d) => d.s.c2pa && d.action === 'keep');
  if (c2pa.length && (sel.timezone || sel.failed.length || [...sel.removed].length)) {
    for (const d of c2pa) d.action = 'remove';
    sel.removed.add('editHistory');
    sel.warnings.push({ code: 'c2pa-invalidated', message: 'C2PA(콘텐츠 자격 증명) 서명은 변경 후 유효하지 않아 제거했습니다' });
  } else if (c2pa.length) sel.warnings.push({ code: 'c2pa-kept-unmodified', message: 'C2PA가 있어 파일을 변경하지 않았습니다' });
  else if (lossless && model.simple.some((x) => x.c2pa && policy.remove.editHistory)) sel.warnings.push({ code: 'c2pa-removed', message: '편집 이력 제거 설정에 따라 C2PA를 제거했습니다' });
  return sel;
}

export function pngTextForKeep(bytes, simple) {
  // Rebuilds a Creation Time text chunk without its time zone; other text stays verbatim.
  if (simple.kind === 'png-text' && simple.category === 'datetime' && simple.ref.type === 'tEXt') {
    const start = simple.ref.dataStart + simple.keyword.length + 1;
    const value = asciiAt(bytes, start, simple.ref.dataEnd - start);
    if (TZ_TAIL.test(value)) return { keyword: simple.keyword, value: value.replace(TZ_TAIL, '') };
  }
  return null;
}
export { stripXmpTimezone, asciiValue };
