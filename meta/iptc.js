// Photoshop APP13 / 8BIM resources and IPTC-IIM datasets.
import { u16, u32, put16, put32, asciiAt, concat, ascii } from './bytes.js';

export const PHOTOSHOP_HEADER = 'Photoshop 3.0\0';
const REC2 = {
  5: 'descriptionTags', 15: 'descriptionTags', 20: 'descriptionTags', 25: 'descriptionTags', 40: 'descriptionTags', 105: 'descriptionTags', 120: 'descriptionTags', 121: 'descriptionTags',
  26: 'location', 27: 'location', 90: 'location', 92: 'location', 95: 'location', 100: 'location', 101: 'location',
  55: 'datetime', 60: 'datetime', 62: 'datetime', 63: 'datetime',
  65: 'editHistory', 70: 'editHistory',
  80: 'author', 85: 'author', 110: 'author', 115: 'author', 118: 'author', 122: 'author',
  116: 'copyright',
};
export function classifyIptc(rec, ds) {
  if (rec === 1 && ds === 90) return { category: null, charset: true };
  if (rec === 2 && ds === 0) return { category: null, version: true };
  if (rec === 2 && ds === 131) return { category: null };
  if (rec === 2 && REC2[ds]) return { category: REC2[ds], time: ds === 60 || ds === 63 };
  return { category: 'other' };
}

export function parsePhotoshop(payload /* after 'Photoshop 3.0\0' */) {
  const res = { ok: true, malformed: false, resources: [], datasets: [], hasIptc: false };
  let o = 0;
  while (o + 12 <= payload.length) {
    if (asciiAt(payload, o, 4) !== '8BIM') { res.malformed = true; break; }
    const id = u16(payload, o + 4);
    const nameLen = payload[o + 6];
    let p = o + 7 + nameLen;
    if ((1 + nameLen) % 2) p += 1;
    if (p + 4 > payload.length) { res.malformed = true; break; }
    const size = u32(payload, p);
    const start = p + 4;
    if (start + size > payload.length) { res.malformed = true; break; }
    const data = payload.slice(start, start + size);
    const raw = payload.slice(o, start + size + (size % 2 && start + size < payload.length ? 1 : 0));
    res.resources.push({ id, data, raw });
    if (id === 0x0404) { res.hasIptc = true; parseIim(data, res); }
    o = start + size + (size % 2);
  }
  if (o < payload.length && payload.length - o >= 4) res.malformed = true;
  return res;
}

function parseIim(data, res) {
  let o = 0;
  while (o + 5 <= data.length) {
    if (data[o] !== 0x1c) { res.malformed = true; return; }
    const rec = data[o + 1], ds = data[o + 2];
    let len = u16(data, o + 3);
    let at = o + 5;
    if (len & 0x8000) { const n = len & 0x7fff; if (n > 4 || at + n > data.length) { res.malformed = true; return; } len = 0; for (let i = 0; i < n; i++) len = len * 256 + data[at + i]; at += n; }
    if (at + len > data.length) { res.malformed = true; return; }
    res.datasets.push({ rec, ds, value: data.slice(at, at + len), ...classifyIptc(rec, ds) });
    o = at + len;
  }
  if (o !== data.length) res.malformed = true;
}

const stripIptcTz = (v) => v.replace(/[+-]\d{4}$/, '');
export function buildIim(datasets) {
  const parts = [];
  const ver = datasets.find((d) => d.rec === 2 && d.ds === 0);
  const sets = datasets.filter((d) => !(d.rec === 2 && d.ds === 0));
  const all = [...(datasets.some((d) => d.charset) ? datasets.filter((d) => d.charset) : []), ...(ver ? [ver] : [{ rec: 2, ds: 0, value: Uint8Array.of(0, 4) }]), ...sets.filter((d) => !d.charset)];
  for (const d of all) {
    let value = d.value;
    if (d.time) value = ascii(stripIptcTz(String.fromCharCode(...value)));
    if (value.length > 0x7fff) continue;
    const head = new Uint8Array(5);
    head[0] = 0x1c; head[1] = d.rec; head[2] = d.ds; put16(head, 3, value.length);
    parts.push(head, value);
  }
  return concat(parts);
}

export function buildPhotoshop(resources /* [{id, data}] */) {
  const parts = [ascii(PHOTOSHOP_HEADER)];
  for (const r of resources) {
    const head = new Uint8Array(12);
    head.set(ascii('8BIM'), 0); put16(head, 4, r.id); head[6] = 0; head[7] = 0; put32(head, 8, r.data.length);
    parts.push(head, r.data);
    if (r.data.length % 2) parts.push(new Uint8Array(1));
  }
  return concat(parts);
}
