// Public API of the metadata engine. See docs/meta-api.md.
import { toU8, concat, ascii, fail, startsWithAt } from './bytes.js';
import { CATEGORIES, CATEGORY_LABELS, MODES, ORIGINAL_PRESETS, createPolicy, removedCount, assertPolicy } from './policy.js';
import { buildModel, collectItems, summarize, detectFormat } from './model.js';
import { selectKeep, pngTextForKeep } from './select.js';
import { buildTiff, withExifHeader } from './exif.js';
import { buildXmp } from './xmp.js';
import { buildIim, buildPhotoshop } from './iptc.js';
import { parseJpeg, rewriteJpeg, makeSegment } from './jpeg.js';
import { parsePng, rewritePng, makeTextChunk } from './png.js';
import { parseWebp, rewriteWebp } from './webp.js';
import { auditFile, fingerprint } from './audit.js';
import { indexOfBytes } from './bytes.js';

export { CATEGORIES, CATEGORY_LABELS, MODES, ORIGINAL_PRESETS, createPolicy, removedCount, auditFile };
export const META_VERSION = 1;
const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0';
const PARSE = { jpeg: parseJpeg, png: parsePng, webp: parseWebp };

function ensureExifVersion(entries, le) {
  if (entries.some((e) => e.ifd === 'exif') && !entries.some((e) => e.ifd === 'exif' && e.tag === 0x9000)) {
    return [...entries, { ifd: 'exif', tag: 0x9000, type: 7, count: 4, data: ascii('0231') }];
  }
  return entries;
}

function xmpSegmentPayload(packet) { return concat([ascii(XMP_HEADER), packet]); }

function iptcPayload(sel) {
  if (!sel) return null;
  const real = sel.datasets.filter((d) => d.category !== null);
  const resources = [];
  if (real.length) resources.push({ id: 0x0404, data: buildIim(sel.datasets) });
  for (const r of sel.resources) resources.push({ id: r.id, data: r.data });
  return resources.length ? buildPhotoshop(resources) : null;
}

// ---------- shared report helpers ----------
function makeReport({ policy, format, items, sel, extraFailed = [], verifyFailed = [], special = [], warnings = [], technicalKept = [], dropWritten = [] }) {
  const failed = [...sel.failed, ...extraFailed];
  const found = (c) => items.some((i) => i.category === c);
  const reportItems = CATEGORIES.map((category) => {
    const decision = policy.remove[category] ? 'remove' : 'keep';
    const f = found(category);
    let outcome, detail;
    if (verifyFailed.some((v) => v.category === category)) { outcome = 'verification-failed'; detail = verifyFailed.find((v) => v.category === category).detail; }
    else if (!f) outcome = 'not-present';
    else if (decision === 'remove') outcome = 'removed';
    else if (failed.some((x) => x.category === category)) { outcome = 'preservation-failed'; detail = failed.filter((x) => x.category === category).map((x) => x.reason).join(', '); }
    else if (sel.written.has(category) && !dropWritten.includes(category)) outcome = 'kept';
    else { outcome = 'removed'; detail = '유지할 값이 없어 제거됨(시간대 등)'; }
    return { category, label: CATEGORY_LABELS[category], decision, found: f, outcome, ...(detail ? { detail } : {}) };
  });
  return {
    mode: policy.mode, format, items: reportItems,
    removed: reportItems.filter((i) => i.outcome === 'removed').map((i) => i.category),
    kept: reportItems.filter((i) => i.outcome === 'kept').map((i) => i.category),
    preservationFailed: failed.map((x) => ({ category: x.category, reason: x.reason, detail: x.detail })),
    verificationFailed: verifyFailed,
    technicalKept, special, warnings: dedupeWarnings([...(sel.warnings || []), ...warnings]),
  };
}
const dedupeWarnings = (list) => list.filter((w, i) => list.findIndex((x) => x.code === w.code) === i);

