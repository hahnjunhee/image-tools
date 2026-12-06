// 12 privacy categories and per-mode defaults (plan v1.2: remove counts 8 / 12 / 11 / 7).
export const CATEGORIES = ['location', 'datetime', 'device', 'deviceId', 'cameraSettings', 'author', 'copyright', 'editHistory', 'descriptionTags', 'thumbnail', 'makerNote', 'other'];
export const CATEGORY_LABELS = {
  location: '위치 정보', datetime: '촬영 일시', device: '기기 정보', deviceId: '기기 식별정보',
  cameraSettings: '카메라 설정', author: '작성자 정보', copyright: '저작권 정보', editHistory: '편집 이력',
  descriptionTags: '설명·태그', thumbnail: '내장 미리보기', makerNote: '제조사 전용 정보', other: '기타 메타데이터',
};
export const MODES = ['general', 'share', 'document', 'original'];

const BASIC = ['location', 'deviceId', 'author', 'editHistory', 'descriptionTags', 'thumbnail', 'makerNote'];
const DEFAULT_REMOVE = {
  general: [...BASIC.filter((c) => c !== 'descriptionTags'), 'descriptionTags', 'other'], // 8: all but datetime/device/cameraSettings/copyright
  share: [...CATEGORIES],
  document: CATEGORIES.filter((c) => c !== 'datetime'),
  original: BASIC,
};
export const ORIGINAL_PRESETS = {
  basic: BASIC,
  enhanced: [...BASIC, 'datetime', 'device', 'other'],
  full: [...CATEGORIES],
};

export function createPolicy(mode, options = {}) {
  if (!MODES.includes(mode)) throw new TypeError(`알 수 없는 모드: ${mode}`);
  let list = DEFAULT_REMOVE[mode];
  if (options.preset) {
    if (mode !== 'original') throw new TypeError('preset은 원본 유지 모드에서만 사용합니다');
    if (!ORIGINAL_PRESETS[options.preset]) throw new TypeError(`알 수 없는 preset: ${options.preset}`);
    list = ORIGINAL_PRESETS[options.preset];
  }
  const remove = Object.fromEntries(CATEGORIES.map((c) => [c, list.includes(c)]));
  for (const [key, value] of Object.entries(options.remove || {})) {
    if (!CATEGORIES.includes(key)) throw new TypeError(`알 수 없는 항목: ${key}`);
    remove[key] = Boolean(value);
  }
  return { mode, remove, trailer: options.trailer === 'strip' ? 'strip' : 'reject' };
}

export const removedCount = (policy) => CATEGORIES.filter((c) => policy.remove[c]).length;
export const isKept = (policy, category) => !policy.remove[category];

// Accepts only objects shaped like createPolicy() output; a malformed policy must never silently keep data.
export function assertPolicy(policy) {
  if (!policy || typeof policy !== 'object' || !policy.remove || typeof policy.remove !== 'object') throw new TypeError('policy가 올바르지 않습니다');
  for (const c of CATEGORIES) if (typeof policy.remove[c] !== 'boolean') throw new TypeError(`policy.remove.${c}가 boolean이 아닙니다`);
  return policy;
}
