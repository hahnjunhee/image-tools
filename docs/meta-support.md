# 메타데이터 엔진 — 형식별 지원 범위와 제한 (v1.1)

실측·테스트 근거는 PR 본문과 `test/meta/`. 지원 여부를 검증하지 못한 항목은 "미검증"으로 표기했다.

## 형식별 지원

| 항목 | JPEG | PNG | WebP |
|---|---|---|---|
| 원본 유지(재인코딩 없음) | O (SOF0/1/2 허프만) | O | O (VP8/VP8L/ALPH, 애니메이션 청크 보존) |
| EXIF 파싱·허용 목록 재작성 | APP1 | eXIf | EXIF 청크(`Exif\0\0` 접두 허용) |
| XMP | APP1 (확장 XMP는 제거) | iTXt `XML:com.adobe.xmp` (비압축만 해석) | XMP 청크 |
| IPTC / 8BIM | APP13 | 해당 없음(XMP로만) | 해당 없음 |
| 텍스트/시간 | COM | tEXt·zTXt·iTXt(키워드로 분류), tIME | — |
| 썸네일 | EXIF IFD1, JFIF 내장, JFXX, 8BIM | prVW | — |
| 색상 프로파일 | APP2 ICC·APP14 Adobe 보존 | iCCP·sRGB·gAMA·cHRM·cICP·HDR 청크 보존 | ICCP 보존 |
| 투명도·비트 심도 | — | IHDR/tRNS/PLTE 보존 | ALPH·VP8L·VP8X 알파 보존 |
| 방향 | EXIF Orientation 보존(원본 유지) | eXIf | EXIF |
| C2PA | APP11 JUMBF | caBX | C2PA 청크 |
| 꼬리 데이터 | 거부/제거(정책) | 거부/제거 | 거부/제거 |

재인코딩 흐름(`extractKeepSet`→`insertKeepSet`)은 위 소스 형식 × JPEG/PNG/WebP 결과 9조합을 테스트한다. 소스와 결과 형식이 다르면 PNG 텍스트·COM 같은 컨테이너 전용 항목은 옮기지 못하고 `cross-format-unsupported`로 보고한다. IPTC는 JPEG 결과에만 넣을 수 있다.

## 설계 결정

* **자체 구현**(라이브러리 미채택). scrubpix 류는 거부 목록 방식이라 EOI 뒤 꼬리·ICC·날짜 유지를 못 한다. exifr는 읽기 전용이라 쓰기에 쓸 수 없다. 허용 목록 재작성·독립 감사·특수 데이터 거부가 요구사항이라 직접 작성하고, exifr·Pillow·ImageMagick은 **테스트 오라클로만** 사용한다(런타임 의존성 없음).
* 허용 목록: 유지 대상은 알려진 태그 + 값 형식 검사(형식·길이·제어문자) 통과분만 새 블록에 쓴다. 검사 실패 값은 복사하지 않고 `preservationFailed`로 보고한다.
* 원본 유지 모드는 압축 데이터 구간(SOF/DQT/DHT/SOS+스캔, PNG IDAT·기술 청크, WebP 이미지 청크)을 **바이트 그대로** 복사하고 SHA-256으로 전후 일치를 검증한다.
* 기술 정보 보호: Orientation, 해상도, 색 관련 EXIF 태그, ICC, Adobe APP14, 알파, 비트 심도, 애니메이션, HDR 청크. 형식 검사에 실패하면 `technical-tag-dropped` 경고와 함께 제거(방향은 감사가 `orientation-changed`로 차단).

## 제한과 미해결

1. **태그 ID를 신뢰한다.** 변조된 파일이 개인 값을 "카메라 설정" 같은 유지 태그로 위장하면 값 형식 검사(숫자형·길이·제어문자)로 대부분 걸러지지만 완전한 의미 검증은 불가능하다. 장당 `auditFile`은 제거 대상 값의 바이트 검색(`probe-leak`)까지만 한다.
2. **MakerNote 의존성**: 제조사 정보는 내부 오프셋에 의존한다. 유지로 설정해도 다른 항목을 제거해 EXIF를 다시 써야 하면 보존하지 못하고 `makernote-offsets`로 보고한다(다른 항목을 제거하지 않을 때만 원본 블록 그대로 유지).
3. **XMP**는 안전한 스칼라 값(촬영 일시·제조사/모델·카메라 설정 숫자·저작권 `dc:rights`·방향/해상도)만 재작성한다. 그 밖의 XMP 속성은 해당 항목이 유지 대상이어도 `xmp-unsupported-property`로 보고하고 복사하지 않는다. 유지 대상 속성만 들어 있고 시간대·특수 속성이 없으면 XMP 블록을 그대로 보존한다.
4. **압축된 XMP/프로필 텍스트**(PNG zTXt·압축 iTXt, `Raw profile type *`)는 해석하지 못해 항상 제거하고, 유지 대상이면 `opaque-block-removed`로 보고한다(동기 inflate 없음).
5. 유지한 **내장 미리보기(thumbnail)** 내부는 검사하지 않는다(`thumbnail-kept-unscanned` 경고).
6. ICC 프로필 본문과 PNG `iCCP`, 이미지 스캔 데이터 안에 숨긴 데이터는 구조 검증(`acsp` 서명, 길이)만 하고 내용은 검사하지 않는다.
7. JPEG은 SOF0/1/2(허프만)만 지원. 산술 부호화·무손실·계층 JPEG, 알 수 없는 마커는 `unsupported`로 거부한다(브라우저가 디코딩하지 못하는 형식).
8. HEIC/AVIF/GIF/TIFF 미지원. PNG 필수(대문자) 알 수 없는 청크(예: Apple `CgBI`)는 거부.
9. SEFT·모션포토·Ultra HDR은 **합성 fixture로만** 검증했다. 실제 Samsung/Pixel 원본 파일로는 검증하지 못했다(저장소에 개인 사진을 넣지 않기 위해). 실제 파일로 `analyzeMetadata`를 돌려 `special`을 확인하는 것을 권장한다.
10. 시간대 제거는 EXIF OffsetTime*, XMP/IPTC 날짜의 오프셋, PNG `Creation Time` 꼬리 표기만 처리한다. GPS 날짜·시각은 위치 항목으로 취급한다.
11. 브라우저별 Canvas 출력(Safari/Firefox)의 ICC·메타 삽입 동작은 확인하지 못했다. 엔진은 결과 바이트만 검사하므로 어떤 인코더 출력이든 정리하지만, 용량 추정(`estimateOverhead`)은 인코더가 추가한 블록을 모른다.