// A removed value must not be searched for if it also legitimately appears in kept data or in the colour profile.
function buildProbes(model, items, policy, keptBlob) {
  const probes = [];
  const icc = concat(model.icc || []);
  for (const it of items) {
    if (!it.probe || !policy.remove[it.category]) continue;
    // Zero-filled placeholders can also occur in ordinary container padding.
    if (it.probe.every((byte) => byte === 0)) continue;
    if (keptBlob.length && indexOfBytes(keptBlob, it.probe) >= 0) continue;
    if (icc.length && indexOfBytes(icc, it.probe) >= 0) continue;
    if (!probes.some((p) => p.category === it.category && p.bytes.length === it.probe.length && indexOfBytes(p.bytes, it.probe) === 0)) probes.push({ category: it.category, bytes: it.probe });
  }
  return probes;
}
function keptBlobOf(items, policy) {
  const parts = [];
  for (const it of items) {
    if (policy.remove[it.category]) continue;
    if (it.entry?.data) parts.push(it.entry.data);
    if (it.prop?.value) parts.push(ascii(it.prop.value.replace(/[^\x00-\x7f]/g, '?')));
    if (it.dataset) parts.push(it.dataset.value);
    if (it.simple?.raw) parts.push(it.simple.raw);
  }
  return concat(parts);
}

function specialSummary(model) {
  const seen = new Set();
  return model.special.filter((s) => !seen.has(s.kind) && seen.add(s.kind));
}

// ---------- analysis ----------
export function analyzeMetadata(input) {
  const model = buildModel(input);
  if (!model.ok) return fail(model.error.status, model.error.code, model.error.message);
  const items = collectItems(model);
  const special = specialSummary(model).map((s) => ({ kind: s.kind, blocking: s.kind !== 'c2pa', bytes: s.bytes, strippable: Boolean(s.strippable) }));
  return {
    ok: true, format: model.format, size: model.bytes.length, categories: summarize(items),
    technical: { orientation: model.tech.orientation, icc: model.tech.icc || model.icc.length > 0, alpha: model.tech.alpha, animated: model.tech.animated, bitDepth: model.tech.bitDepth, density: model.tech.density },
    special, warnings: model.warnings, malformed: Boolean(model.malformed || model.exifBlock?.tiff.malformed),
    hasTimezone: items.some((i) => i.tz) || model.xmpBlock?.parsed?.props?.some((p) => p.date && /(Z|[+-]\d{2}:?\d{2})$/.test(p.value || '')) || false,
  };
}

// ---------- lossless (original-keeping) path ----------
function gateSpecial(model, policy) {
  const actions = [];
  let blocked = null;
  for (const s of specialSummary(model)) {
    if (s.kind === 'c2pa') { actions.push({ kind: 'c2pa', action: policy.remove.editHistory ? 'removed' : 'kept-if-unmodified', bytes: s.bytes }); continue; }
    if (s.fromXmp && s.kind === 'motion-photo' && !model.parsed.trailing) { actions.push({ kind: s.kind, action: 'reference-removed', bytes: 0 }); continue; }
    if (s.strippable && policy.trailer === 'strip') { actions.push({ kind: s.kind, action: 'stripped', bytes: s.bytes }); continue; }
    actions.push({ kind: s.kind, action: 'rejected', bytes: s.bytes });
    blocked = blocked || s;
  }
  return { blocked, actions };
}

const SPECIAL_MESSAGE = {
  mpf: 'MPF(다중 사진) 구조는 안전하게 처리할 수 없어 원본 유지를 거부했습니다',
  'ultra-hdr': 'HDR 게인맵(Ultra HDR) 구조는 안전하게 처리할 수 없어 원본 유지를 거부했습니다',
  'motion-photo': '모션포토 영상이 포함되어 있어 원본 유지를 거부했습니다(재압축 모드나 꼬리 제거 허용을 사용하세요)',
  seft: 'Samsung SEFT 꼬리 데이터를 확인할 수 없어 원본 유지를 거부했습니다(꼬리 제거 허용 시 처리)',
  'unknown-trailer': '알 수 없는 꼬리 데이터가 있어 원본 유지를 거부했습니다(꼬리 제거 허용 시 처리)',
};

