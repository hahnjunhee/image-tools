# Image Tools v1.0

JPG·PNG·WebP 정지 이미지를 브라우저에서 압축합니다. 이미지는 서버에 전송하지 않으며 ZIP과 개별 저장을 지원합니다. Canvas 출력으로 원본의 EXIF·IPTC·XMP를 복사하지 않습니다. 사진에 보이는 정보는 이미지에 남습니다. 기본 파일명에는 원본 이름이 남으므로 필요하면 공통 이름을 입력하세요.

전체 제한은 ZIP 헤더를 제외한 이미지 바이트의 합계입니다. 남은 예산을 남은 이미지 수로 나누며, 프리셋의 최소 화질·해상도까지 내려도 한도를 못 맞춘 파일은 결과에서 제외합니다. 자동 압축은 프리셋 기준으로 재인코딩하므로 작은 원본은 출력이 더 커질 수 있습니다. 애니메이션은 제외합니다. 1회 최대 50장, 장당 40 MB 및 4,000만 화소 제한을 적용합니다.

## 실행과 검증

- Node.js에서 `npm run verify`
- 저장소 루트에서 `python -m http.server 8768`으로 실행
- Chromium 통합 검증은 Pillow와 Playwright를 설치한 뒤 `python test/browser-check.py`로 실행. Chromium 실행 파일을 직접 지정할 때는 `IMAGE_TOOLS_CHROMIUM`을 사용합니다.
- GitHub Pages에서 게시 브랜치의 루트 디렉터리를 사용합니다. 첫 온라인 방문에서 서비스 워커가 앱 파일을 캐시한 다음 오프라인에서 열 수 있습니다.

## 기존 코드

`my-claude/app/collect/files.js`의 비율 유지 리사이즈 규칙과 `test/collect-files-client.test.mjs`의 관련 사례를 재사용합니다. `app/collect/ui.js`의 이미지 디코딩, Canvas 인코딩, 애니메이션 제외 방식을 이 앱에 적용합니다.
