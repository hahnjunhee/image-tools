import { compress } from './engine.js';
import { zip } from './zip.js';

const presets = [
  ['일상 사진', 1920, .82, 640, .48, 'webp'],
  ['메신저', 1280, .76, 320, .38, 'webp'],
  ['이메일 첨부', 1600, .78, 480, .42, 'jpeg'],
  ['서류·증빙', 2400, .90, 1200, .68, 'jpeg'],
  ['블로그·웹', 1600, .84, 600, .48, 'webp'],
  ['인화·보관용', 3200, .93, 1600, .70, 'jpeg'],
];
const el = id => document.getElementById(id);
const form = el('settings');
let files = [], output = [], busy = false;
const total = list => list.reduce((sum, file) => sum + file.size, 0);
const sizeLabel = bytes => bytes < 1024 ? bytes + ' B' :
  bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(2) + ' MB';

for (const [index, [name]] of presets.entries()) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  Object.assign(input, { type: 'radio', name: 'preset', value: index, checked: index === 0 });
  label.append(input, name);
  el('presets').append(label);
}
function resetResults() {
  output = [];
  el('save').disabled = true;
  el('save').textContent = '저장';
  el('results').hidden = true;
  el('errors').replaceChildren();
  el('items').replaceChildren();
  el('all').hidden = true;
}
function updateSettings() {
  const [, side, quality, , , format] = presets[form.elements.preset.value];
  el('limit').hidden = form.elements.mode.value === 'auto';
  el('size').disabled = el('limit').hidden;
  el('policy').textContent = '긴 변 최대 ' + (el('side').value || side) +
    ' px · 시작 화질 ' + Math.round(quality * 100) + '% · ' +
    (el('format').value.split('/')[1] || format).replace('jpeg', 'jpg').toUpperCase();
  resetResults();
}
form.addEventListener('input', updateSettings);
updateSettings();

function select(list) {
  if (busy) return;
  files = Array.from(list).slice(0, 50);
  resetResults();
  el('run').disabled = !files.length;
  el('selection').textContent = files.length ? files.length + '장 · ' + sizeLabel(total(files)) +
    (list.length > 50 ? ' · 처음 50장 선택됨' : '') : '';
}
el('files').addEventListener('change', event => {
  select(event.target.files);
  event.target.value = '';
});
const drop = el('drop');
drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('drag'); });
drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
drop.addEventListener('drop', event => {
  event.preventDefault();
  drop.classList.remove('drag');
  select(event.dataTransfer.files);
});

function safeName(value) {
  return value.replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 96);
}
function addLine(parent, message) {
  const item = document.createElement('li');
  item.textContent = message;
  el(parent).append(item);
  return item;
}
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function lock(value) {
  busy = value;
  el('files').disabled = value;
  el('run').disabled = value || !files.length;
  el('save').disabled = value || !output.length;
  for (const control of form.elements) {
    control.disabled = value || (control === el('size') && el('limit').hidden);
  }
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !files.length) return;
  resetResults();
  const [, side, quality, minSide, minQuality, format] = presets[form.elements.preset.value];
  const policy = { side: Number(el('side').value) || side, quality, minSide, minQuality,
    type: el('format').value || 'image/' + format };
  const mode = form.elements.mode.value;
  const limit = mode === 'auto' ? Infinity : Math.floor(Number(el('size').value) *
    (el('unit').value === 'MB' ? 1048576 : 1024));
  const prefix = safeName(el('prefix').value);
  const names = new Set();
  el('results').hidden = false;
  lock(true);
  try {
    let used = 0;
    for (const [index, file] of files.entries()) {
      el('report').textContent = (index + 1) + ' / ' + files.length + ' 처리 중';
      const budget = mode === 'total' ? Math.floor((limit - used) / (files.length - index)) : limit;
      try {
        const { blob, width, height } = await compress(file, policy, budget);
        const stem = prefix ? prefix + '-' + String(index + 1).padStart(2, '0') :
          safeName(file.name.replace(/\.[^.]+$/, '')) || 'image';
        const extension = policy.type === 'image/jpeg' ? '.jpg' : '.webp';
        let name = stem + extension, duplicate = 2;
        while (names.has(name.toLowerCase())) name = stem + '-' + duplicate++ + extension;
        names.add(name.toLowerCase());
        used += blob.size;
        output.push({ blob, name, file, width, height });
      } catch (error) {
        addLine('errors', file.name + ' · ' + error.message);
      }
    }
    const original = total(output.map(result => result.file));
    const failed = files.length - output.length;
    el('report').textContent = output.length + '장 완료' + (failed ? ' · ' + failed + '장 제외' : '') +
      (output.length ? ' · ' + sizeLabel(original) + ' → ' + sizeLabel(used) : '') +
      (mode === 'total' ? ' · 전체 제한 ' + sizeLabel(limit) + ' (이미지 합계)' : '');
    if (used > original) addLine('errors', '출력 형식과 메타데이터 제거를 적용한 결과 용량이 늘었습니다.');
    for (const { blob, name, width, height } of output) {
      const item = addLine('items', name + ' · ' + width + ' × ' + height + ' · ' + sizeLabel(blob.size));
      const button = document.createElement('button');
      button.textContent = '개별 저장';
      button.type = 'button';
      button.addEventListener('click', () => download(blob, name));
      item.append(' ', button);
    }
    el('all').hidden = !output.length;
    el('save').textContent = output.length > 1 ? output.length + '장 ZIP 저장' : '저장';
  } finally {
    lock(false);
  }
});
el('save').addEventListener('click', async () => {
  if (busy || !output.length) return;
  if (output.length === 1) return download(output[0].blob, output[0].name);
  lock(true);
  try {
    download(await zip(output), 'image-tools.zip');
  } catch {
    addLine('errors', 'ZIP을 만들 수 없습니다. 각 이미지를 개별 저장해 주세요.');
  } finally {
    lock(false);
  }
});

let installEvent;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installEvent = event;
  el('install').hidden = false;
});
el('install').addEventListener('click', async () => {
  if (!installEvent) return;
  const event = installEvent;
  installEvent = undefined;
  el('install').hidden = true;
  await event.prompt();
});
window.addEventListener('appinstalled', () => { el('install').hidden = true; });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(error => console.warn('오프라인 캐시 설정 실패', error));
}