function jpegPlanFrom(model, sel) {
  const bytes = model.bytes;
  const plan = { exif: { mode: 'drop' }, xmp: { mode: 'drop' }, iptc: { mode: 'drop' }, jfifThumb: sel.thumbKeep ? 'keep' : 'strip', keepRefs: new Set() };
  if (sel.exif) {
    const eb = model.exifBlock;
    if (sel.exif.verbatimOk) plan.exif = { mode: 'verbatim', ref: eb.ref };
    else {
      const entries = ensureExifVersion(sel.exif.entries, sel.exif.le);
      if (entries.length || sel.exif.thumbnail) plan.exif = { mode: 'replace', bytes: makeSegment(0xe1, withExifHeader(buildTiff({ le: sel.exif.le, entries, thumbnail: sel.exif.thumbnail }))) };
    }
  }
  if (sel.xmp) {
    if (sel.xmp.verbatimOk) plan.xmp = { mode: 'verbatim', ref: model.xmpBlock.ref };
    else { const packet = buildXmp(sel.xmp.write); if (packet) plan.xmp = { mode: 'replace', bytes: makeSegment(0xe1, xmpSegmentPayload(packet)) }; }
  }
  if (sel.iptc) {
    if (sel.iptc.verbatimOk) plan.iptc = { mode: 'verbatim', ref: model.iptcBlock.ref };
    else { const payload = iptcPayload(sel.iptc); if (payload) plan.iptc = { mode: 'replace', bytes: makeSegment(0xed, payload) }; }
  }
  for (const d of sel.simple) if (d.action === 'keep') plan.keepRefs.add(d.s.ref);
  void bytes;
  return plan;
}

function pngPlanFrom(model, sel) {
  const plan = { exif: { mode: 'drop' }, xmp: { mode: 'drop' }, keepRefs: new Set(), replace: new Map() };
  if (sel.exif) {
    if (sel.exif.verbatimOk) plan.exif = { mode: 'verbatim', ref: model.exifBlock.ref };
    else { const entries = ensureExifVersion(sel.exif.entries, sel.exif.le); if (entries.length || sel.exif.thumbnail) plan.exif = { mode: 'replace', bytes: buildTiff({ le: sel.exif.le, entries, thumbnail: sel.exif.thumbnail }) }; }
  }
  if (sel.xmp) {
    if (sel.xmp.verbatimOk) plan.xmp = { mode: 'verbatim', ref: model.xmpBlock.ref };
    else { const packet = buildXmp(sel.xmp.write); if (packet) plan.xmp = { mode: 'replace', bytes: packet }; }
  }
  for (const d of sel.simple) {
    if (d.action !== 'keep') continue;
    plan.keepRefs.add(d.s.ref);
    const re = pngTextForKeep(model.bytes, d.s);
    if (re) plan.replace.set(d.s.ref, makeTextChunk(re.keyword, re.value));
  }
  return plan;
}

function webpPlanFrom(model, sel) {
  const plan = { exif: { mode: 'drop' }, xmp: { mode: 'drop' }, keepRefs: new Set() };
  if (sel.exif) {
    if (sel.exif.verbatimOk) plan.exif = { mode: 'verbatim', ref: model.exifBlock.ref };
    else { const entries = ensureExifVersion(sel.exif.entries, sel.exif.le); if (entries.length || sel.exif.thumbnail) plan.exif = { mode: 'replace', bytes: buildTiff({ le: sel.exif.le, entries, thumbnail: sel.exif.thumbnail }) }; }
  }
  if (sel.xmp) {
    if (sel.xmp.verbatimOk) plan.xmp = { mode: 'verbatim', ref: model.xmpBlock.ref };
    else { const packet = buildXmp(sel.xmp.write); if (packet) plan.xmp = { mode: 'replace', bytes: packet }; }
  }
  for (const d of sel.simple) if (d.action === 'keep') plan.keepRefs.add(d.s.ref);
  return plan;
}

const REWRITE = {
  jpeg: (model, sel) => rewriteJpeg(model.bytes, model.parsed, jpegPlanFrom(model, sel)),
  png: (model, sel) => rewritePng(model.bytes, model.parsed, pngPlanFrom(model, sel)),
  webp: (model, sel) => rewriteWebp(model.bytes, model.parsed, webpPlanFrom(model, sel)),
};

function failVerify(report, format, findings) {
  const verifyFailed = findings.filter((f) => f.severity === 'fail').map((f) => ({ category: f.category || null, code: f.code, detail: f.message }));
  report.verificationFailed = verifyFailed;
  for (const v of verifyFailed) if (v.category) { const it = report.items.find((i) => i.category === v.category); if (it) { it.outcome = 'verification-failed'; it.detail = v.detail; } }
  return fail('verify-failed', verifyFailed[0]?.code || 'verify-failed', '결과 파일 검증에 실패해 저장을 차단합니다', { report, format });
}

