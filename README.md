# 강제보충 작업구간 공유 — PWA (GitHub Pages 정적 배포 패키지)

기존 Apps Script 웹앱(v8, `…/exec`)은 **그대로 두고**, 같은 시트·같은 데이터를 쓰는
**안드로이드 «앱 설치» 가 가능한 진짜 PWA**를 GitHub Pages에 올리기 위한 정적 패키지입니다.
(구글 상단 배너 없음 · `display: standalone` 전체화면 · 주소창 없음)

## 파일 구성

| 파일 | 설명 |
|---|---|
| `index.html` | 웹앱 UI 100% 동일 + PWA 메타태그 + 통신 어댑터 `callServer()` + 서비스 워커 등록 + `📲 앱 설치` 미니 버튼 |
| `manifest.json` | 앱 이름(`강제보충`), `standalone`, 세로 고정, 테마 `#0f172a`, 아이콘 3종 |
| `sw.js` | 서비스 워커 — HTML은 Network-First, 아이콘은 Cache-First, **API 요청은 절대 캐시 안 함**, 버전 올리면 구 캐시 삭제 |
| `icons/icon-192.png`, `icons/icon-512.png` | 라운드 사각형 앱 아이콘 (`any`) |
| `icons/icon-maskable-512.png` (및 `-192`) | 안드로이드 원형/스퀴클 크롭 안전영역(중앙 70%) 준수 (`maskable`) |
| `preview_pwa_main.png` | 390×844 검수용 미리보기 스크린샷 (배포에 영향 없음, 지워도 됨) |

## 동작 방식 (같은 시트에 문 두 개)

- **기존 링크** `https://script.google.com/macros/s/AKfycbzh…/exec` → 예전처럼 Apps Script가 `Index.html`을 직접 서빙 (100% 그대로)
- **새 PWA 링크** `https://<아이디>.github.io/<레포>/` → 이 폴더의 정적 파일을 서빙하고,
  데이터 조회·체크·PLT·사진 AI·이어붙이기 저장은 모두 **같은 Apps Script URL의 JSON API(v9)** 로 호출합니다.
  - 읽기: `GET …/exec?api=1&action=listItems&_t=…`
  - 쓰기·AI·저장: `POST …/exec` (`Content-Type: text/plain;charset=utf-8`, 본문 `{"action":"…","args":[…]}`)
  - 이 정적 파일들에는 **어떤 키·인증값도 없습니다.** AI 호출과 시트 접근은 전부 Apps Script(`Code_v9_pwa_api.gs`) 서버 안에서만 일어납니다.

## GitHub Pages 활성화 (약 2분)

1. GitHub에 새 저장소를 만듭니다. (이름은 무엇이든 가능 — 예: `gangjebocung`)
   - 주소는 `https://<아이디>.github.io/gangjebocung/` 형태가 됩니다.
   - `<아이디>.github.io` 저장소로 만들면 주소는 `https://<아이디>.github.io/` 가 됩니다.
2. 이 폴더(`gangjebocung-pwa/`)의 **안쪽 내용물 전체**(`index.html`, `manifest.json`, `sw.js`, `icons/`)를 저장소 **루트**에 올립니다.
   - `preview_pwa_main.png` 와 이 `README.md` 는 올려도 되고 안 올려도 됩니다.
   - `.nojekyll`(빈 파일)도 패키지에 들어 있으니 함께 올리세요. GitHub Pages가 Jekyll 처리 없이 정적 파일을 그대로 서빙합니다.
3. 저장소 **Settings → Pages → Build and deployment**
   - Source: `Deploy from a branch` / Branch: `main` (또는 `master`) · 폴더: `/ (root)` → **Save**
4. 1~2분 뒤 `https://<아이디>.github.io/<레포>/` 를 안드로이드 크롬으로 엽니다.
   - 주소창 메뉴 `⋮` → **«앱 설치»** (또는 화면 오른쪽 아래 `📲 앱 설치` 버튼)
   - 설치하면 홈 화면에 아이콘이 생기고, 열면 주소창·구글 상단 배너 없이 전체화면으로 뜹니다.
5. **선행 조건(서버)**: Apps Script 프로젝트에 `deliverables/gangjebocung-webapp/Code_v9_pwa_api.gs` 를 `Code.gs` 로 반영해
   **기존과 같은 웹 앱 URL의 새 버전(v9)** 으로 배포되어 있어야 합니다. (실행 주체: 나 / 액세스: 모든 사용자)
   - 배포 전에는 기존 v8 함수가 `doPost`를 지원하지 않으므로 PWA에서 “서버 응답을 해석하지 못했어요”가 뜹니다.

## 업데이트할 때

- 앱 화면을 고쳐 다시 올릴 때는 `sw.js` 의 `SW_VERSION` 문자열을 올려 주세요 (예: `…-v1.0.0` → `…-v1.0.1`).
  그러면 새 서비스 워커가 설치되면서 이전 캐시가 자동으로 지워집니다.
- HTML 자체는 Network-First라서 GitHub Pages 반영(보통 1~10분) 뒤에는 새로고침만 해도 최신 화면을 받습니다.
- 앱을 홈 화면에 설치한 뒤에도 서버(`Code.gs`) 배포만 새 버전으로 바꾸면 앱 업데이트 없이 바로 반영됩니다.
