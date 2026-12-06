# Image Tools v1.1.0

[서비스 실행](https://hahnjunhee.github.io/image-tools/) · 브라우저 내 JPG/PNG/WebP 이미지 처리. 이미지 파일을 서버에 전송하지 않는다.

## 사용법
1. 이미지 선택(최대 50장).
2. 일반 사진 / 공유·웹 / 서류·증빙 / 원본 유지 선택.
3. 자동 압축 / 장당 제한 / 전체 제한 선택(원본 유지 제외).
4. 개인정보 설정에서 12개 그룹의 제거 여부 선택.
5. 처리 후 결과와 경고 확인. 초과 후보는 선택적으로 포함하거나 원본에서 재압축한다.
6. 개별 파일 또는 ZIP 저장.

KB=1,000바이트, MB=1,000,000바이트. 전체 제한은 ZIP 헤더를 제외한 이미지 바이트 합계다. 초과 후보 포함은 사용자 확인이 필요하며 개인정보 감사 실패 파일은 저장하지 않는다. 자동 압축은 재인코딩 결과가 원본보다 클 수 있다. 장당 40MB 제한, 재인코딩은 4,000만 화소 제한. 애니메이션 PNG/WebP는 원본 유지에서 지원하고 재인코딩은 거부한다.

## 개인정보 및 제한
메타데이터는 선택 정책에 따라 제거하거나 보존한다. 원본 유지에서는 지원되는 압축 데이터와 기술 정보를 보존하고 검증한다. 형식 및 태그에 따라 보존 실패가 발생할 수 있으며 결과에 보고한다. 이미지에 보이는 정보, 파일명, 유지한 썸네일 내부, ICC 본문 등에 포함된 개인정보까지 제거하는 기능은 아니다. 특수 이미지 및 미지원 형식은 거부될 수 있다. [상세 지원 범위](docs/meta-support.md).

## 실행과 검증
- Node.js: `npm run verify`
- 로컬 실행: `python -m http.server 8768`
- 브라우저 검증: Pillow, Playwright 및 테스트 의존성 설치 후 `npm run test:browser`. Chromium 경로는 IMAGE_TOOLS_CHROMIUM으로 지정 가능.
- GitHub Pages는 main 루트 게시. 최초 온라인 방문 후 오프라인 사용 가능. 업데이트 버튼을 통해 새 버전을 적용한다. v1.0에서 갱신이 안 되면 기존 탭/PWA 종료 후 재접속한다.

## 프로젝트 기록
- [v1.1.0 출시 및 복구 기록](docs/releases/v1.1.0.md)
- [GPT·Claude 협업 개발 표준](docs/development-workflow.md)
- [메타데이터 API](docs/meta-api.md)
- [QA 이슈 #4](https://github.com/hahnjunhee/image-tools/issues/4)

현재 유지보수 단계. 실기기 기능 검증 및 Safari/Firefox 호환성은 후속 과제다.

## 기존 코드
my-claude/app/collect/files.js의 비율 유지 리사이즈 규칙 및 관련 테스트, app/collect/ui.js의 디코딩과 Canvas 인코딩 방식을 재사용한다.