export function applyOriginal(input, policy) {
  assertPolicy(policy);
  const model = buildModel(input);
  if (!model.ok) return fail(model.error.status, model.error.code, model.error.message);
  const items = collectItems(model);
  const gate = gateSpecial(model, policy);
  const sel0 = selectKeep(model, policy, true);
  sel0.thumbKeep = !policy.remove.thumbnail;
  if (gate.blocked) {
    const report = makeReport({ policy, format: model.format, items, sel: sel0, special: gate.actions });
    return fail('special', `special-${gate.blocked.kind}`, SPECIAL_MESSAGE[gate.blocked.kind] || '특수 데이터를 안전하게 처리할 수 없어 원본 유지를 거부했습니다', { report, format: model.format });
  }
  const sel = sel0;
  let out;
  try { out = REWRITE[model.format](model, sel); } catch (error) { return fail('verify-failed', 'rewrite-error', `결과를 만들지 못했습니다: ${error.message}`); }
  const before = fingerprint(model.bytes);
  const keptBlob = keptBlobOf(items, policy);
  const expect = {
    lossless: true, format: model.format, imageHash: before?.imageHash, iccHash: before?.iccHash, orientation: model.tech.orientation ?? null,
    probes: buildProbes(model, items, policy, keptBlob), found: Object.fromEntries(CATEGORIES.map((c) => [c, items.some((i) => i.category === c)])),
  };
  const technicalKept = [];
  if (model.tech.orientation) technicalKept.push('orientation');
  if (model.tech.icc || model.icc.length) technicalKept.push('icc');
  if (model.tech.alpha) technicalKept.push('alpha');
  if (model.tech.bitDepth) technicalKept.push('bitdepth');
  if (model.tech.animated) technicalKept.push('animation');
  const warnings = model.warnings.slice();
  const report = makeReport({ policy, format: model.format, items, sel, special: gate.actions, warnings, technicalKept });
  const audit = auditFile(out, policy, expect);
  if (!audit.pass) return failVerify(report, model.format, audit.findings);
  // Output must still be a structurally valid file that our own parser accepts.
  if (!PARSE[model.format](out).ok) return fail('verify-failed', 'output-unparseable', '결과 파일을 다시 읽을 수 없어 저장을 차단합니다', { report });
  for (const k of audit.keptMissing) if (!report.preservationFailed.some((p) => p.category === k)) report.preservationFailed.push({ category: k, reason: 'missing-after-write', detail: '결과 파일에서 확인되지 않았습니다' });
  for (const k of audit.keptMissing) { const it = report.items.find((i) => i.category === k); if (it && it.outcome === 'kept') { it.outcome = 'preservation-failed'; it.detail = 'missing-after-write'; report.kept = report.kept.filter((c) => c !== k); } }
  return {
    ok: true, status: report.preservationFailed.length ? 'ok-with-warnings' : 'ok', format: model.format, bytes: out,
    overheadBytes: out.length - model.bytes.length, report, expect, blockSave: false,
  };
}

