# 테스트

- `npm run verify` — 문법 검사 + `node --test`(엔진·메타데이터 단위 테스트). 브라우저 불필요.
- `npm run test:browser` — Chromium 실제 브라우저 테스트(별도 의존성: `pip install playwright pillow`, 선택: `IMAGE_TOOLS_CHROMIUM=<chromium 경로>`).
  - `test/browser-check.py` UI·프리셋·개인정보 12항목·용량 제한·초과 후보·재압축 방식·전체 제한 재시도·원본 유지·감사 차단·WebP 대체·애니메이션 거부·QA #4 회귀
  - `test/browser-pwa.py` 오프라인, 업데이트 버튼, 새 버전 적용, 설치 실패
  - `test/browser-perf-a11y.py` 대용량 이미지, 접근성(선택: `AXE_JS=<axe.min.js>`)
- `IMAGE_TOOLS_ROOT=<앱 폴더>`로 다른 빌드를 검사할 수 있다(기본: 저장소 루트). 공통 도구는 `test/browser_helpers.py`.
