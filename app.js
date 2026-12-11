import {createPolicy,CATEGORIES,auditFile} from './meta/index.js';
import { compress } from './engine.js';
import { zip } from './zip.js';

const presets = [
  ['일반 사진', 2048, .85, 1000, .60],
  ['공유·웹', 1600, .75, 640, .45],
  ['서류·증빙', 4000, .90, 1, .68],
];
const el = id => document.getElementById(id);
const form = el('settings');
let files = [], output = [], busy = false, batch = null;
const total = list => list.reduce((sum, file) => sum + file.size, 0);
const sizeLabel = bytes => bytes < 1000 ? bytes + ' B' :
  bytes < 1000000 ? (bytes / 1000).toFixed(1) + ' KB' : (bytes / 1000000).toFixed(2) + ' MB';

for (const [index, [name]] of presets.entries()) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  Object.assign(input, { type: 'radio', name: 'preset', value: index, checked: index === 0 });
  label.append(input, name);
  el('presets').append(label);
}
const privacyNames=['위치 정보','촬영 일시','기기 정보','기기 식별정보','카메라 설정','작성자 정보','저작권 정보','편집 이력','설명·태그','내장 미리보기','제조사 전용 정보','기타 메타데이터'];
const privacyDefaults=[[true,false,false,true,false,true,false,true,true,true,true,true],Array(12).fill(true),[true,false,true,true,true,true,true,true,true,true,true,true],[true,false,false,true,false,true,false,true,true,true,true,false]];
const privacyState=privacyDefaults.map(x=>x.slice());
function renderPrivacy(){
  const mode=Number(form.elements.preset.value), values=privacyState[mode];
  el('privacyCount').textContent=values.filter(Boolean).length+'/12 제거 설정';
  el('privacyGrid').replaceChildren();
  privacyNames.forEach((name,i)=>{
    const label=document.createElement('label'), check=Object.assign(document.createElement('input'),{type:'checkbox',checked:values[i],disabled:busy});
    check.addEventListener('change',()=>{values[i]=check.checked;el('privacyCount').textContent=values.filter(Boolean).length+'/12 제거 설정';});
    label.append(check,' '+name);el('privacyGrid').append(label);
  });
  el('privacyPresets').hidden=mode!==3;
  if(mode===3)el('privacy').open=true;
}
for(const button of document.querySelectorAll('[data-privacy]'))button.addEventListener('click',()=>{
  if(busy)return;
  const mode=Number(form.elements.preset.value), action=button.dataset.privacy;
  privacyState[mode]=action==='all'?Array(12).fill(true):action==='none'?Array(12).fill(false):action==='strong'?privacyDefaults[mode].map((x,i)=>x||[1,2,11].includes(i)):privacyDefaults[mode].slice();
  renderPrivacy(); resetResults();
});
const originalLabel = document.createElement('label');
const originalInput = Object.assign(document.createElement('input'), {type:'radio',name:'preset',value:'3'});
originalLabel.append(originalInput,'원본 유지'); el('presets').append(originalLabel);
function resetResults() {
  output = []; batch = null;
  el('save').disabled = true;
  el('save').textContent = '저장';
  el('results').hidden = true;
  el('errors').replaceChildren();
  el('items').replaceChildren();
  el('all').hidden = true;
  el('retryPanel').hidden = true;
  el('selectedSummary').textContent = '';
}
const outputType = () => el('webp').checked ? 'image/webp' : 'image/jpeg';
const blob_type_label = type => ({'image/jpeg':'JPG','image/png':'PNG','image/webp':'WebP'})[type] || '';
const extensionFor = type => ({'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'})[type] || '';
const originalStem = file => safeName(file.name.replace(/\.[^.]+$/, '')) || 'image';
function outputStem(file, index) {
  const name = safeName(el('prefix').value);
  if (!name) return originalStem(file);
  return files.length > 1 ? name + '-' + String(index + 1).padStart(2, '0') : name;
}
function renderNamePreview() {
  if (!files.length) { el('namePreview').textContent = ''; return; }
  const original = form.elements.preset.value === '3';
  const extension = original ? extensionFor(files[0].type) : extensionFor(outputType());
  el('namePreview').textContent = '저장 파일 ' + outputStem(files[0], 0) + extension +
    (files.length > 1 ? ' 외 ' + (files.length - 1) + '장' : '');
}
function updateSettings() {
  renderPrivacy();
  const original = form.elements.preset.value === '3';
  el('outputFormat').hidden = original;
  el('webp').disabled = original;
  renderNamePreview();
  el('compression').hidden = original;
  el('advanced').hidden = original;
  for(const control of el('advanced').querySelectorAll('input,select'))control.disabled=original;
  for(const control of el('compression').querySelectorAll('input,select'))control.disabled=original;
  el('run').textContent=original?'원본 처리':'압축 시작';
  if (original) { el('policy').textContent = '원본 유지 · 재인코딩 없음'; resetResults(); el('run').disabled = !files.length; return; }
  el('run').disabled = !files.length;
  const [, side, quality] = presets[form.elements.preset.value];
  el('limit').hidden = form.elements.mode.value === 'auto';
  el('size').disabled = el('limit').hidden;
  el('policy').textContent = '긴 변 최대 ' + (el('side').value || side) +
    ' px · 시작 화질 ' + Math.round(quality * 100) + '% · ' +
    extensionFor(outputType()).slice(1).toUpperCase();
  resetResults();
}
form.addEventListener('input', event=>{if(!el('privacy').contains(event.target))updateSettings();else resetResults();});
updateSettings();