// ---------- re-encode path ----------
export function extractKeepSet(input, policy) {
  assertPolicy(policy);
  const bytes = toU8(input);
  const model = buildModel(bytes);
  if (!model.ok) {
    if (model.error.status === 'unsupported' || model.error.status === 'too-large') return fail(model.error.status, model.error.code, model.error.message);
    // A browser may still decode a file our strict walker rejects. Removal stays safe (the encoder drops everything); keeping is not possible.
    const failed = CATEGORIES.filter((c) => !policy.remove[c]).map((category) => ({ category, reason: 'source-unreadable', detail: model.error.message }));
    const keepSet = { v: META_VERSION, sourceFormat: model.format || null, exif: null, xmp: null, iptc: null, verbatim: [], failed, written: [], removed: [], found: {}, probes: [], warnings: [{ code: 'source-metadata-unreadable', message: model.error.message }], special: [], timezone: false };
    return { ok: true, keepSet, report: null };
  }
  const items = collectItems(model);
  const sel = selectKeep(model, policy, false);
  const verbatim = [];
  for (const d of sel.simple) {
    if (d.action !== 'keep') continue;
    const re = pngTextForKeep(bytes, d.s);
    const raw = re ? makeTextChunk(re.keyword, re.value) : d.s.raw;
    if (raw) verbatim.push({ format: model.format, category: d.s.category, kind: d.s.kind, bytes: raw.slice() });
  }
  const keptBlob = keptBlobOf(items, policy);
  const special = specialSummary(model).map((s) => ({ kind: s.kind, action: s.kind === 'c2pa' ? 'removed' : 'dropped', bytes: s.bytes }));
  const keepSet = {
    v: META_VERSION, sourceFormat: model.format,
    exif: sel.exif && sel.exif.entries.length || sel.exif?.thumbnail ? { le: sel.exif.le, entries: sel.exif.entries.map((e) => ({ ifd: e.ifd, tag: e.tag, type: e.type, count: e.count, data: e.data.slice() })), thumbnail: sel.exif.thumbnail ? sel.exif.thumbnail.slice() : null } : null,
    xmp: sel.xmp?.write.length ? { write: sel.xmp.write } : null,
    iptc: sel.iptc && (sel.iptc.datasets.some((d) => d.category !== null) || sel.iptc.resources.length) ? { datasets: sel.iptc.datasets, resources: sel.iptc.resources.map((r) => ({ id: r.id, data: r.data.slice() })) } : null,
    verbatim, failed: sel.failed, written: [...sel.written], removed: [...sel.removed],
    found: Object.fromEntries(CATEGORIES.map((c) => [c, items.some((i) => i.category === c)])),
    probes: buildProbes(model, items, policy, keptBlob), warnings: [...sel.warnings, ...model.warnings], special, timezone: sel.timezone,
  };
  const report = makeReport({ policy, format: model.format, items, sel, special });
  return { ok: true, keepSet, report, width: model.parsed.width, height: model.parsed.height };
}

function buildBlocks(ks, format) {
  const blocks = { exif: null, xmp: null, iptc: null, extra: [], failed: [] };
  const failCats = (cats, reason, detail) => { for (const category of cats) blocks.failed.push({ category, reason, detail }); };
  if (ks.exif) {
    const entries = ensureExifVersion(ks.exif.entries, ks.exif.le);
    const cats = [...new Set(ks.written)];
    try {
      const tiff = buildTiff({ le: ks.exif.le, entries, thumbnail: ks.exif.thumbnail });
      if (format === 'jpeg') {
        if (tiff.length + 6 > 65533 - 2) failCats(cats, 'exif-too-large', 'EXIF가 JPEG 세그먼트 한도(64KB)를 넘습니다');
        else blocks.exif = makeSegment(0xe1, withExifHeader(tiff));
      } else blocks.exif = tiff;
    } catch (error) { failCats(cats, 'exif-build-failed', error.message); }
  }
  if (ks.xmp) {
    const packet = buildXmp(ks.xmp.write);
    if (packet) {
      if (format === 'jpeg') { if (packet.length + 29 > 65533 - 2) failCats(['other'], 'xmp-too-large', 'XMP가 JPEG 세그먼트 한도를 넘습니다'); else blocks.xmp = makeSegment(0xe1, xmpSegmentPayload(packet)); }
      else blocks.xmp = packet;
    }
  }
  if (ks.iptc) {
    const payload = iptcPayload(ks.iptc);
    if (payload) {
      if (format === 'jpeg') blocks.iptc = makeSegment(0xed, payload);
      else failCats([...new Set(ks.iptc.datasets.filter((d) => d.category).map((d) => d.category))], 'iptc-not-supported-in-format', `${format} 결과에는 IPTC를 넣을 수 없습니다`);
    }
  }
  for (const v of ks.verbatim) {
    if (v.format === format) blocks.extra.push(v.bytes);
    else blocks.failed.push({ category: v.category, reason: 'cross-format-unsupported', detail: `${v.format} → ${format} 변환 시 ${v.kind}을(를) 옮길 수 없습니다` });
  }
  return blocks;
}

