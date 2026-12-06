# 메타데이터 엔진 공개 API (v1.1, `meta/`)

대상 계획: `docs/plans/v1.1/plan-v1.2.md`. 순수 JavaScript(ES 모듈), 브라우저·Worker·Node 공통, 외부 의존성 없음, 네트워크 요청 없음. 입력은 `Uint8Array | ArrayBuffer`. 모든 함수는 **동기**이며 입력 문제는 예외 대신 `{ ok:false, status, code, message, blockSave:true }`로 반환한다(잘못된 `policy`/`keepSet` 같은 프로그래밍 오류만 throw). 큰 파일은 Worker에서 호출한다(22MB JPEG 기준 약 0.3초, Node 측정).

## 1. 정책

```js
import { createPolicy, CATEGORIES, CATEGORY_LABELS } from './meta/index.js';
createPolicy('general');                              // 'general' | 'share' | 'document' | 'original'
createPolicy('original', { preset: 'enhanced' });     // 'basic'(제거 7) | 'enhanced'(10) | 'full'(12)
createPolicy('document', { remove: { datetime: true } }); // 항목별 덮어쓰기(true=제거). 모드마다 독립 객체
createPolicy('original', { trailer: 'strip' });       // 꼬리 데이터 제거 허용(§3)
// 결과: { mode, remove:{ location:true, datetime:false, … 12개 }, trailer:'reject'|'strip' }
```

12개 항목: `location, datetime, device, deviceId, cameraSettings, author, copyright, editHistory, descriptionTags, thumbnail, makerNote, other`. 기본 제거 수(v1.2): 일반 8 / 공유 12 / 서류 11 / 원본 7.

항상 적용(정책과 무관): 시간대(OffsetTime*, XMP/IPTC 시간대, PNG Creation Time 시간대) 제거, 촬영 일시는 `DateTimeOriginal`(+`DateTimeDigitized`) 중심, 해석할 수 없는 블록은 제거(fail-closed).

## 2. 함수

| 함수 | 용도 |
|---|---|
| `analyzeMetadata(input)` | 원본 분석(변경 없음). 항목별 발견 여부·특수 데이터·경고 |
| `applyOriginal(input, policy)` | **재인코딩 없는** 처리. 압축 데이터 바이트 유지, 메타데이터 블록만 교체/제거 |
| `extractKeepSet(input, policy)` | 압축 **전** 원본에서 유지 대상만 추출(`structuredClone`/postMessage 가능) |
| `estimateOverhead(keepSet, 'jpeg'\|'png'\|'webp')` | 유지 대상 삽입 시 추가될 바이트(JPEG·PNG는 정확, WebP는 VP8X 18B 포함 상한) |
| `insertKeepSet(compressed, keepSet, policy)` | 재인코딩된 이미지의 모든 메타데이터를 정리하고 유지 대상만 삽입 |
| `auditFile(output, policy, expect?)` | 독립 감사. 저장 직전 최종 바이트에 대해 호출 |
| `imageDataHash(input)` | 압축 이미지 데이터 SHA-256(메타데이터 제외) |
| `createPolicy`, `removedCount(policy)` | 정책 |

### 2.1 처리 결과 `MetaResult` (`applyOriginal`, `insertKeepSet`)

```js
{ ok:true, status:'ok'|'ok-with-warnings', format, bytes:Uint8Array,
  overheadBytes,   // 결과 크기 − 입력 크기 (applyOriginal은 음수 가능)
  report, expect,  // expect는 auditFile에 그대로 전달(불투명)
  blockSave:false }
{ ok:false, status:'corrupt'|'unsupported'|'special'|'too-large'|'verify-failed', code, message, blockSave:true, report? }
```

* `ok-with-warnings` = **보존 실패가 있음**(유지하려던 정보가 빠짐). 저장은 가능하지만 UI가 `report.preservationFailed`를 반드시 보여야 한다.
* `blockSave:true`(실패)는 저장 대상에서 제외한다. `verify-failed`(개인정보 제거 검증 실패·이미지 데이터 변경)와 `corrupt`는 "포함 예외"를 허용하지 않는다. `special`(특수 데이터 거부)과 `unsupported`는 "변경하지 않은 원본 사용" 또는 재압축 모드를 안내한다.
* `applyOriginal`은 내부에서 `auditFile`을 실행한다. 통과하지 못하면 결과 바이트를 돌려주지 않는다.
* `insertKeepSet`도 같다. 호출 측은 **최종 용량 검사를 `res.bytes.length`로** 한다(메타 포함).

`extractKeepSet`은 `{ ok:true, keepSet, report }`를 반환한다(`unsupported`/`too-large`만 `ok:false`). 컨테이너를 읽을 수 없는 손상 원본은 `ok:true`이며 `keepSet.failed`에 유지 대상 전부가 `source-unreadable`로 기록된다(브라우저가 디코딩할 수 있으면 압축은 계속 가능, 제거는 항상 안전).

### 2.2 `Report` (파일별 결과 화면용)

```js
{
  mode, format,
  items: [{ category, label, decision:'remove'|'keep', found:boolean,
            outcome:'removed'|'kept'|'not-present'|'preservation-failed'|'verification-failed',
            detail? }],                     // 12개 항목이 항상 전부 들어 있음
  removed:[category…], kept:[category…],
  preservationFailed:[{ category, reason, detail }],   // 유지 대상인데 보존 못함
  verificationFailed:[{ category, code, detail }],     // 제거 대상인데 남음 → 실패 결과
  technicalKept:['orientation','icc','alpha','bitdepth','animation'],
  special:[{ kind, action:'rejected'|'stripped'|'dropped'|'removed'|'kept-if-unmodified'|'reference-removed', bytes }],
  warnings:[{ code, message }]    // timezone-removed, c2pa-invalidated, c2pa-removed, c2pa-kept-unmodified,
                                  // zero-padding-removed, exif-malformed, thumbnail-kept-unscanned, technical-tag-dropped …
}
```