function select(list) {
  if (busy) return;
  files = Array.from(list).slice(0, 50);
  el('nameLabel').textContent = files.length > 1 ? '공통 이름' : '파일 이름';
  el('prefix').value = files.length === 1 ? originalStem(files[0]) : '';
  renderNamePreview();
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
  el('save').disabled = value || !output.some(x=>x.selected);
  for (const control of form.elements) {
    control.disabled = value || (form.elements.preset.value==='3'&&(el('advanced').contains(control)||el('compression').contains(control)||el('outputFormat').contains(control))) || (control === el('size') && el('limit').hidden);
  }
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !files.length) return;
  resetResults();
  const index=Number(form.elements.preset.value);
  const [, side, quality, minSide, minQuality] = presets[index] || presets[0];
  const policy = { original:index===3, metaPolicy:createPolicy(['general','share','document','original'][index],{remove:Object.fromEntries(CATEGORIES.map((key,i)=>[key,privacyState[index][i]]))}), returnCandidate:true, side: Number(el('side').value) || side, quality, minSide, minQuality,
    type: outputType(),
    ...(form.elements.preset.value === '2' ? {maxPixels:6000000,minPixels:1500000,minShort:800} : {}) };
  const mode = index===3?'auto':form.elements.mode.value;
  const limit = mode === 'auto' ? Infinity : Math.floor(Number(el('size').value) *
    (el('unit').value === 'MB' ? 1000000 : 1000));
  const names = new Set();
  batch = {policy,mode,limit};
  el('results').hidden = false;
  lock(true);
  try {
    let used = 0;
    for (const [index, file] of files.entries()) {
      el('report').textContent = (index + 1) + ' / ' + files.length + ' 처리 중';
      const budget = mode === 'total' ? Math.max(0, Math.floor((limit - used) / (files.length - index))) : limit;
      try {
        const result = await compress(file, policy, budget);
        const {blob,width,height,overLimit}=result;
        const stem = outputStem(file, index);
        const extension = extensionFor(blob.type);
        let name = stem + extension, duplicate = 2;
        while (names.has(name.toLowerCase())) name = stem + '-' + duplicate++ + extension;
        names.add(name.toLowerCase());
        if (!overLimit) used += blob.size;
        output.push({ ...result, name, file, overLimit:!!overLimit, selected:!overLimit });
      } catch (error) {
        addLine('errors', file.name + ' · ' + (policy.original && /꼬리|tail|모션/i.test(error.message)?'원본 유지 불가: 특수 이미지 또는 추가 데이터가 포함되어 있습니다. 일반 압축 모드를 선택하면 추가 데이터가 손실될 수 있습니다.':error.message));
      }
    }
    if (mode === 'total') {
      // Each rejected blob already satisfies this preset's quality and resolution floors.
      // Fund smaller candidates first without decoding the originals again.
      const candidates = output.filter(result => result.overLimit)
        .sort((left, right) => left.blob.size - right.blob.size);
      for (const result of candidates) {
        if (result.blob.size > limit - used) break;
        used += result.blob.size;
        result.overLimit = false;
        result.selected = true;
      }
    }
    renderResults();
  } finally {
    lock(false);renderResults();
  }
});
function renderResults() {
  const selected=output.filter(x=>x.selected), exceeded=output.filter(x=>x.overLimit);
  el('report').textContent=files.length+'장 · 기준 충족 '+(output.length-exceeded.length)+'장 · 기준 초과 '+exceeded.length+'장 · 처리 실패 '+(files.length-output.length)+'장';
  el('items').replaceChildren();
  for(const result of output){
    const item=addLine('items','');
    const row = document.createElement('div');
    row.className = 'result-file';
    const check = Object.assign(document.createElement('input'), {type:'checkbox', checked:result.selected, disabled:busy});
    check.setAttribute('aria-label', result.name + ' 일괄 저장에 포함');
    check.addEventListener('change', () => { result.selected = check.checked; renderResults(); });
    const filename = Object.assign(document.createElement('button'), {
      type:'button', className:'file-download', textContent:result.name, disabled:busy,
    });
    filename.setAttribute('aria-label', result.name + ' 다운로드');
    filename.addEventListener('click', async () => {
      if (busy) return;
      if (result.overLimit && !confirm(result.name + ' · 용량 기준 초과. 저장할까요?')) return;
      await saveResults([result]);
      el('items').querySelectorAll('.file-download')[output.indexOf(result)]?.focus();
    });
    const info = document.createElement('span');
    info.textContent = sizeLabel(result.blob.size) +
      (result.width ? ' · '+result.width+' × '+result.height : '') +
      (result.overLimit ? ' · 기준 초과' : '');
    const selection = document.createElement('label');
    selection.className = 'file-selection';
    selection.append(check);
    row.append(selection, filename, info);
    item.append(row);
    if(result.report?.warnings?.some(w=>w.code==='kept-original')){const warning=document.createElement('p');warning.className='format-warning';const wasKept=result.report.warnings.find(w=>w.code==='kept-original');warning.textContent='재압축하면 커져 원본 유지 · 메타데이터만 정리'+(/원본 형식/.test(wasKept.message)?' · 형식 '+blob_type_label(result.blob.type)+' 유지':'');item.append(warning);}
    if(result.report?.warnings?.some(w=>w.code==='webp-fallback')){const warning=document.createElement('p');warning.className='format-warning';warning.textContent='WebP 미지원 · JPG로 저장';item.append(warning);}
    if(result.report){const detail=document.createElement('details');const summary=document.createElement('summary');summary.textContent='메타데이터 · 제거 '+result.report.removed.length+' · 유지 '+result.report.kept.length+' · 보존 실패 '+result.report.preservationFailed.length;detail.append(summary);for(const entry of result.report.items){const p=document.createElement('p');p.textContent=entry.label+' · '+({'removed':'제거','kept':'유지','not-present':'없음','preservation-failed':'보존 실패','verification-failed':'검증 실패'}[entry.outcome]||entry.outcome)+(entry.detail?' · '+entry.detail:'');detail.append(p);}for(const w of [...result.report.warnings,...result.report.special]){const p=document.createElement('p');p.textContent=w.message||w.kind+' · '+w.action;detail.append(p);}item.append(detail);}
  }
  el('all').hidden=!output.length; el('all').open=true;
  el('retryPanel').hidden=!exceeded.length;
  el('retry').disabled=busy;el('includeOver').disabled=busy;el('retryMethod').disabled=busy;
  el('includeOver').checked=!!exceeded.length&&exceeded.every(x=>x.selected);
  el('save').disabled=busy||!selected.length;
  el('save').textContent=selected.length+' / '+files.length+'장 저장';
  el('selectedSummary').textContent='선택 '+selected.length+'장 · '+sizeLabel(total(selected.map(x=>x.blob)));
}
el('includeOver').addEventListener('change',()=>{if(busy)return;for(const x of output)if(x.overLimit)x.selected=el('includeOver').checked;renderResults();});
el('retry').addEventListener('click',async()=>{
  if(busy||!batch)return;
  const targets=output.filter(x=>x.overLimit), method=el('retryMethod').value;
  lock(true);renderResults();
  try{
    let remaining=batch.limit-total(output.filter(x=>!x.overLimit).map(x=>x.blob));
    for(const [i,x] of targets.entries()){
      const policy={...batch.policy};
      if(method==='quality'||method==='auto')policy.minQuality=Math.min(policy.minQuality,.30);
      if(method==='resize'||method==='auto'){policy.minSide=64;delete policy.minShort;delete policy.minPixels;}
      if(method==='quality'){policy.side=Math.max(x.width,x.height);policy.minSide=policy.side;delete policy.minShort;delete policy.minPixels;}
      if(method==='webp')policy.type='image/webp';
      const budget=batch.mode==='total'?Math.max(0,Math.floor(remaining/(targets.length-i))):batch.limit;
      try{
        const next=await compress(x.file,policy,budget);
        if(!next.overLimit||next.blob.size<x.blob.size){
          Object.assign(x,next,{overLimit:!!next.overLimit,selected:!next.overLimit||x.selected});
          {const ext=next.blob.type==='image/webp'?'.webp':'.jpg';const stem=x.name.replace(/\.[^.]+$/,'');let name=stem+ext,n=2;while(output.some(y=>y!==x&&y.name.toLowerCase()===name.toLowerCase()))name=stem+'-'+(n++)+ext;x.name=name;}
        }
        if(!x.overLimit)remaining-=x.blob.size;
      }catch(error){addLine('errors',x.name+' · 재시도 실패: '+error.message);}
    }
  }finally{lock(false);renderResults();}
});
async function saveResults(selected) {
  lock(true);
  renderResults();
  try {
    for (const result of selected) {
      const audit = auditFile(new Uint8Array(await result.blob.arrayBuffer()), result.metaPolicy, result.expect);
      if (!audit.pass) throw Error('최종 개인정보 감사 실패: '+result.name);
    }
    if (selected.length === 1) download(selected[0].blob, selected[0].name);
    else download(await zip(selected), 'image-tools.zip');
  } catch (error) {
    addLine('errors', '저장 차단: '+error.message);
  } finally {
    lock(false);
    renderResults();
  }
}
el('save').addEventListener('click', async () => {
  const selected = output.filter(x => x.selected);
  if (busy || !selected.length) return;
  const over = selected.some(x => x.overLimit) || (batch?.mode === 'total' && total(selected.map(x => x.blob)) > batch.limit);
  if ((over || selected.length !== files.length) && !confirm('저장 '+selected.length+'/'+files.length+'장'+(over?' · 용량 기준 초과 포함':'')+'. 계속할까요?')) return;
  await saveResults(selected);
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
  let pendingUpdate, reloadRequested=false;
  const updateButton=el('updateApp');
  function offer(worker){if(worker){pendingUpdate=worker;updateButton.hidden=false;}}
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(reloadRequested)location.reload();});
  updateButton.addEventListener('click',()=>{
    if(busy||!pendingUpdate)return;
    if((files.length||output.length)&&!confirm('업데이트하면 현재 선택과 결과가 초기화됩니다. 계속할까요?'))return;
    reloadRequested=true;pendingUpdate.postMessage({type:'ACTIVATE_UPDATE'});
  });
  navigator.serviceWorker.register('./sw.js').then(reg=>{
    if(navigator.serviceWorker.controller)offer(reg.waiting);
    reg.addEventListener('updatefound',()=>{const worker=reg.installing;worker?.addEventListener('statechange',()=>{if(worker.state==='installed'&&navigator.serviceWorker.controller)offer(worker);});});
    reg.update().catch(()=>{});
  }).catch(error=>console.warn('오프라인 캐시 설정 실패',error));
}
