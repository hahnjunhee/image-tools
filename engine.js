import * as M from './meta/index.js';
// Aspect-ratio rule adapted from my-claude app/collect/files.js.
export function planImageResize(width, height, max = 1600) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function checkPixelLimit(width, height) {
  if (width * height > 40_000_000) throw Error('원본이 4,000만 화소를 초과합니다');
}

function verifyFormat(source) {
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  if (view.byteLength < 12) throw Error('지원하지 않거나 손상된 파일');
  if (view.getUint16(0) === 0xffd8) return;
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) {
    for (let offset = 8; offset + 12 <= view.byteLength;) {
      if (view.getUint32(offset + 4) === 0x6163544c) throw Error('움직이는 PNG는 지원하지 않습니다');
      offset += view.getUint32(offset) + 12;
    }
    return;
  }
  if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    for (let offset = 12; offset + 8 <= view.byteLength;) {
      const chunk = view.getUint32(offset);
      if (chunk === 0x414e494d || chunk === 0x414e4d46) throw Error('움직이는 WebP는 지원하지 않습니다');
      const length = view.getUint32(offset + 4, true);
      offset += 8 + length + (length % 2);
    }
    return;
  }
  throw Error('JPG, PNG, WebP 이미지만 처리할 수 있습니다');
}

async function recompress(file, policy, limit) {
  if (file.size > 40_000_000) throw Error('원본 파일이 40 MB를 초과합니다');
  const source = new Uint8Array(await file.arrayBuffer());
  const metaPolicy = policy.metaPolicy || M.createPolicy('share');
  if(policy.original){
    const result=M.applyOriginal(source,metaPolicy);
    if(!result.ok)throw Error(result.message);
    return {blob:new Blob([result.bytes],{type:'image/'+result.format}),report:result.report,expect:result.expect,metaPolicy,overLimit:false};
  }
  const ks=M.extractKeepSet(source,metaPolicy);
  if(!ks.ok)throw Error(ks.message);
  verifyFormat(source);
  checkPixelLimit(ks.width, ks.height);
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw Error('이미지를 열 수 없습니다');
  }
  const canvas = document.createElement('canvas');
  try {
    checkPixelLimit(bitmap.width, bitmap.height);
    const longest = Math.max(bitmap.width, bitmap.height), shortest = Math.min(bitmap.width, bitmap.height);
    const maxByPixels = policy.maxPixels ? Math.floor(longest * Math.sqrt(policy.maxPixels / (bitmap.width * bitmap.height))) : longest;
    let side = Math.min(policy.side, longest, maxByPixels);
    const requestedFloor = Math.max(policy.minSide || 1, policy.minShort ? Math.ceil(longest * policy.minShort / shortest) : 1, policy.minPixels ? Math.ceil(longest * Math.sqrt(policy.minPixels / (bitmap.width * bitmap.height))) : 1);
    const minSide = Math.min(side, requestedFloor);
    let closest;
    if (!Number.isFinite(side) || side < 1 || !Number.isFinite(minSide) || minSide < 1) throw Error('잘못된 해상도 설정');
    let type=policy.type;
    let fallback=false;
    const encode = async quality => {
      let blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality));
      if(type==='image/webp' && (!blob||blob.type!==type)){
        type='image/jpeg';fallback=true;
        const ctx=canvas.getContext('2d');ctx.globalCompositeOperation='destination-over';ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.globalCompositeOperation='source-over';
        blob=await new Promise(resolve=>canvas.toBlob(resolve,type,quality));
      }
      if (!blob || blob.type !== type) throw Error('이 브라우저에서 선택한 형식으로 저장할 수 없습니다');
      const result=M.insertKeepSet(new Uint8Array(await blob.arrayBuffer()),ks.keepSet,metaPolicy);
      if(!result.ok)throw Error(result.message);
      const final=new Blob([result.bytes],{type:'image/'+result.format});
      if(fallback)result.report.warnings.push({code:'webp-fallback',message:'WebP 인코딩 미지원으로 JPG 저장'});
      final.meta={report:result.report,expect:result.expect,metaPolicy};
      return final;
    };
    while (true) {
      const { width, height } = planImageResize(bitmap.width, bitmap.height, side);
      Object.assign(canvas, { width, height });
      const context = canvas.getContext('2d', { alpha: type !== 'image/jpeg' });
      if (type === 'image/jpeg') {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(bitmap, 0, 0, width, height);
      const preferred = await encode(policy.quality);
      if (!closest || preferred.size < closest.blob.size) closest = {blob: preferred, width, height};
      if (preferred.size <= limit) return { blob: preferred, width, height, ...preferred.meta };
      const minimum = await encode(policy.minQuality);
      if (minimum.size < closest.blob.size) closest = {blob: minimum, width, height};
      if (minimum.size <= limit) {
        let best = minimum, low = policy.minQuality, high = policy.quality;
        for (let step = 0; step < 6; step++) {
          const quality = (low + high) / 2;
          const blob = await encode(quality);
          if (blob.size <= limit) { best = blob; low = quality; }
          else high = quality;
        }
        return { blob: best, width, height, ...best.meta };
      }
      if (side === minSide) {
        if (policy.returnCandidate) return {...closest, ...closest.blob.meta, overLimit: true};
        throw Error('프리셋의 최소 화질과 해상도에서 용량 제한을 맞출 수 없습니다');
      }
      side = Math.max(minSide, Math.floor(side * 0.8));
    }
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

// 다시 압축한 결과가 원본 이상으로 커지면, 화소는 그대로 두고 메타데이터만 정책대로 제거한 원본을 쓴다.
// 조건: 원본(제거 후)이 제한 이하이고 재압축 결과보다 크지 않을 때. 원본 형식이 요청한 출력 형식과 달라도 대체한다(이슈 #8).
export function preferOriginal(encodedSize, stripped, limit = Infinity) {
  return Boolean(stripped?.ok) && stripped.bytes.length <= limit && stripped.bytes.length <= encodedSize;
}

export async function compress(file, policy, limit = Infinity) {
  const result = await recompress(file, policy, limit);
  if (policy.original || result.blob.size < file.size) return result;
  const metaPolicy = result.metaPolicy;
  const stripped = M.applyOriginal(new Uint8Array(await file.arrayBuffer()), metaPolicy);
  if (!preferOriginal(result.blob.size, stripped, limit)) return result;
  const report = stripped.report;
  const formatKept = 'image/' + stripped.format !== policy.type;
  report.warnings.push({ code: 'kept-original', message: '다시 압축하면 원본보다 커져 화소는 그대로 두고 메타데이터만 정리했습니다' + (formatKept ? ' (원본 형식 ' + stripped.format.toUpperCase() + ' 유지)' : '') });
  return { blob: new Blob([stripped.bytes], { type: 'image/' + stripped.format }), report, expect: stripped.expect, metaPolicy, overLimit: false };
}
