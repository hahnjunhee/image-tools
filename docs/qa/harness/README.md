# QA 하네스

환경변수: `QA_ROOT`(검사할 앱 폴더, 기준 커밋 체크아웃), `QA_WORK`(작업 폴더), `PW_MODULES`(playwright가 있는 node_modules 경로).
PWA 테스트(`t10.mjs`)는 `QA_SCRATCH` 아래에 `qanew`(앱 사본)와 `qaold`(`origin/main` 사본), `qaw/`가 필요하다.

1. `cd $QA_WORK && python3 -m pip install pillow piexif numpy && python3 mkfx.py` (fx/ 생성)
2. `node t3.mjs && python3 chk3.py` 프리셋·개인정보 매트릭스 (3)
3. `node t3b.mjs` 개인정보 버튼·모드별 상태 (3)
4. `node t45.mjs` 용량 제한·ZIP (4), `node t5.mjs` 초과·재압축 (5)
5. `node t678.mjs && python3 chk6.py` 원본 유지·감사 차단·WebP 대체 (6,7,8)
6. `node t9.mjs` 모바일 (9), `node t10.mjs` PWA (10)

각 스크립트는 `lib.mjs`의 정적 서버(포트 8801~8807)를 쓴다. 결과 JSON은 작업 폴더에 저장된다.