export function estimateOverhead(keepSet, format) {
  if (!['jpeg', 'png', 'webp'].includes(format)) throw new TypeError('format은 jpeg|png|webp');
  const b = buildBlocks(keepSet, format);
  let total = 0;
  if (b.exif) total += format === 'png' ? b.exif.length + 12 : format === 'webp' ? b.exif.length + 8 + (b.exif.length & 1) : b.exif.length;
  if (b.xmp) total += format === 'png' ? b.xmp.length + 12 + 22 : format === 'webp' ? b.xmp.length + 8 + (b.xmp.length & 1) : b.xmp.length;
  if (b.iptc) total += b.iptc.length;
  for (const e of b.extra) total += e.length;
  if (format === 'webp' && (b.exif || b.xmp)) total += 18; // possible VP8X chunk
  return total;
}

function rebuildTarget(compressed, format, parsed, blocks) {
  const plan = { exif: { mode: blocks.exif ? 'replace' : 'drop', bytes: blocks.exif }, xmp: { mode: blocks.xmp ? 'replace' : 'drop', bytes: blocks.xmp }, iptc: { mode: blocks.iptc ? 'replace' : 'drop', bytes: blocks.iptc }, keepRefs: new Set(), extra: blocks.extra, jfifThumb: 'strip' };
  if (format === 'jpeg') return rewriteJpeg(compressed, parsed, plan);
  if (format === 'png') return rewritePng(compressed, parsed, plan);
  return rewriteWebp(compressed, parsed, plan);
}

export function insertKeepSet(compressedInput, keepSet, policy) {
  assertPolicy(policy);
  if (!keepSet || keepSet.v !== META_VERSION) throw new TypeError('keepSet이 올바르지 않습니다');
  const compressed = toU8(compressedInput);
  const format = detectFormat(compressed);
  if (!format) return fail('unsupported', 'format', 'JPEG·PNG·WebP만 지원합니다');
  const parsed = PARSE[format](compressed);
  if (!parsed.ok) return fail(parsed.error.status, parsed.error.code, parsed.error.message);
  const blocks = buildBlocks(keepSet, format);
  let out;
  try { out = rebuildTarget(compressed, format, parsed, blocks); } catch (error) { return fail('verify-failed', 'rewrite-error', `결과를 만들지 못했습니다: ${error.message}`); }
  const written = new Set(keepSet.written);
  const failedTarget = blocks.failed;
  // A category whose only carriers failed in this format is not "written".
  const lostCats = new Set(failedTarget.map((f) => f.category));
  const items = CATEGORIES.filter((c) => keepSet.found[c]).map((category) => ({ category }));
  const sel = { failed: keepSet.failed, written, warnings: keepSet.warnings };
  const fp = fingerprint(compressed);
  const expect = { lossless: false, wantHash: true, format, probes: keepSet.probes, found: keepSet.found };
  const report = makeReport({ policy, format, items, sel, extraFailed: failedTarget, special: keepSet.special, technicalKept: parsed.tech.icc ? ['icc'] : [], dropWritten: [...lostCats].filter((c) => !blocks.exif && !blocks.xmp && !blocks.iptc && !blocks.extra.length) });
  const audit = auditFile(out, policy, expect);
  // The image data of the freshly encoded file must be untouched by metadata rewriting.
  const findings = [...audit.findings];
  if (fp && audit.imageHash && fp.imageHash !== audit.imageHash) findings.push({ severity: 'fail', code: 'image-data-changed', message: '인코딩된 이미지 데이터가 변경되었습니다' });
  if (!findings.every((f) => f.severity !== 'fail')) return failVerify(report, format, findings);
  for (const k of audit.keptMissing) if (!report.preservationFailed.some((p) => p.category === k)) { report.preservationFailed.push({ category: k, reason: 'missing-after-write', detail: '결과 파일에서 확인되지 않았습니다' }); const it = report.items.find((i) => i.category === k); if (it && it.outcome === 'kept') { it.outcome = 'preservation-failed'; it.detail = 'missing-after-write'; } }
  report.kept = report.items.filter((i) => i.outcome === 'kept').map((i) => i.category);
  return {
    ok: true, status: report.preservationFailed.length ? 'ok-with-warnings' : 'ok', format, bytes: out,
    overheadBytes: out.length - compressed.length, report, expect, blockSave: false,
  };
}

export function imageDataHash(input) { return fingerprint(toU8(input))?.imageHash ?? null; }
export { detectFormat };
void startsWithAt;