`preservationFailed[].reason` 주요 값: `makernote-offsets`(제조사 정보는 내부 오프셋 의존 → 재작성 불가), `xmp-unsupported-property`, `invalid-datetime`, `unexpected-value-type`, `exif-malformed`, `exif-unreadable`, `xmp-unparseable`, `iptc-unparseable`, `opaque-block-removed`(압축/불투명 프로필 텍스트), `cross-format-unsupported`(PNG 텍스트 → JPEG 등), `iptc-not-supported-in-format`, `source-unreadable`, `missing-after-write`, `not-carried-in-reencode`.

### 2.3 `AnalysisResult`

```js
{ ok:true, format, size, categories:{ [category]:{ found, count, bytes } },
  technical:{ orientation?, icc, alpha, animated, bitDepth?, density? },
  special:[{ kind:'mpf'|'ultra-hdr'|'motion-photo'|'seft'|'unknown-trailer'|'c2pa', blocking, strippable, bytes }],
  warnings, malformed, hasTimezone }
```

### 2.4 `AuditResult`

```js
{ ok:true, pass:boolean,           // false → 저장 차단
  findings:[{ severity:'fail'|'warn', code, category?, message }],
  present:{ [category]:boolean },  // 결과 파일에 실제로 남은 항목(재파싱 결과)
  probesChecked, keptMissing:[category…], structure:{ valid, format }, orientation, imageHash }
```

`fail` 코드: `removed-category-present`, `probe-leak`(제거된 값이 바이트에서 발견), `timezone-present`, `trailing-data`, `unverifiable-block`(해석 불가 블록), `structure-invalid`, `image-data-changed`, `icc-changed`, `orientation-changed`, `orientation-not-normalized`.

## 3. 특수 데이터 처리

`applyOriginal`(원본 유지)에서만 거부/제거를 판단한다. 재인코딩 흐름에서는 픽셀이 새로 만들어지므로 `special`에 `action:'dropped'`로 보고만 한다(HDR 게인맵·모션 영상은 결과에 없음).

| 종류 | 기본 | `trailer:'strip'` |
|---|---|---|
| MPF / Ultra HDR 게인맵 | 거부(`special-mpf`) | 거부 |
| 모션포토 영상(EOI 뒤 `ftyp`) | 거부 | 꼬리 제거 |
| Samsung SEFT(`SEFH…SEFT`) | 거부 | 꼬리 제거 |
| 알 수 없는 꼬리(EOI/IEND/RIFF 뒤) | 거부 | 꼬리 제거 |
| 0 패딩(≤4KB) | 제거 + 경고 | 같음 |
| C2PA | 편집 이력 제거 시 제거, 유지 시 **파일을 변경하지 않을 때만** 유지, 변경하면 제거 + `c2pa-invalidated` | 같음 |

## 4. 통합 시나리오 (GPT 쪽 호출 순서)

**A. 재인코딩(일반·공유·서류)**
```js
const src = new Uint8Array(await file.arrayBuffer());
const ks = M.extractKeepSet(src, policy);                 // 압축 전. ks.report로 사전 안내 가능
const extra = M.estimateOverhead(ks.keepSet, outFormat);  // 용량 목표에서 미리 뺀다
// canvas 인코딩. 방향은 createImageBitmap(...,{imageOrientation:'from-image'})에서 이미 반영 → EXIF 방향을 다시 넣지 않는다.
const res = M.insertKeepSet(encodedBytes, ks.keepSet, policy);
if (!res.ok) → 저장 차단; res.bytes.length 로 최종 용량 판정(목표 초과 시 화질/해상도 재시도)
const audit = M.auditFile(res.bytes, policy, res.expect);  // insertKeepSet이 이미 실행했지만 저장 직전 재확인용
```
`keepSet`/`report`는 `postMessage`로 Worker와 주고받을 수 있다(Uint8Array만 포함).

**B. 원본 유지**
```js
const res = M.applyOriginal(src, policy);
if (!res.ok) { status === 'special'|'unsupported' → "변경하지 않은 원본 사용" 또는 재압축 안내; 'corrupt'|'verify-failed' → 저장 제외 }
```

**C. 변경 없는 원본 제출** — UI가 요구하면 엔진을 거치지 않는다.

## 5. 통합에 필요한 변경 (GPT 담당 파일 — 이 PR에서 수정하지 않음)

* `sw.js`: `shell` 목록에 아래 12개 파일 추가, 캐시 버전 증가.
  `meta/index.js meta/policy.js meta/bytes.js meta/exif.js meta/xmp.js meta/iptc.js meta/jpeg.js meta/png.js meta/webp.js meta/model.js meta/select.js meta/audit.js`
* `engine.js`: 압축 전 `extractKeepSet`, 인코딩 직후 `insertKeepSet`, 최종 크기는 `res.bytes.length`, 방향 재삽입 금지. 방향 정규화는 `imageOrientation:'from-image'`.
* `app.js`: `Report.items`로 파일별 제거/유지/보존실패/검증실패 표시, `blockSave`·`preservationFailed` 처리, 원본 유지 모드에서 `special` 안내와 `trailer:'strip'` 선택 UI(선택).
* `package.json` `verify`: 이 PR에서 `meta/*.js` 문법 검사를 추가했다(충돌 시 합치면 된다).
