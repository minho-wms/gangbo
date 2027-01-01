/**
 * ============================================================
 *  강제보충 작업구간 공유 — Google Apps Script 서버 코드 (Code.gs)
 * ------------------------------------------------------------
 *  · 대상 시트: '강보+MGR'  (A~H 기존 열 보존 / I·J 웹앱 전용)
 *  · 하이/오더 판별은 시트의 B1 수식과 100% 동일한 규칙을 사용
 *  · 업무지시 사진 업로드 → Gemini Vision(gemini-3.5-flash-lite) 표 추출
 *  · 체크는 F열(⬛️/☑️) + I·J열(작업자/완료시각)만 수정
 *  · PLT 수거요청(togglePlt)은 H열만 수정 (체크·작업자·완료시각은 보존)
 *
 *  [v9 추가] PWA(GitHub Pages)용 JSON API — 같은 배포 URL 하나로 두 문을 연다.
 *    · 일반 접속(GET …/exec)                    → 기존 그대로 Index HTML (HtmlService)
 *    · GET  …/exec?api=1&action=getState|ping|listItems → 읽기 전용 JSON
 *    · POST …/exec (Content-Type: text/plain)   → { action, args } JSON 화이트리스트 실행
 *  [v11 추가]
 *    · 다중 워크스페이스: workspace='gangbo'(기본, 강보+MGR) | 'mgr'(MGR 탭, ensureMgrSheet_ 자동 생성)
 *    · CacheService 10초 캐시(state_v11_<ws>) + 쓰기 즉시 무효화 + force=1 강제 재조회(95KB 초과 시 캐시 생략)
 *    · parseSheetLink: 구글 시트 링크에서 탭/형식 자동 판별(MGR-1 7층 필터·강보-1·강보+MGR·업무지시 9열)
 *    · MGR 사진/TSV 업로드(구분: 강제보충/보충/보충+강제보충), 실사 토글(togglePlt + workspace='mgr')
 *    ※ v9 API/동작은 기본값(workspace 생략 = 'gangbo')으로 100% 하위 호환.
 *
 *  [설치] 이 파일과 Index.html을 브라우저 Apps Script 편집기에 붙여넣고
 *         웹 앱으로 배포(실행 주체: 나 / 액세스: 모든 사용자)하세요.
 * ============================================================
 */

// ---------- 시트/행 구조 상수 (절대 바꾸지 말 것: 실제 시트와 한 글자라도 맞춰야 함) ----------
const SHEET_NAME = '강보+MGR';          // 메인 시트 이름
const SOURCE_SHEET_NAME = '강보-1';    // 강보+MGR이 수식으로 참조하는 원본 입력 시트 (층|보관렉|품번|카톤|중포|비고)
const APP_SHEET_NAME = '웹앱_작업목록'; // 수식 시트가 아닌 별도 목록을 써야 할 때 자동 생성되는 시트
const HEADER_ROW = 2;                   // 2행: 로케이션 | 품번 | 비고/수량 | 중포 | MGR | 확인 | 비고 | PLT 수거요청
const DATA_START_ROW = 3;               // 3행부터 데이터

// ---------- 선택 설정 ----------
// SHEET_ID: 바인딩된 스프레드시트가 아닌 '독립 실행' 스크립트로 쓸 때만 시트 ID를 넣으세요.
// (시트 편집기에서 [확장 프로그램 > Apps Script]로 연 경우는 비워 두면 됩니다.)
const SHEET_ID = '';

// HIGHLIGHT_SHEET_ROWS: 체크한 행 배경을 작업자 파스텔 색으로 칠할지 여부
const HIGHLIGHT_SHEET_ROWS = true;

// TARGET_MODE: 어느 시트에 체크/업로드 목록을 기록할지
//   'auto'   (권장) : 강보+MGR의 A3가 수식이면 → '강보-1' 원본에 쓰고 체크만 초기화(수식 그대로 유지)
//                     강보+MGR의 A3가 수식이 아니면(값만 있는 시트) → 강보+MGR에 직접 기록
//                     강보-1 원본 시트가 없으면 → '웹앱_작업목록' 시트를 자동 생성해 기록
//   'source' : 항상 '강보-1'에 기록(강보+MGR 수식이 자동 반영)
//   'main'   : 항상 '강보+MGR'에 값으로 직접 기록(수식이 있으면 안전 차단)
//   'app'    : 항상 '웹앱_작업목록' 시트에 기록
const TARGET_MODE = 'auto';

// SAVE_MODE_NOTE:
//   실제 '강제보충 양식1/양식2'의 강보+MGR A3:C는
//   `=IFERROR(LET(data, VSTACK(FILTER(강보!...), FILTER(MGR!...)), SORT(...)), ...)` 라는
//   배열 수식(spill)이므로 A3:D에 값을 직접 덮어쓰면 수식이 깨집니다.
//   그래서 'auto' 모드에서는 사진으로 새 목록을 올릴 때 '강보-1'(수식의 원본 입력 시트)에 쓰고,
//   강보+MGR의 확인(F)·작업자(I)·완료시각(J)·배경색·PLT(H)만 초기화합니다. (강보 → 강보+MGR 수식은 살아 있음)
const SAVE_MODE_NOTE = '강보+MGR A3:C가 수식이면 강보-1 원본에 기록하고 체크만 초기화합니다.';

// UPLOAD_PIN: 비어 있으면 누구나 업로드 가능. 숫자를 넣으면(예: '1234') 그 PIN을 입력해야
//             '시트에 등록(교체/이어붙이기)'이 실행됩니다. (현장 실수로 교체하는 것 방지)
const UPLOAD_PIN = '';

// ---------- Gemini Vision 설정 ----------
const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_API_KEY_PROP = 'GEMINI_API_KEY'; // 스크립트 속성(프로젝트 설정 > 스크립트 속성)에 저장. 코드에 키 하드코딩 금지!
const MAX_IMAGES = 10;
const MAX_BASE64_CHARS = 16 * 1024 * 1024; // 대략 12MB 원본 이미지 상한

// ---------- 확인 체크 문자 (시트 1행 수식 COUNTIF(..., "☑️")와 반드시 동일해야 함) ----------
const CHECK_DONE = '\u2611\uFE0F';    // ☑️ 완료
const CHECK_TODO = '\u2B1B\uFE0F';    // ⬛️ 미완료

// ---------- 15명 작업자 명단 & 색상 (이름을 바꾸려면 이 목록 한 곳만 고치면 웹앱에 반영됩니다) ----------
const WORKERS = [
  { name: '임병철', color: '#dc2626', bg: '#fee2e2' },
  { name: '김일진', color: '#ea580c', bg: '#ffedd5' },
  { name: '이민호', color: '#2563eb', bg: '#dbeafe' },
  { name: '박경석', color: '#16a34a', bg: '#dcfce7' },
  { name: '최솔',   color: '#9333ea', bg: '#f3e8ff' },
  { name: '김승남', color: '#db2777', bg: '#fce7f3' },
  { name: '최병록', color: '#0f766e', bg: '#ccfbf1' },
  { name: '이영일', color: '#b45309', bg: '#fef3c7' },
  { name: '오영국', color: '#0891b2', bg: '#cffafe' },
  { name: '김재현', color: '#65a30d', bg: '#ecfccb' },
  { name: '박문학', color: '#4f46e5', bg: '#e0e7ff' },
  { name: '이채환', color: '#c026d3', bg: '#fae8ff' },
  { name: '민지원', color: '#e11d48', bg: '#ffe4e6' },
  { name: '김대근', color: '#475569', bg: '#e2e8f0' },
  { name: '박우석', color: '#92400e', bg: '#f5e6da' }
];

const DEFAULT_HEADERS = ['로케이션', '품번', '비고/수량', '중포', 'MGR', '확인', '비고', 'PLT 수거요청', '작업자', '완료시각'];

// ---------- v11: 다중 워크스페이스 / MGR 탭 ----------
const WORKSPACE_GANGBO = 'gangbo';
const WORKSPACE_MGR = 'mgr';
const MGR_SHEET_NAME = 'MGR';
// A 로케이션 | B 품번 | C 구분 | D 비고(원본 비고 sourceNote) | E MGR | F 확인 | G 작업비고(note) | H 실사 | I 작업자 | J 완료시각
const MGR_HEADERS = ['로케이션', '품번', '구분', '비고', 'MGR', '확인', '작업비고', '실사', '작업자', '완료시각'];

// ---------- v11: CacheService 10초 캐시 ----------
const STATE_CACHE_PREFIX = 'state_v11_';
const STATE_CACHE_TTL_SEC = 10;        // 사용자 확정: 10초
const STATE_CACHE_MAX_BYTES = 95000;   // Apps Script 캐시 항목 100KB 한도 여유 → 초과 시 저장 생략

// ============================================================
//  웹 앱 진입점 (v9: 같은 URL에 문 두 개 — 브라우저 HTML / PWA JSON API)
// ============================================================
function doGet(e) {
  const params = (e && e.parameter) || {};
  const isApi = String(params.api == null ? '' : params.api) === '1';
  if (isApi) {
    const action = String(params.action == null ? '' : params.action).trim() || 'ping';
    // v11: GET 쿼리 파라미터를 각 action 인자 자리에 순서대로 전달 (하위 호환: 없으면 빈 문자열)
    let args = [];
    if (action === 'getState' || action === 'listItems') {
      args = [params.workspace || '', params.force || ''];
    } else if (action === 'parseSheetLink') {
      args = [params.url || params.link || '', params.workspace || ''];
    } else if (action === 'parseTsv') {
      args = [params.text || '', params.workspace || ''];
    }
    return apiJsonResponse_(function () { return apiDispatch_(action, args, true); });
  }
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('강제보충 작업구간 공유')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ============================================================
//  v9: PWA(GitHub Pages)용 JSON API
// ------------------------------------------------------------
//  · CORS: Apps Script ContentService 응답은 302 리다이렉트(script.googleusercontent.com)
//    를 거쳐 브라우저에 도착하며, 그 최종 응답에 Access-Control-Allow-Origin: * 가 붙는다.
//    (Apps Script에서는 응답 헤더를 직접 설정할 수 없으므로, preflight(OPTIONS)가 없는
//     'Simple Request' — Content-Type: text/plain;charset=utf-8 — 로만 호출한다.)
//  · 응답 형식: 성공 { ok:true, result:<원래 함수 반환값> } / 실패·예외 { ok:false, error:"메시지" }
//    기존 함수가 스스로 { ok:false, code, message }를 반환하는 경우(예: PIN 불일치, AI 키 없음)는
//    예외가 아니므로 { ok:true, result:{ ok:false, ... } } 로 감싸 내려가고, 클라이언트가 result.ok를 본다.
//  · 비밀값(GEMINI_API_KEY 등)은 스크립트 속성에만 있고 PWA 정적 파일에는 절대 넣지 않는다.
// ============================================================
const API_VERSION = 'v11_workspaces';

// 허용 action 화이트리스트만 실행한다. (임의 함수 호출 차단)
//   getState        ↔ 기존 listItems  (문서용 이름)
//   setTaskStatus   ↔ 기존 toggleCheck(문서용 이름)
//   listItems / toggleCheck 는 기존 google.script.run 이 쓰는 이름 그대로도 허용
const API_ACTIONS = {
  ping:              { fn: null,               write: false },
  getState:          { fn: 'getState',         write: false },  // v11: workspace, force 지원
  listItems:         { fn: 'getState',         write: false },  // 기존 이름 호환
  setTaskStatus:     { fn: 'toggleCheck',      write: true  },
  toggleCheck:       { fn: 'toggleCheck',      write: true  },
  togglePlt:         { fn: 'togglePlt',        write: true  },  // workspace='mgr' 이면 실사(H열) 토글
  toggleFlag:        { fn: 'togglePlt',        write: true  },
  parseOrderImages:  { fn: 'parseOrderImages', write: false },
  parsePhotos:       { fn: 'parseOrderImages', write: false },
  parseSheetLink:    { fn: 'parseSheetLink',   write: false },  // v11: 구글 시트 링크 읽기(읽기 전용)
  parseTsv:          { fn: 'parseTsv',         write: false },  // v11: TSV 텍스트 파싱(읽기 전용)
  saveUploadedItems: { fn: 'saveUploadedItems', write: true  },
  saveItems:         { fn: 'saveUploadedItems', write: true  }
};

function doPost(e) {
  return apiJsonResponse_(function () {
    const raw = (e && e.postData && e.postData.contents != null) ? String(e.postData.contents) : '';
    if (!raw.trim()) throw new Error('요청 본문이 비어 있습니다.');
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch (err) {
      throw new Error('요청 JSON을 해석하지 못했습니다.');
    }
    if (!body || typeof body !== 'object') throw new Error('요청 형식이 올바르지 않습니다.');
    const action = String(body.action == null ? '' : body.action).trim();
    let args = body.args;
    if (args == null) args = [];
    if (!Array.isArray(args)) args = [args];
    return apiDispatch_(action, args, false);
  });
}

/** 화이트리스트 action을 실제 v8 함수로 연결한다. viaGet=true면 읽기 전용 action만 허용. */
function apiDispatch_(action, args, viaGet) {
  const name = String(action == null ? '' : action).trim();
  const entry = Object.prototype.hasOwnProperty.call(API_ACTIONS, name) ? API_ACTIONS[name] : null;
  if (!entry) throw new Error('허용되지 않은 action입니다: ' + (name || '(없음)'));
  if (viaGet && entry.write) {
    throw new Error('쓰기 action은 GET으로 호출할 수 없습니다: ' + name + ' (POST text/plain 사용)');
  }
  if (name === 'ping') {
    return { pong: true, service: 'gangjebocung', apiVersion: API_VERSION, version: 11, serverTime: formatNowKst_() };
  }
  const callArgs = args || [];
  switch (entry.fn) {
    case 'getState':          return getState.apply(null, callArgs);
    case 'listItems':         return getState.apply(null, callArgs);
    case 'toggleCheck':       return toggleCheck.apply(null, callArgs);
    case 'togglePlt':         return togglePlt.apply(null, callArgs);
    case 'parseOrderImages':  return parseOrderImages.apply(null, callArgs);
    case 'parseSheetLink':    return parseSheetLink.apply(null, callArgs);
    case 'parseTsv':          return parseTsv.apply(null, callArgs);
    case 'saveUploadedItems': return saveUploadedItems.apply(null, callArgs);
    default: throw new Error('실행할 수 없는 action입니다: ' + name);
  }
}

/** fn 실행 결과를 JSON 응답으로 감싼다. 예외는 { ok:false, error } 로 변환. */
function apiJsonResponse_(fn) {
  let payload = null;
  try {
    const result = fn();
    payload = { ok: true, result: (result === undefined ? null : result) };
  } catch (err) {
    payload = { ok: false, error: String((err && err.message) ? err.message : err) };
  }
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

// ============================================================
//  Google Sheets 커스텀 메뉴
// ============================================================
function onOpen() {
  try {
    const ui = SpreadsheetApp.getUi();
    ui.createMenu('강제보충 웹앱')
      .addItem('작업자/완료시각 열 준비', 'menuPrepareColumns')
      .addItem('전체 체크 초기화(⬛️)', 'menuResetChecks')
      .addSeparator()
      .addItem('Gemini API 키 등록/변경', 'menuSetGeminiKey')
      .addItem('웹앱 URL 확인', 'menuShowWebAppUrl')
      .addToUi();
  } catch (err) {
    // getUi()가 없는 환경(독립 실행 등)에서는 조용히 넘어감
  }
}

function menuPrepareColumns() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = getSpreadsheet_();
    const target = resolveTarget_(ss);
    ensureColumnsHeader_(target.sheet);
    const ui = SpreadsheetApp.getUi();
    ui.alert('완료',
      "'" + target.sheet.getName() + "' 시트의 I2·J2에 '작업자', '완료시각' 머리글을 준비했습니다.\n(이미 값이 있는 칸은 건드리지 않았습니다.)",
      ui.ButtonSet.OK);
  } finally {
    lock.releaseLock();
  }
}

function menuResetChecks() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.alert('전체 체크 초기화',
    '모든 행의 확인(⬛️)·작업자·완료시각·PLT 체크·배경색을 지금 초기화할까요?\n되돌릴 수 없습니다.',
    ui.ButtonSet.YES_NO);
  if (res !== ui.Button.YES) return;

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = getSpreadsheet_();
    const target = resolveTarget_(ss);
    const sheet = target.sheet;
    const lastRow = Math.max(sheet.getLastRow(), DATA_START_ROW);
    const count = lastRow - DATA_START_ROW + 1;
    sheet.getRange(DATA_START_ROW, 6, count, 1).setValue(CHECK_TODO); // F
    sheet.getRange(DATA_START_ROW, 9, count, 2).clearContent();     // I:J
    sheet.getRange(DATA_START_ROW, 8, count, 1).setValue(false);    // H (체크박스 해제)
    if (HIGHLIGHT_SHEET_ROWS) sheet.getRange(DATA_START_ROW, 1, count, 10).setBackground(null);
    SpreadsheetApp.flush();
    stateCacheRemove_(WORKSPACE_GANGBO);
    ui.alert('완료', '전체 체크를 초기화했습니다.', ui.ButtonSet.OK);
  } finally {
    lock.releaseLock();
  }
}

function menuSetGeminiKey() {
  const ui = SpreadsheetApp.getUi();
  const cur = getGeminiKey_();
  const res = ui.prompt('Gemini API 키 등록',
    (cur ? '현재 키가 등록되어 있습니다. 새 키로 바꾸려면 붙여넣으세요.' : 'Google AI Studio에서 발급한 Gemini API 키를 붙여넣으세요.') +
    '\n(스크립트 속성 GEMINI_API_KEY에 저장됩니다. 빈칸으로 두고 확인을 누르면 삭제됩니다.)',
    ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const key = String(res.getResponseText() || '').trim();
  const props = PropertiesService.getScriptProperties();
  if (key) {
    props.setProperty(GEMINI_API_KEY_PROP, key);
    ui.alert('등록 완료', 'Gemini API 키를 저장했습니다. 이제 웹앱에서 사진으로 표를 읽을 수 있어요.', ui.ButtonSet.OK);
  } else {
    props.deleteProperty(GEMINI_API_KEY_PROP);
    ui.alert('삭제 완료', 'Gemini API 키를 삭제했습니다.', ui.ButtonSet.OK);
  }
}

function menuShowWebAppUrl() {
  const ui = SpreadsheetApp.getUi();
  let url = '';
  try { url = ScriptApp.getService().getUrl() || ''; } catch (err) { url = ''; }
  let msg = '웹앱 주소를 확인하려면:\n\n' +
    '1) Apps Script 편집기 오른쪽 위 [배포] > [배포 관리]\n' +
    "2) 활성 배포의 '웹 앱' 주소(…/exec)를 복사\n" +
    '3) 현장 15명에게 그 링크를 공유(카카오톡/문자)\n\n' +
    '배포가 아직 없다면 [배포] > [새 배포] > 유형 선택: 웹 앱,\n' +
    "실행 주체: 나, 액세스 권한: 모든 사용자 로 배포하세요.";
  if (url) msg = '현재 웹앱 주소:\n' + url + '\n\n' + msg;
  ui.alert('웹앱 URL 확인', msg, ui.ButtonSet.OK);
}

// ============================================================
//  스프레드시트/대상 시트 해석
// ============================================================
function getSpreadsheet_() {
  if (SHEET_ID && String(SHEET_ID).trim() !== '') {
    return SpreadsheetApp.openById(String(SHEET_ID).trim());
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('스프레드시트를 찾을 수 없습니다. 시트에 바인딩된 스크립트로 붙여넣거나 SHEET_ID를 설정해 주세요.');
  return ss;
}

function hasArrayFormula_(sheet) {
  if (!sheet) return false;
  const formulas = sheet.getRange('A3:D3').getFormulas()[0];
  for (let i = 0; i < formulas.length; i++) {
    if (formulas[i] && String(formulas[i]).charAt(0) === '=') return true;
  }
  return false;
}

function isSourceSheetUsable_(sheet) {
  if (!sheet) return false;
  const head = sheet.getRange(1, 1, 1, 6).getValues()[0].map(function (v) { return String(v || '').trim(); });
  const joined = head.join('|');
  return joined.indexOf('품번') !== -1 && joined.indexOf('카톤') !== -1 && (joined.indexOf('층') !== -1 || joined.indexOf('보관렉') !== -1);
}

/**
 * 지금 웹앱이 읽고/체크를 기록할 시트를 정한다.
 * 반환: { type:'main'|'source'|'app', sheet: 읽기·체크 시트, sourceSheet?: 원본 입력 시트, sheetName }
 */
function resolveTarget_(ss) {
  const main = ss.getSheetByName(SHEET_NAME);
  const source = ss.getSheetByName(SOURCE_SHEET_NAME);
  const mode = String(TARGET_MODE || 'auto').toLowerCase();

  if (mode === 'app') {
    const app = ensureAppSheet_(ss, main);
    return { type: 'app', sheet: app, sheetName: APP_SHEET_NAME };
  }
  if (mode === 'main') {
    if (!main) throw new Error("'" + SHEET_NAME + "' 시트를 찾을 수 없습니다.");
    if (hasArrayFormula_(main)) throw new Error("'" + SHEET_NAME + "' A3가 수식이라 직접 덮어쓸 수 없습니다. TARGET_MODE를 'auto' 또는 'source'로 두세요.");
    return { type: 'main', sheet: main, sheetName: SHEET_NAME };
  }
  if (mode === 'source') {
    if (!main) throw new Error("'" + SHEET_NAME + "' 시트를 찾을 수 없습니다.");
    if (!isSourceSheetUsable_(source)) throw new Error("'" + SOURCE_SHEET_NAME + "' 원본 시트를 찾을 수 없습니다.");
    return { type: 'source', sheet: main, sourceSheet: source, sheetName: SHEET_NAME };
  }

  // ---- auto ----
  if (main) {
    if (hasArrayFormula_(main)) {
      if (isSourceSheetUsable_(source)) {
        return { type: 'source', sheet: main, sourceSheet: source, sheetName: SHEET_NAME };
      }
      const app = ensureAppSheet_(ss, main);
      return { type: 'app', sheet: app, sheetName: APP_SHEET_NAME };
    }
    return { type: 'main', sheet: main, sheetName: SHEET_NAME };
  }
  const app = ensureAppSheet_(ss, null);
  return { type: 'app', sheet: app, sheetName: APP_SHEET_NAME };
}

/** 웹앱 전용 목록 시트가 없으면 만들고, 있으면 그대로 돌려준다. (필요 시 기존 강보+MGR 값 복사) */
function ensureAppSheet_(ss, mainSheet) {
  let sh = ss.getSheetByName(APP_SHEET_NAME);
  if (sh) return sh;

  sh = ss.insertSheet(APP_SHEET_NAME);

  // 2행 머리글
  let headers = DEFAULT_HEADERS.slice();
  if (mainSheet) {
    try {
      const h = mainSheet.getRange(HEADER_ROW, 1, 1, 10).getDisplayValues()[0];
      for (let i = 0; i < 10; i++) if (String(h[i] || '').trim()) headers[i] = h[i];
    } catch (err) { /* 기본 머리글 사용 */ }
  }
  sh.getRange(HEADER_ROW, 1, 1, 10).setValues([headers]);
  try { sh.setFrozenRows(HEADER_ROW); } catch (err) {}

  // 1행 요약 수식 (강보+MGR과 동일한 수식 복사, 없으면 기본 수식)
  try {
    let formulas = null;
    if (mainSheet) {
      try {
        const f = mainSheet.getRange(1, 1, 1, 3).getFormulas()[0];
        if (f[0]) formulas = f;
      } catch (err2) {}
    }
    if (!formulas) formulas = defaultSummaryFormulas_();
    sh.getRange(1, 1, 1, 3).setFormulas([formulas]);
  } catch (err3) {}

  // 형식: A:B 텍스트, H 체크박스, F 미완료 ⬛️
  try { sh.getRange(DATA_START_ROW, 1, 998, 2).setNumberFormat('@'); } catch (err4) {}
  try { sh.getRange(DATA_START_ROW, 8, 998, 1).insertCheckboxes(); } catch (err5) {}
  try { sh.getRange(DATA_START_ROW, 6, 998, 1).setValue(CHECK_TODO); } catch (err6) {}

  // 기존 강보+MGR에 값이 있으면 복사(체크 상태까지 그대로)
  if (mainSheet) {
    try {
      const lastRow = mainSheet.getLastRow();
      if (lastRow >= DATA_START_ROW) {
        const vals = mainSheet.getRange(DATA_START_ROW, 1, lastRow - DATA_START_ROW + 1, 10).getValues();
        const out = [];
        for (let i = 0; i < vals.length; i++) {
          const r = vals[i];
          const loc = String(r[0] || '').trim();
          if (!loc) continue;
          out.push([
            loc,
            String(r[1] == null ? '' : r[1]).trim(),
            r[2] == null ? '' : String(r[2]).trim(),
            String(r[3] || '').trim(),
            String(r[4] || '').trim(),
            isDoneValue_(r[5]) ? CHECK_DONE : CHECK_TODO,
            String(r[6] || '').trim(),
            isTrue_(r[7]),
            String(r[8] || '').trim(),
            formatCellDate_(r[9])
          ]);
        }
        if (out.length) sh.getRange(DATA_START_ROW, 1, out.length, 10).setValues(out);
      }
    } catch (err7) {}
  }
  return sh;
}

function defaultSummaryFormulas_() {
  return [
    '="[강제보충] 총 " & TEXT(COUNTA($A$3:$A$1000), "00") & "건" & CHAR(10) & "완료 " & TEXT(COUNTIF($F$3:$F$1000, "' + CHECK_DONE + '"), "00") & "건"',
    '="[하이] 총 " & TEXT(SUMPRODUCT((RIGHT($A$3:$A$1000, 2)="05") * (MID($A$3:$A$1000, 3, 1)<>"N") * IFERROR((VALUE(MID($A$3:$A$1000, 5, 3))<49), 0)), "00") & "건" & CHAR(10) & "완료 " & TEXT(SUMPRODUCT((RIGHT($A$3:$A$1000, 2)="05") * (MID($A$3:$A$1000, 3, 1)<>"N") * IFERROR((VALUE(MID($A$3:$A$1000, 5, 3))<49), 0) * ($F$3:$F$1000="' + CHECK_DONE + '")), "00") & "건"',
    '="[오더] 총 " & TEXT(COUNTA($A$3:$A$1000) - SUMPRODUCT((RIGHT($A$3:$A$1000, 2)="05") * (MID($A$3:$A$1000, 3, 1)<>"N") * IFERROR((VALUE(MID($A$3:$A$1000, 5, 3))<49), 0)), "00") & "건" & CHAR(10) & "완료 " & TEXT(COUNTIF($F$3:$F$1000, "' + CHECK_DONE + '") - SUMPRODUCT((RIGHT($A$3:$A$1000, 2)="05") * (MID($A$3:$A$1000, 3, 1)<>"N") * IFERROR((VALUE(MID($A$3:$A$1000, 5, 3))<49), 0) * ($F$3:$F$1000="' + CHECK_DONE + '")), "00") & "건"'
  ];
}

// ============================================================
//  판별/정규화 도우미
// ============================================================
/** 시트 B1 수식과 100% 동일한 하이 판별식 */
function isHighLocation_(locRaw) {
  const loc = String(locRaw == null ? '' : locRaw).trim();
  if (loc.length < 7) return false;
  if (loc.slice(-2) !== '05') return false;
  if (loc.charAt(2) === 'N') return false;
  const mid = loc.slice(4, 7);
  for (let i = 0; i < mid.length; i++) {
    if (mid.charAt(i) < '0' || mid.charAt(i) > '9') return false;
  }
  return Number(mid) < 49;
}

function kindOf_(loc) {
  return isHighLocation_(loc) ? '하이' : '오더';
}

function zoneOf_(loc) {
  const s = String(loc || '');
  const p = s.split('-')[0];
  return p ? p.toUpperCase() : '기타';
}

function isDoneValue_(v) {
  if (v === true) return true;
  const s = String(v == null ? '' : v).trim();
  if (!s) return false;
  if (s.indexOf('\u2611') !== -1) return true; // ☑
  if (s.indexOf('\u2714') !== -1) return true; // ✔
  if (s.indexOf('\u2705') !== -1) return true; // ✅
  const low = s.toLowerCase();
  if (low === 'true' || low === 'done' || low === 'yes' || low === 'o') return true;
  if (s.indexOf('완료') !== -1) return true;
  return false;
}

function isTrue_(v) {
  if (v === true) return true;
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function formatNowKst_() {
  return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
}

function formatCellDate_(v) {
  if (v == null || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime())) {
    return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  }
  return String(v).trim();
}

function findWorker_(name) {
  const want = String(name == null ? '' : name).trim();
  if (!want) return null;
  for (let i = 0; i < WORKERS.length; i++) {
    if (WORKERS[i].name === want) return WORKERS[i];
  }
  return null;
}

function workerStyle_(name) {
  const w = findWorker_(name);
  if (w) return { name: w.name, color: w.color, bg: w.bg, known: true };
  const n = String(name || '').trim();
  if (!n) return { name: '', color: '', bg: '', known: false };
  return { name: n, color: '#475569', bg: '#e2e8f0', known: false };
}

function normalizeLocation_(locRaw) {
  let s = String(locRaw == null ? '' : locRaw);
  s = s.replace(/[\u2010-\u2015\u2212\uFF0D]/g, '-'); // 각종 대시 → -
  s = s.replace(/\s+/g, '').toUpperCase();
  s = s.replace(/-+/g, '-');
  return s;
}

function isValidLocation_(loc) {
  return /^[A-Z][A-Z0-9]{1,5}-\d{2,4}-\d{2,4}-\d{2,4}$/.test(String(loc || ''));
}

/** v8: 행 비교 — 로케이션(A) 오름차순 → 동률이면 품번(B) 오름차순 (숫자 구간은 자리수와 무관하게 자연수 비교: 5 < 10) */
function compareByLocationAsc_(a, b) {
  const byLoc = normalizeLocation_(a[0]).localeCompare(normalizeLocation_(b[0]), 'en', { numeric: true });
  if (byLoc !== 0) return byLoc;
  const codeA = String(a[1] == null ? '' : a[1]).trim();
  const codeB = String(b[1] == null ? '' : b[1]).trim();
  return codeA.localeCompare(codeB, 'en', { numeric: true });
}

/** v8: 행 배열을 (로케이션 ASC, 품번 ASC)로 정렬. 둘 다 같은 중복 행은 원래 순서(_idx)를 그대로 보존한다. */
function sortRowsByLocationAsc_(rows) {
  const wrapped = rows.map(function (row, i) { return { row: row, _idx: i }; });
  wrapped.sort(function (a, b) {
    return compareByLocationAsc_(a.row, b.row) || (a._idx - b._idx);
  });
  return wrapped.map(function (w) { return w.row; });
}

function splitLocation_(loc) {
  const s = normalizeLocation_(loc);
  const idx = s.indexOf('-');
  if (idx === -1) return [s, ''];
  return [s.slice(0, idx), s.slice(idx + 1)];
}

function normKey_(loc, code) {
  return String(loc || '').trim().toUpperCase() + '|' + String(code || '').trim();
}

function cleanCode_(codeRaw) {
  return String(codeRaw == null ? '' : codeRaw).replace(/[\s,]/g, '').trim();
}

function cleanCarton_(cartonRaw, qtyRaw) {
  let s = String(cartonRaw == null ? '' : cartonRaw).trim();
  s = s.replace(/[^\d.\-]/g, '');
  if (!s) return '1';
  return s;
}

// ============================================================
//  v11: 상태 조회 — 워크스페이스별 빌드 + 10초 캐시 + force=1 강제 조회
// ============================================================
function listItems(workspace, force) { return getState(workspace, force); }

/** 공개 API(getState/listItems): workspace 생략 시 'gangbo'(기존과 100% 동일). */
function getState(workspace, force) {
  const ws = normalizeWorkspace_(workspace);
  const key = stateCacheKey_(ws);
  const forceFlag = isForceFlag_(force);
  const cache = getScriptCacheSafe_();

  if (!forceFlag && cache) {
    try {
      const hit = cache.get(key);
      if (hit) {
        const parsed = JSON.parse(hit);
        parsed.cached = true;
        parsed.workspace = ws;
        return parsed;
      }
    } catch (errHit) { /* 캐시 손상 시 아래에서 새로 읽음 */ }
  }

  const state = buildState_(ws);
  state.workspace = ws;
  state.cached = false;
  if (cache) {
    try {
      const json = JSON.stringify(state);
      // 안전장치: 95KB 초과 시 캐시 저장 건너뜀 (Apps Script 캐시 항목 100KB 한도)
      if (utf8ByteLength_(json) <= STATE_CACHE_MAX_BYTES) {
        cache.put(key, json, STATE_CACHE_TTL_SEC);
      }
    } catch (errPut) { /* 캐시 실패는 응답에 영향 없음 */ }
  }
  return state;
}

function buildState_(ws) {
  const ss = getSpreadsheet_();
  if (ws === WORKSPACE_MGR) {
    return buildMgrState_(ss);
  }
  const state = buildGangboState_(ss);
  state.workspace = WORKSPACE_GANGBO;
  state.flagLabel = 'PLT';
  state.counts = computeCounts_(state.items, WORKSPACE_GANGBO);
  state.mgrCounts = { gangboOnly: 0, replenishOnly: 0, both: 0 };
  return state;
}

function computeCounts_(items, ws) {
  let done = 0, highTotal = 0, highDone = 0, orderTotal = 0, orderDone = 0, flagCount = 0;
  let gangboOnly = 0, replenishOnly = 0, both = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.done) done++;
    const isHigh = isHighLocation_(it.location);
    if (isHigh) { highTotal++; if (it.done) highDone++; }
    else { orderTotal++; if (it.done) orderDone++; }
    if (ws === WORKSPACE_MGR) {
      if (it.flag) flagCount++;
      if (it.group === 'force') gangboOnly++;
      else if (it.group === 'supply') replenishOnly++;
      else if (it.group === 'both') both++;
    } else {
      if (it.plt) flagCount++;
    }
  }
  return {
    total: items.length, done: done, remain: items.length - done,
    highTotal: highTotal, highDone: highDone, orderTotal: orderTotal, orderDone: orderDone,
    flagCount: flagCount,
    mgrCounts: { gangboOnly: gangboOnly, replenishOnly: replenishOnly, both: both }
  };
}

function buildGangboState_(ss) {
  const target = resolveTarget_(ss);
  const sheet = target.sheet;
  ensureColumnsHeader_(sheet);

  const lastRow = sheet.getLastRow();
  let values = [];
  if (lastRow >= DATA_START_ROW) {
    const n = lastRow - DATA_START_ROW + 1;
    values = sheet.getRange(DATA_START_ROW, 1, n, 10).getValues();
  }

  const items = [];
  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    const loc = String(r[0] == null ? '' : r[0]).trim();
    if (!loc) continue;
    const productCode = String(r[1] == null ? '' : r[1]).trim();
    const done = isDoneValue_(r[5]);
    const worker = String(r[8] == null ? '' : r[8]).trim();
    const style = workerStyle_(worker);
    // C열(비고/수량)은 강보 수식이 '비고 + 줄바꿈 + 카톤'으로 합쳐 놓을 수 있음 → 마지막 줄이 카톤
    const rawC = String(r[2] == null ? '' : r[2]).trim();
    let cartonVal = rawC;
    let mergedNote = '';
    const nl = rawC.indexOf('\n');
    if (nl !== -1) {
      mergedNote = rawC.slice(0, nl).replace(/\n/g, ' ').trim();
      cartonVal = rawC.slice(nl + 1).trim();
    }
    const gNote = String(r[6] == null ? '' : r[6]).trim();
    const noteVal = [gNote, mergedNote].filter(function (x) { return !!x; }).join(' · ');
    const item = {
      row: DATA_START_ROW + i,
      location: loc,
      productCode: productCode,
      carton: cartonVal,
      heavy: String(r[3] == null ? '' : r[3]).trim(),
      mgr: String(r[4] == null ? '' : r[4]).trim(),
      note: noteVal,
      plt: isTrue_(r[7]),
      done: done,
      worker: done ? worker : '',
      workerColor: done && worker ? style.color : '',
      workerBg: done && worker ? style.bg : '',
      completedAt: done ? formatCellDate_(r[9]) : '',
      kind: kindOf_(loc),
      zone: zoneOf_(loc)
    };
    items.push(item);
  }

  let doneCount = 0;
  for (let j = 0; j < items.length; j++) if (items[j].done) doneCount++;

  return {
    ok: true,
    sheetName: sheet.getName(),
    targetMode: target.type,
    targetSheet: sheet.getName(),
    workers: WORKERS.map(function (w) { return { name: w.name, color: w.color, bg: w.bg }; }),
    items: items,
    total: items.length,
    doneCount: doneCount,
    serverTime: formatNowKst_(),
    uploadPinRequired: String(UPLOAD_PIN || '').trim() !== '',
    hasGeminiKey: !!getGeminiKey_(),
    highlightRows: !!HIGHLIGHT_SHEET_ROWS
  };
}


/** I2·J2 머리글은 비어 있을 때만 '작업자'/'완료시각'으로 채운다(기존 값은 절대 안 덮음) */
function ensureColumnsHeader_(sheet) {
  const rng = sheet.getRange(HEADER_ROW, 9, 1, 2);
  const cur = rng.getValues()[0];
  let changed = false;
  if (!String(cur[0] == null ? '' : cur[0]).trim()) { cur[0] = '작업자'; changed = true; }
  if (!String(cur[1] == null ? '' : cur[1]).trim()) { cur[1] = '완료시각'; changed = true; }
  if (changed) rng.setValues([cur]);
  return changed;
}

// ============================================================
//  웹앱 API : 체크/해제 (행 번호 + 로케이션·품번 검증, LockService로 동시 쓰기 보호)
// ============================================================
function toggleCheck(rowNumber, worker, done, expectedLocation, expectedProductCode, workspace) {
  const ws = normalizeWorkspace_(workspace);
  const w = findWorker_(worker);
  if (!w) throw new Error('등록되지 않은 작업자입니다: ' + worker);
  const wantDone = (done === true || String(done).toLowerCase() === 'true');

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000); // 15명이 동시에 눌러도 차례대로 처리 (최대 10초 대기)
  } catch (lockErr) {
    throw new Error('다른 사람이 저장 중이에요. 잠시 후 다시 눌러 주세요.');
  }
  try {
    const ss = getSpreadsheet_();
    const target = ws === WORKSPACE_MGR ? resolveMgrTarget_(ss) : resolveTarget_(ss);
    const sheet = target.sheet;
    const row = findRowForItem_(sheet, Number(rowNumber), String(expectedLocation || ''), String(expectedProductCode || ''), wantDone);
    if (!row) throw new Error('목록이 바뀌었어요. 새로고침 후 다시 눌러 주세요.');

    const now = wantDone ? formatNowKst_() : '';
    sheet.getRange(row, 6).setValue(wantDone ? CHECK_DONE : CHECK_TODO);
    sheet.getRange(row, 9, 1, 2).setValues([[wantDone ? w.name : '', now]]);
    if (HIGHLIGHT_SHEET_ROWS) {
      sheet.getRange(row, 1, 1, 10).setBackground(wantDone ? w.bg : null);
    }
    SpreadsheetApp.flush();
    stateCacheRemove_(ws); // v11: 쓰기 직후(Lock 해제 전) 캐시 즉시 무효화

    return {
      ok: true,
      workspace: ws,
      row: row,
      done: wantDone,
      worker: wantDone ? w.name : '',
      workerColor: wantDone ? w.color : '',
      workerBg: wantDone ? w.bg : '',
      completedAt: now
    };
  } finally {
    lock.releaseLock();
  }
}

/** 행 번호가 가리키는 행이 기대한 로케이션·품번인지 확인하고, 바뀌었으면 같은 항목을 다시 찾는다 */
function findRowForItem_(sheet, rowNumber, expectedLocation, expectedProductCode, wantDone) {
  const lastRow = sheet.getLastRow();
  if (lastRow < DATA_START_ROW) return null;
  const count = lastRow - DATA_START_ROW + 1;
  const values = sheet.getRange(DATA_START_ROW, 1, count, 10).getValues();

  const expLoc = normalizeLocation_(expectedLocation);
  const expCode = cleanCode_(expectedProductCode);

  function matches(i) {
    const loc = normalizeLocation_(values[i][0]);
    const code = cleanCode_(values[i][1]);
    if (expLoc && expCode) return loc === expLoc && code === expCode;
    if (expLoc) return loc === expLoc;
    return true;
  }

  // 1) 행 번호가 그대로 맞으면 그 행 사용
  const idx = rowNumber - DATA_START_ROW;
  if (idx >= 0 && idx < values.length) {
    if (!expLoc && !expCode) return rowNumber;
    if (matches(idx)) return rowNumber;
  }

  // 2) 행 번호가 바뀌었으면 로케이션+품번으로 재탐색 (지금 상태가 요청한 상태와 다른 행 우선)
  let fallback = -1;
  for (let i = 0; i < values.length; i++) {
    if (!matches(i)) continue;
    const curDone = isDoneValue_(values[i][5]);
    if (curDone !== wantDone) return DATA_START_ROW + i;
    if (fallback === -1) fallback = DATA_START_ROW + i;
  }
  return fallback === -1 ? null : fallback;
}

// ============================================================
//  웹앱 API : PLT 수거요청 토글 (H열만 수정 — F 확인·I 작업자·J 완료시각·배경색은 보존)
//   rowHint     : 목록의 행 번호
//   expectedKey : '로케이션|품번' (또는 로케이션만)
//   wantPlt     : true = 수거요청 표시, false = 해제
//   workerName  : 누른 작업자 이름 (기록용)
// ============================================================
function togglePlt(rowHint, expectedKey, wantPlt, workerName, workspace) {
  const ws = normalizeWorkspace_(workspace);
  const want = (wantPlt === true || String(wantPlt).toLowerCase() === 'true');
  const rawKey = String(expectedKey == null ? '' : expectedKey);
  let expLoc = '', expCode = '';
  const bar = rawKey.indexOf('|');
  if (bar !== -1) { expLoc = rawKey.slice(0, bar); expCode = rawKey.slice(bar + 1); }
  else { expLoc = rawKey; }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (lockErr) {
    throw new Error('다른 사람이 저장 중이에요. 잠시 후 다시 눌러 주세요.');
  }
  try {
    const ss = getSpreadsheet_();
    const target = ws === WORKSPACE_MGR ? resolveMgrTarget_(ss) : resolveTarget_(ss);
    const sheet = target.sheet;
    const row = findRowForPlt_(sheet, Number(rowHint), expLoc, expCode, want);
    if (!row) throw new Error('목록이 바뀌었어요. 새로고침 후 다시 눌러 주세요.');

    sheet.getRange(row, 8).setValue(want ? true : false); // H열: PLT 수거요청(gangbo) / 실사(mgr) 체크박스
    SpreadsheetApp.flush();
    stateCacheRemove_(ws); // v11: 쓰기 직후 캐시 즉시 무효화

    return {
      ok: true, workspace: ws, row: row,
      plt: want, flag: want,
      label: ws === WORKSPACE_MGR ? '실사' : 'PLT',
      by: String(workerName == null ? '' : workerName).trim()
    };
  } finally {
    lock.releaseLock();
  }
}

/** togglePlt용 행 재탐색: 행 번호가 기대한 로케이션·품번인지 확인하고, 바뀌었으면 같은 항목을 다시 찾는다 (현재 PLT 값이 요청과 다른 행 우선) */
function findRowForPlt_(sheet, rowNumber, expectedLocation, expectedProductCode, wantPlt) {
  const lastRow = sheet.getLastRow();
  if (lastRow < DATA_START_ROW) return null;
  const count = lastRow - DATA_START_ROW + 1;
  const values = sheet.getRange(DATA_START_ROW, 1, count, 10).getValues();
  const expLoc = normalizeLocation_(expectedLocation);
  const expCode = cleanCode_(expectedProductCode);

  function matches(i) {
    const loc = normalizeLocation_(values[i][0]);
    const code = cleanCode_(values[i][1]);
    if (expLoc && expCode) return loc === expLoc && code === expCode;
    if (expLoc) return loc === expLoc;
    if (expCode) return code === expCode;
    return true;
  }

  // 1) 행 번호가 그대로 맞으면 그 행 사용
  const idx = rowNumber - DATA_START_ROW;
  if (idx >= 0 && idx < values.length) {
    if (!expLoc && !expCode) return rowNumber;
    if (matches(idx)) return rowNumber;
  }

  // 2) 행 번호가 바뀌었으면 로케이션+품번으로 재탐색 (지금 PLT 값이 요청한 상태와 다른 행 우선)
  let fallback = -1;
  for (let i = 0; i < values.length; i++) {
    if (!matches(i)) continue;
    const curPlt = isTrue_(values[i][7]);
    if (curPlt !== wantPlt) return DATA_START_ROW + i;
    if (fallback === -1) fallback = DATA_START_ROW + i;
  }
  return fallback === -1 ? null : fallback;
}

// ============================================================
//  웹앱 API : 업무지시 사진 → Gemini Vision 표 추출
// ============================================================
const GEMINI_PROMPT =
  '너는 물류 창고의 "강제보충 업무지시" 표 사진(여러 장)을 정확히 전사하는 데이터 입력 담당자다.\n' +
  '첨부된 모든 사진에서 표의 모든 데이터 행을 하나도 빠뜨리지 말고, 사진 순서대로 위에서 아래로 추출해 JSON으로만 답하라.\n\n' +
  '[규칙]\n' +
  '1. 사진에는 머리글이 있는 표가 있다. 머리글 행·제목·합계 행은 rows에 넣지 말고 데이터 행만 넣는다.\n' +
  '2. 표의 열 구성은 사진마다 다를 수 있다.\n' +
  '   - 9열: No | 품번 | 품명 | 출고창고 | 보관위치 | 도착창고 | 도착위치 | CTN | 수량\n' +
  '   - 7열: No | 품번 | 품명 | 출고창고 | 보관위치 | 도착창고 | CTN\n' +
  '   - 강보-1 형식 6열: 층 | 보관렉 | 품번 | 카톤 | 중포 | 비고\n' +
  '   - 로케이션 형식: 로케이션 | 품번 | 카톤 | 중포 | 비고 등\n' +
  '   사진에 열 이름이 보이면 이름을 우선 기준으로 삼고, 없으면 위 순서와 값의 모양으로 판단한다.\n' +
  '3. location(로케이션) = 출고창고 + "-" + 보관위치. 예: 출고창고 "P7R", 보관위치 "003-11-03" → "P7R-003-11-03".\n' +
  '   강보-1 형식이면 층 + "-" + 보관렉. 이미 "P7R-003-11-03" 같은 완성형 로케이션 열이 있으면 그대로 쓴다.\n' +
  '   보관위치의 하이픈(-)과 앞자리 0을 절대 잃지 마라. 날짜(예: 2003-11-03, 3월 11일)로 바꾸지 마라. "003-11-03" 그대로.\n' +
  '4. productCode(품번) = 품번 열의 숫자를 그대로. 쉼표·공백 없이. 앞자리 0이 있으면 유지.\n' +
  '5. carton(CTN) = CTN 열의 값(보통 1).\n' +
  '   ★ 9열 표에서 맨 오른쪽 "수량" 열(예: 160, 48, 192, 480 같은 낱개 총수량)은 절대 carton에 넣지 마라.\n' +
  '     carton은 그 바로 왼쪽의 "CTN" 열(예: 1)이다. 7열 표에서는 맨 오른쪽 CTN 열이 carton이다.\n' +
  '     강보-1 형식에서는 "카톤" 열이 carton이다. CTN이 비어 있으면 "1"로 둔다.\n' +
  '6. quantity(수량) = 9열 표 맨 오른쪽 총수량 값(문자열). 없으면 "".\n' +
  '7. productName(품명) = 품명 열을 사진에 보이는 그대로(임의 수정·생략 금지).\n' +
  '8. sourceWarehouse(출고창고 또는 층), sourcePosition(보관위치 또는 보관렉), destWarehouse(도착창고), destPosition(도착위치)도 있으면 그대로 적는다.\n' +
  '9. note(비고) = 표에 "비고" 열이 있으면 그 열의 값을 빠짐없이 그대로 note에 적는다(요약·생략·변형 금지). 비고 열이 없거나 그 칸이 비어 있으면 "".\n' +
  '10. 모든 값은 문자열. 행을 합치거나 생략하지 말 것. 사진 1장에 20행이면 20행 모두 넣는다.\n' +
  '11. 같은 로케이션·품번이 여러 행 나와도 그대로 모두 넣는다(중복 제거 금지).';

const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    rows: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          location: { type: 'STRING' },
          productCode: { type: 'STRING' },
          carton: { type: 'STRING' },
          productName: { type: 'STRING' },
          note: { type: 'STRING' },
          sourceWarehouse: { type: 'STRING' },
          sourcePosition: { type: 'STRING' },
          destWarehouse: { type: 'STRING' },
          destPosition: { type: 'STRING' },
          quantity: { type: 'STRING' }
        },
        required: ['location', 'productCode', 'carton']
      }
    }
  },
  required: ['rows']
};

function getGeminiKey_() {
  try {
    const v = PropertiesService.getScriptProperties().getProperty(GEMINI_API_KEY_PROP);
    return v ? String(v).trim() : '';
  } catch (err) {
    return '';
  }
}

function parseOrderImages(images, workspace) {
  const ws = normalizeWorkspace_(workspace);
  const key = getGeminiKey_();
  if (!key) {
    return {
      ok: false,
      code: 'NO_API_KEY',
      message: 'Gemini API 키가 아직 설정되지 않았어요. 스크립트 속성에 GEMINI_API_KEY를 등록하거나, "표 텍스트 붙여넣기"로 표를 붙여넣어 주세요.'
    };
  }
  if (!images || !images.length) throw new Error('사진이 없습니다. 사진을 먼저 선택해 주세요.');
  if (images.length > MAX_IMAGES) throw new Error('한 번에 최대 ' + MAX_IMAGES + '장까지만 읽을 수 있어요.');

  const parts = [{ text: ws === WORKSPACE_MGR ? GEMINI_PROMPT_MGR : GEMINI_PROMPT }];
  let totalChars = 0;
  for (let i = 0; i < images.length; i++) {
    const img = images[i] || {};
    let mime = String(img.mimeType || 'image/jpeg').toLowerCase();
    if (mime === 'image/jpg') mime = 'image/jpeg';
    if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(mime)) {
      throw new Error((i + 1) + '번째 파일은 지원하지 않는 이미지 형식입니다: ' + mime);
    }
    let data = String(img.data || '');
    data = data.replace(/^data:[^,]*,/, '');
    data = data.replace(/\s+/g, '');
    if (!data) throw new Error((i + 1) + '번째 사진 데이터가 비어 있습니다.');
    totalChars += data.length;
    parts.push({ inline_data: { mime_type: mime, data: data } });
  }
  if (totalChars > MAX_BASE64_CHARS) {
    throw new Error('사진 용량이 너무 커요. 사진 수를 줄이거나 한 번에 다시 시도해 주세요.');
  }

  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(GEMINI_MODEL) + ':generateContent?key=' + encodeURIComponent(key);
  const payload = {
    contents: [{ role: 'user', parts: parts }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: ws === WORKSPACE_MGR ? GEMINI_RESPONSE_SCHEMA_MGR : GEMINI_RESPONSE_SCHEMA,
      maxOutputTokens: 32768
      // gemini-3.5-flash-lite는 thinkingConfig.thinkingBudget=0을 거부(HTTP 400)하므로
      // thinkingConfig는 보내지 않는다(기본 동적 thinking).
    }
  };

  let res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  let status = res.getResponseCode();
  let body = res.getContentText();
  if (status !== 200) {
    let detail = '';
    try {
      const ej = JSON.parse(body);
      if (ej && ej.error && ej.error.message) detail = ej.error.message;
    } catch (err) {}
    let msg = 'AI가 사진을 읽지 못했어요 (HTTP ' + status + ').';
    if (status === 400 && detail.indexOf('API key') !== -1) msg = 'Gemini API 키가 올바르지 않아요. 키를 다시 확인해 주세요.';
    if (status === 429) msg = 'AI 사용량 한도에 걸렸어요. 잠시 후 다시 시도해 주세요.';
    if (status === 503) msg = 'AI 서버가 잠시 바쁘다고 응답했어요. 잠시 후 다시 시도해 주세요.';
    return { ok: false, code: 'GEMINI_HTTP_' + status, message: msg + (detail ? (' ' + detail.slice(0, 200)) : '') };
  }

  let json = null;
  try { json = JSON.parse(body); } catch (err2) { json = null; }
  let text = '';
  try {
    const cand = json && json.candidates && json.candidates[0];
    const ps = cand && cand.content && cand.content.parts;
    if (ps) for (let k = 0; k < ps.length; k++) if (ps[k] && ps[k].text) text += ps[k].text;
  } catch (err3) {}

  if (!text) {
    return { ok: false, code: 'EMPTY_RESPONSE', message: '사진에서 표를 읽지 못했어요. 표가 선명하게 나온 사진으로 다시 시도하거나 "표 텍스트 붙여넣기"를 이용해 주세요.' };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(stripCodeFence_(text));
  } catch (err4) {
    return { ok: false, code: 'PARSE_ERROR', message: 'AI 응답을 해석하지 못했어요. 다시 시도해 주세요.' };
  }

  const rawRows = (parsed && parsed.rows && parsed.rows.length) ? parsed.rows : [];
  const rows = normalizeParsedRows_(rawRows, ws);
  if (!rows.length) {
    return { ok: false, code: 'NO_ROWS', message: '사진에서 표 행을 찾지 못했어요. 표가 잘 보이는 사진인지 확인해 주세요.' };
  }
  return { ok: true, workspace: ws, rows: rows, count: rows.length, model: GEMINI_MODEL };
}

function stripCodeFence_(text) {
  let s = String(text || '').trim();
  s = s.replace(/^```(?:json)?\s*/i, '');
  s = s.replace(/\s*```$/i, '');
  return s.trim();
}

function normalizeParsedRows_(rawRows, workspace) {
  const ws = normalizeWorkspace_(workspace);
  if (ws === WORKSPACE_MGR) return normalizeParsedMgrRows_(rawRows);
  const out = [];
  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i] || {};
    let loc = normalizeLocation_(r.location || '');
    if (!isValidLocation_(loc)) {
      const wh = normalizeLocation_(r.sourceWarehouse || r.warehouse || '');
      const pos = normalizeLocation_(r.sourcePosition || r.position || '');
      if (wh && pos && wh.indexOf('-') === -1) {
        const combined = normalizeLocation_(wh + '-' + pos);
        if (isValidLocation_(combined)) loc = combined;
      }
    }
    const code = cleanCode_(r.productCode != null ? r.productCode : r.code);
    if (!loc && !code) continue;
    const dest = [String(r.destWarehouse || '').trim(), String(r.destPosition || '').trim()].filter(function (x) { return x; }).join('-');
    // 검증: 9열 표의 맨 오른쪽 '수량'(예: 160, 48)을 CTN 자리에 잘못 넣은 경우 보정
    // (CTN과 총수량이 똑같은 숫자이고 1보다 크면 총수량을 잘못 옮긴 것으로 보고 CTN을 '1'로)
    const qtyNum = Number(String(r.quantity || '').replace(/[^\d]/g, ''));
    let cartonVal = cleanCarton_(r.carton);
    if (qtyNum > 1 && Number(cartonVal) === qtyNum) cartonVal = '1';
    out.push({
      location: loc,
      productCode: code,
      carton: cartonVal,
      productName: String(r.productName || '').trim(),
      // v4: 비고(편집 입력칸)는 항상 빈칸으로 시작한다. AI가 사진에서 읽은 비고는 자동으로 채우지 않는다.
      note: '',
      // v6: 사진의 '비고' 열에 실제 값이 있을 때만 원문 그대로 담는 참고 전용 값(미리보기 하단 표시용, 시트에 저장 안 됨).
      //     품명·도착·수량 등 다른 열은 절대 섞지 않는다.
      sourceNote: String(r.note == null ? '' : r.note).trim(),
      destWarehouse: String(r.destWarehouse || '').trim(),
      destPosition: String(r.destPosition || '').trim(),
      destination: dest,
      quantity: String(r.quantity || '').trim(),
      kind: kindOf_(loc),
      valid: isValidLocation_(loc) && code !== ''
    });
  }
  return out;
}

// ============================================================
//  웹앱 API : 업무지시 목록을 시트에 저장 (교체/이어붙이기)
// ============================================================
function saveUploadedItems(rows, mode, pin, workspace) {
  const ws = normalizeWorkspace_(workspace);
  // PIN 검사 (UPLOAD_PIN이 비어 있으면 누구나 가능)
  const requiredPin = String(UPLOAD_PIN || '').trim();
  if (requiredPin !== '' && String(pin == null ? '' : pin).trim() !== requiredPin) {
    return { ok: false, code: 'INVALID_PIN', message: '관리 PIN이 맞지 않아요.' };
  }
  const saveMode = (String(mode || 'replace').toLowerCase() === 'append') ? 'append' : 'replace';

  if (ws === WORKSPACE_MGR) {
    const mgrRows = sanitizeMgrRows_(rows);
    const lockMgr = LockService.getScriptLock();
    try {
      lockMgr.waitLock(20000);
    } catch (lockErrMgr) {
      throw new Error('다른 사람이 저장 중이에요. 잠시 후 다시 시도해 주세요.');
    }
    try {
      const ssMgr = getSpreadsheet_();
      const targetMgr = resolveMgrTarget_(ssMgr);
      const totalMgr = saveMgrItems_(targetMgr.sheet, mgrRows, saveMode);
      return {
        ok: true,
        workspace: WORKSPACE_MGR,
        saved: mgrRows.length,
        total: totalMgr,
        mode: saveMode,
        target: 'mgr',
        targetSheet: targetMgr.sheet.getName(),
        message: saveMode === 'replace'
          ? mgrRows.length + '건으로 새 MGR 목록을 만들었어요.'
          : mgrRows.length + '건을 기존 MGR 목록에 이어붙이고 오름차순으로 정렬했어요.'
      };
    } finally {
      stateCacheRemove_(WORKSPACE_MGR);
      lockMgr.releaseLock();
    }
  }

  const cleanRows = sanitizeUploadRows_(rows);

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (lockErr) {
    throw new Error('다른 사람이 저장 중이에요. 잠시 후 다시 시도해 주세요.');
  }
  try {
    const ss = getSpreadsheet_();
    const target = resolveTarget_(ss);
    if (target.type === 'source') {
      saveToSourceSheet_(target.sheet, target.sourceSheet, cleanRows, saveMode);
    } else {
      saveToValueSheet_(target.sheet, cleanRows, saveMode);
    }
    return {
      ok: true,
      workspace: WORKSPACE_GANGBO,
      saved: cleanRows.length,
      mode: saveMode,
      target: target.type,
      targetSheet: target.sheet.getName(),
      message: saveMode === 'replace'
        ? cleanRows.length + '건으로 새 작업 목록을 만들었어요.'
        : cleanRows.length + '건을 기존 목록에 이어붙이고 오름차순으로 정렬했어요.'
    };
  } finally {
    stateCacheRemove_(WORKSPACE_GANGBO);
    lock.releaseLock();
  }
}

function sanitizeUploadRows_(rows) {
  if (!rows || !rows.length) throw new Error('등록할 행이 없습니다.');
  if (rows.length > 2000) throw new Error('한 번에 2000건까지만 등록할 수 있어요.');
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {};
    const locRaw = r.location != null ? r.location : (r.loc != null ? r.loc : '');
    const codeRaw = r.productCode != null ? r.productCode : (r.code != null ? r.code : '');
    const loc = normalizeLocation_(locRaw);
    const code = cleanCode_(codeRaw);
    const carton = cleanCarton_(r.carton != null ? r.carton : r.qty);
    const heavy = String(r.heavy != null ? r.heavy : (r.jungpo != null ? r.jungpo : '')).trim();
    const note = String(r.note != null ? r.note : '').trim();
    if (!loc && !code) continue; // 완전 빈 행은 조용히 건너뜀
    if (!loc) throw new Error((i + 1) + '번째 행에 로케이션이 없습니다.');
    if (!isValidLocation_(loc)) throw new Error((i + 1) + '번째 행의 로케이션 형식이 올바르지 않습니다: ' + loc);
    if (!code) throw new Error((i + 1) + '번째 행에 품번이 없습니다.');
    out.push({ location: loc, productCode: code, carton: carton, heavy: heavy, note: note });
  }
  if (!out.length) throw new Error('등록할 행이 없습니다. 표를 읽거나 직접 입력해 주세요.');
  return out;
}

/** 강보+MGR 처럼 값만 있는 시트(또는 웹앱_작업목록)에 직접 기록 */
function saveToValueSheet_(sheet, rows, mode) {
  ensureColumnsHeader_(sheet);

  const lastRow = sheet.getLastRow();
  const oldSpan = lastRow >= DATA_START_ROW ? (lastRow - DATA_START_ROW + 1) : 0;
  let dataCount = 0;
  let existingVals = [];
  if (oldSpan > 0) {
    existingVals = sheet.getRange(DATA_START_ROW, 1, oldSpan, 10).getValues();
    for (let i = 0; i < existingVals.length; i++) {
      if (String(existingVals[i][0] == null ? '' : existingVals[i][0]).trim()) dataCount++;
    }
  }

  if (mode === 'append') {
    // v8: 이어붙이기 → 기존 행(확인·MGR·비고·PLT·작업자·완료시각 그대로) + 신규 행을
    //     로케이션 오름차순(동률이면 품번 오름차순, 그래도 같으면 기존 순서 보존)으로 다시 정렬해 기록한다.
    const existingRows = [];
    for (let i = 0; i < existingVals.length; i++) {
      const r = existingVals[i];
      const loc = String(r[0] == null ? '' : r[0]).trim();
      if (!loc) continue; // 중간 빈 행·꼬리 빈 행은 버림
      existingRows.push([
        r[0], r[1], r[2], r[3], r[4], r[5], r[6],
        Boolean(r[7] === true || String(r[7] == null ? '' : r[7]).trim().toUpperCase() === 'TRUE'),
        r[8], r[9]
      ]);
    }
    const newRows = rows.map(function (r) {
      return [r.location, r.productCode, r.carton, r.heavy || '', '', CHECK_TODO, r.note || '', false, '', ''];
    });
    const combined = sortRowsByLocationAsc_(existingRows.concat(newRows));

    // 기존에 더 길었던 꼬리 행(중간 빈 행 포함)까지 정리
    const clearCount = Math.max(oldSpan, combined.length);
    if (clearCount > 0) {
      const clearRng = sheet.getRange(DATA_START_ROW, 1, clearCount, 10);
      clearRng.clearContent();
      if (HIGHLIGHT_SHEET_ROWS) clearRng.setBackground(null);
    }
    if (combined.length) {
      // insertCheckboxes()는 범위 값을 전부 false로 덮어쓰므로(Apps Script 문서) 반드시 값 기록 전에 호출한다.
      sheet.getRange(DATA_START_ROW, 8, combined.length, 1).insertCheckboxes(); // H열 체크박스 유지
      sheet.getRange(DATA_START_ROW, 1, combined.length, 2).setNumberFormat('@'); // 로케이션·품번 텍스트 고정(날짜 변환 차단)
      sheet.getRange(DATA_START_ROW, 1, combined.length, 10).setValues(combined);
      if (HIGHLIGHT_SHEET_ROWS) {
        for (let i = 0; i < combined.length; i++) {
          const row = combined[i];
          if (row[5] === CHECK_DONE) { // 완료 행 배경색을 정렬된 새 위치에 다시 칠한다
            const bg = workerStyle_(row[8]).bg;
            if (bg) sheet.getRange(DATA_START_ROW + i, 1, 1, 10).setBackground(bg);
          }
        }
      }
    }
    SpreadsheetApp.flush();
    return;
  }

  // ---- replace: 기존 동작 그대로 (새 목록으로 교체) ----
  const clearCount = Math.max(dataCount, rows.length);
  if (clearCount > 0) {
    const clearRng = sheet.getRange(DATA_START_ROW, 1, clearCount, 10);
    clearRng.clearContent();
    if (HIGHLIGHT_SHEET_ROWS) clearRng.setBackground(null);
  }
  const startRow = DATA_START_ROW;

  const out = rows.map(function (r) {
    return [r.location, r.productCode, r.carton, r.heavy || '', '', CHECK_TODO, r.note || '', false, '', ''];
  });
  const rng = sheet.getRange(startRow, 1, out.length, 10);
  sheet.getRange(startRow, 1, out.length, 2).setNumberFormat('@'); // 로케이션·품번 텍스트 고정(날짜 변환 차단)
  rng.setValues(out);
  sheet.getRange(startRow, 8, out.length, 1).insertCheckboxes(); // H: PLT 수거요청 체크박스 유지
  if (HIGHLIGHT_SHEET_ROWS) rng.setBackground(null);
  SpreadsheetApp.flush();
}

/**
 * 강보+MGR의 A3:C가 수식(FILTER/VSTACK)인 시트용 저장:
 *  - '강보-1' 원본(층|보관렉|품번|카톤|중포|비고)에 기록 → 강보 → 강보+MGR 수식이 자동 반영
 *  - 강보+MGR에서 수식이 아닌 F~J(확인·비고·PLT·작업자·완료시각)와 배경색만 초기화/이관
 *    (이어붙이기일 때 기존 체크는 로케이션+품번 기준으로 다시 정렬해 붙인다)
 */
function saveToSourceSheet_(mainSheet, sourceSheet, rows, mode) {
  ensureColumnsHeader_(mainSheet);

  const oldMainLast = mainSheet.getLastRow();
  const snap = mode === 'append' ? snapshotMainStates_(mainSheet, oldMainLast) : null;

  // 기존 강보-1 행 읽기
  const srcLast = sourceSheet.getLastRow();
  const existing = [];
  if (srcLast >= 2) {
    const vals = sourceSheet.getRange(2, 1, srcLast - 1, 6).getValues();
    for (let i = 0; i < vals.length; i++) {
      const a = String(vals[i][0] == null ? '' : vals[i][0]).trim();
      const b = String(vals[i][1] == null ? '' : vals[i][1]).trim();
      const c = String(vals[i][2] == null ? '' : vals[i][2]).trim();
      if (!a && !b && !c) continue;
      existing.push([a, b, c, String(vals[i][3] == null ? '' : vals[i][3]).trim(), String(vals[i][4] == null ? '' : vals[i][4]).trim(), String(vals[i][5] == null ? '' : vals[i][5]).trim()]);
    }
  }

  const newRows = rows.map(function (r) {
    const parts = splitLocation_(r.location);
    return [parts[0], parts[1], r.productCode, r.carton, r.heavy || '', r.note || ''];
  });
  let all = newRows;
  if (mode === 'append') {
    // v8: 강보-1 이어붙이기도 (층-보관렉) 오름차순 → 품번 오름차순, 완전히 같으면 기존 순서 보존으로 정렬
    const combinedSrc = existing.concat(newRows);
    const wrapped = combinedSrc.map(function (row, i) {
      const locKey = String(row[0] == null ? '' : row[0]).trim() + '-' + String(row[1] == null ? '' : row[1]).trim();
      return { row: row, _idx: i, key: [locKey, row[2]] };
    });
    wrapped.sort(function (a, b) {
      return compareByLocationAsc_(a.key, b.key) || (a._idx - b._idx);
    });
    all = wrapped.map(function (w) { return w.row; });
  }

  // 강보-1 다시 쓰기
  if (srcLast >= 2) sourceSheet.getRange(2, 1, srcLast - 1, 6).clearContent();
  if (all.length) {
    const rng = sourceSheet.getRange(2, 1, all.length, 6);
    rng.setNumberFormat('@'); // 하이픈·앞자리 0 보존(날짜 변환 차단)
    rng.setValues(all);
  }
  SpreadsheetApp.flush(); // 강보 → 강보+MGR 수식 재계산

  // 강보+MGR의 확인(F)·비고(G)·PLT(H)·작업자(I)·완료시각(J) 재정렬/초기화
  const mainLast = mainSheet.getLastRow();
  const span = Math.max(mainLast, oldMainLast) - DATA_START_ROW + 1;
  let total = 0;
  if (span > 0) {
    const vals = mainSheet.getRange(DATA_START_ROW, 1, span, 10).getValues();
    const out = [];
    const doneRows = []; // {index, bg}
    for (let i = 0; i < vals.length; i++) {
      const r = vals[i];
      const loc = String(r[0] == null ? '' : r[0]).trim();
      const gVal = String(r[6] == null ? '' : r[6]);
      if (!loc) {
        out.push([CHECK_TODO, gVal, false, '', '']);
        continue;
      }
      total++;
      let st = null;
      if (snap) {
        const key = normKey_(loc, r[1]);
        const q = snap[key];
        if (q && q.length) st = q.shift();
      }
      if (st && st.done) {
        const style = workerStyle_(st.worker);
        out.push([CHECK_DONE, gVal, st.plt, st.worker, st.completedAt]);
        if (style.bg) doneRows.push({ index: i, bg: style.bg });
      } else {
        out.push([CHECK_TODO, gVal, mode === 'append' && st ? st.plt : false, '', '']);
      }
    }
    mainSheet.getRange(DATA_START_ROW, 6, span, 5).setValues(out);

    if (HIGHLIGHT_SHEET_ROWS) {
      const bgRng = mainSheet.getRange(DATA_START_ROW, 1, span, 10);
      bgRng.setBackground(null);
      for (let d = 0; d < doneRows.length; d++) {
        mainSheet.getRange(DATA_START_ROW + doneRows[d].index, 1, 1, 10).setBackground(doneRows[d].bg);
      }
    }
  }
  SpreadsheetApp.flush();
  return total;
}

function snapshotMainStates_(sheet, lastRow) {
  const map = {};
  if (lastRow < DATA_START_ROW) return map;
  const vals = sheet.getRange(DATA_START_ROW, 1, lastRow - DATA_START_ROW + 1, 10).getValues();
  for (let i = 0; i < vals.length; i++) {
    const r = vals[i];
    const loc = String(r[0] == null ? '' : r[0]).trim();
    if (!loc) continue;
    const key = normKey_(loc, r[1]);
    if (!map[key]) map[key] = [];
    map[key].push({
      done: isDoneValue_(r[5]),
      worker: String(r[8] == null ? '' : r[8]).trim(),
      completedAt: formatCellDate_(r[9]),
      plt: isTrue_(r[7])
    });
  }
  return map;
}


// ============================================================
//  v11: 워크스페이스 / 캐시 도우미
// ============================================================
function normalizeWorkspace_(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (s === 'mgr' || s === '실사' || s === '엠지알') return WORKSPACE_MGR;
  return WORKSPACE_GANGBO;
}

function isForceFlag_(v) {
  if (v === true || v === 1) return true;
  const s = String(v == null ? '' : v).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'y' || s === 'on';
}

function stateCacheKey_(ws) {
  return STATE_CACHE_PREFIX + normalizeWorkspace_(ws);
}

function getScriptCacheSafe_() {
  try {
    if (typeof CacheService === 'undefined' || !CacheService || typeof CacheService.getScriptCache !== 'function') return null;
    return CacheService.getScriptCache();
  } catch (err) {
    return null;
  }
}

/** 쓰기 직후 캐시 즉시 무효화 (Lock 해제 전에 호출) */
function stateCacheRemove_(ws) {
  const cache = getScriptCacheSafe_();
  if (!cache) return;
  try { cache.remove(stateCacheKey_(ws)); } catch (err) {}
}

/** UTF-8 바이트 길이 (CacheService 100KB 한도 확인용) */
function utf8ByteLength_(str) {
  const s = String(str == null ? '' : str);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// ============================================================
//  v11: MGR 탭 — 자동 생성 / 상태 읽기
// ============================================================
function mgrSummaryFormulas_() {
  const HI = '(RIGHT($A$3:$A$1000, 2)="05") * (MID($A$3:$A$1000, 3, 1)<>"N") * IFERROR((VALUE(MID($A$3:$A$1000, 5, 3))<49), 0)';
  return [
    '="[MGR] 총 " & TEXT(COUNTA($A$3:$A$1000), "00") & "건" & CHAR(10) & "완료 " & TEXT(COUNTIF($F$3:$F$1000, "' + CHECK_DONE + '"), "00") & "건"',
    '="[하이] 총 " & TEXT(SUMPRODUCT(' + HI + '), "00") & "건" & CHAR(10) & "완료 " & TEXT(SUMPRODUCT(' + HI + ' * ($F$3:$F$1000="' + CHECK_DONE + '")), "00") & "건"',
    '="[오더] 총 " & TEXT(COUNTA($A$3:$A$1000) - SUMPRODUCT(' + HI + '), "00") & "건" & CHAR(10) & "완료 " & TEXT(COUNTIF($F$3:$F$1000, "' + CHECK_DONE + '") - SUMPRODUCT(' + HI + ' * ($F$3:$F$1000="' + CHECK_DONE + '")), "00") & "건"'
  ];
}

/** MGR 탭이 없으면 만들고, 머리글·요약 수식은 비어 있을 때만 채운다(기존 값·데이터는 절대 건드리지 않음). */
function ensureMgrSheet_(ss) {
  let sh = ss.getSheetByName(MGR_SHEET_NAME);
  let created = false;
  if (!sh) {
    sh = ss.insertSheet(MGR_SHEET_NAME);
    created = true;
  }

  // 2행 머리글 A2:J2
  try {
    const hdrRange = sh.getRange(HEADER_ROW, 1, 1, 10);
    const hdr = hdrRange.getValues()[0];
    let allBlank = true;
    for (let i = 0; i < 10; i++) if (String(hdr[i] == null ? '' : hdr[i]).trim() !== '') { allBlank = false; break; }
    if (allBlank) {
      hdrRange.setValues([MGR_HEADERS.slice()]);
    } else {
      let changed = false;
      for (let j = 0; j < 10; j++) {
        if (String(hdr[j] == null ? '' : hdr[j]).trim() === '' && MGR_HEADERS[j]) { hdr[j] = MGR_HEADERS[j]; changed = true; }
      }
      if (changed) hdrRange.setValues([hdr]);
    }
  } catch (errHdr) {}

  // 1행 요약 수식 A1:C1 (비어 있을 때만)
  try {
    const fRange = sh.getRange(1, 1, 1, 3);
    const cur = fRange.getValues()[0];
    const blankCount = cur.filter(function (v) { return String(v == null ? '' : v).trim() === ''; }).length;
    if (blankCount === 3) fRange.setFormulas([mgrSummaryFormulas_()]);
  } catch (errF) {}

  if (created) {
    try { sh.setFrozenRows(HEADER_ROW); } catch (errFreeze) {}
  }
  return sh;
}

function resolveMgrTarget_(ss) {
  const sheet = ensureMgrSheet_(ss);
  return { type: 'mgr', sheet: sheet, sheetName: MGR_SHEET_NAME };
}

function normalizeMgrGroup_(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return '';
  if (s === 'both' || s.indexOf('둘다') !== -1 || s.indexOf('보충+강제') !== -1 || s.indexOf('강제보충+보충') !== -1) return 'both';
  if (s.indexOf('강제') !== -1) {
    const stripped = s.replace(/강제보충|강제/g, '');
    if (stripped.indexOf('보충') !== -1) return 'both';
    return 'force';
  }
  if (s.indexOf('force') !== -1) return 'force';
  if (s.indexOf('보충') !== -1 || s.indexOf('supply') !== -1 || s.indexOf('replenish') !== -1) return 'supply';
  return '';
}

function mgrGroupLabel_(group) {
  const g = normalizeMgrGroup_(group);
  if (g === 'both') return '보충+강제보충';
  if (g === 'supply') return '보충';
  if (g === 'force') return '강제보충';
  return '';
}

/** MGR 로케이션: 내부 공백('P7- 3층')은 유지, 대시 종류만 통일 */
function normalizeMgrLocation_(raw) {
  let s = String(raw == null ? '' : raw);
  s = s.replace(/[\u2010-\u2015\u2212\uFF0D]/g, '-');
  s = s.replace(/\s+/g, ' ').trim();
  return s.toUpperCase();
}

function buildMgrState_(ss) {
  const target = resolveMgrTarget_(ss);
  const sheet = target.sheet;
  const lastRow = sheet.getLastRow();
  let values = [];
  if (lastRow >= DATA_START_ROW) {
    const n = lastRow - DATA_START_ROW + 1;
    values = sheet.getRange(DATA_START_ROW, 1, n, 10).getValues();
  }

  const items = [];
  for (let i = 0; i < values.length; i++) {
    const r = values[i];
    const loc = String(r[0] == null ? '' : r[0]).trim();
    if (!loc) continue;
    const productCode = String(r[1] == null ? '' : r[1]).trim();
    const group = normalizeMgrGroup_(r[2]) || 'force';
    const groupLabel = mgrGroupLabel_(group);
    const sourceNote = String(r[3] == null ? '' : r[3]).trim();
    const mgrVal = String(r[4] == null ? '' : r[4]).trim();
    const done = isDoneValue_(r[5]);
    const workNote = String(r[6] == null ? '' : r[6]).trim();
    const flagVal = isTrue_(r[7]);
    const worker = String(r[8] == null ? '' : r[8]).trim();
    const style = workerStyle_(worker);
    let noteVal = workNote;
    if (sourceNote && workNote && sourceNote !== workNote) noteVal = workNote + ' · ' + sourceNote;
    else if (!noteVal) noteVal = sourceNote;
    items.push({
      row: DATA_START_ROW + i,
      location: loc,
      productCode: productCode,
      group: group,
      groupLabel: groupLabel,
      note: noteVal,
      workNote: workNote,
      sourceNote: sourceNote,
      mgr: mgrVal,
      flag: flagVal,
      shisa: flagVal,
      plt: flagVal,
      done: done,
      worker: done ? worker : '',
      workerColor: done && worker ? style.color : '',
      workerBg: done && worker ? style.bg : '',
      completedAt: done ? formatCellDate_(r[9]) : '',
      kind: kindOf_(loc),
      zone: zoneOf_(loc)
    });
  }

  let doneCount = 0;
  for (let j = 0; j < items.length; j++) if (items[j].done) doneCount++;
  const counts = computeCounts_(items, WORKSPACE_MGR);

  return {
    ok: true,
    workspace: WORKSPACE_MGR,
    sheetName: sheet.getName(),
    targetMode: 'mgr',
    targetSheet: sheet.getName(),
    workers: WORKERS.map(function (w) { return { name: w.name, color: w.color, bg: w.bg }; }),
    items: items,
    total: items.length,
    doneCount: doneCount,
    counts: counts,
    mgrCounts: counts.mgrCounts,
    flagLabel: '실사',
    serverTime: formatNowKst_(),
    uploadPinRequired: String(UPLOAD_PIN || '').trim() !== '',
    hasGeminiKey: !!getGeminiKey_(),
    highlightRows: !!HIGHLIGHT_SHEET_ROWS
  };
}

// ============================================================
//  v11: MGR 사진 판독 프롬프트 / 스키마 / 행 정규화
// ============================================================
const GEMINI_PROMPT_MGR =
  '너는 물류 창고의 "MGR" 업무지시 표 사진(여러 장)을 정확히 전사하는 데이터 입력 담당자다.\n' +
  '첨부된 모든 사진에서 표의 모든 데이터 행을 하나도 빠뜨리지 말고, 사진 순서대로 위에서 아래로 추출해 JSON으로만 답하라.\n\n' +
  '[규칙]\n' +
  '1. 사진에는 머리글이 있는 표가 있다. 머리글 행·제목·합계 행은 rows에 넣지 말고 데이터 행만 넣는다.\n' +
  '2. 표의 열 구성은 사진마다 다를 수 있다.\n' +
  '   - MGR-1 형식 6열: 층 | 보관렉 | 품번 | 강제보충 | 비고 | 보충\n' +
  '   - MGR 목록 형식: 로케이션 | 품번 | 구분 | 비고\n' +
  '   사진에 열 이름이 보이면 이름을 우선 기준으로 삼는다.\n' +
  '3. location(로케이션) = 층 + "-" + 보관렉(보관렉 값이 있을 때만). 이미 "P7N-019-10-03" 같은 완성형 로케이션이나 "P7"처럼 적힌 값은 그대로 쓴다.\n' +
  '   보관위치의 하이픈(-)과 앞자리 0을 절대 잃지 마라.\n' +
  '4. productCode(품번) = 품번 열의 숫자를 그대로. 쉼표·공백 없이.\n' +
  '5. group(구분) = "강제보충" | "보충" | "보충+강제보충". 강제보충 열과 보충 열에 모두 표시가 있으면 "보충+강제보충", 강제보충 열만 있으면 "강제보충", 보충 열만 있으면 "보충".\n' +
  '6. note(비고) = 표에 "비고" 열이 있으면 그 값을 빠짐없이 그대로 적는다. 없거나 비어 있으면 "".\n' +
  '7. 모든 값은 문자열. 행을 합치거나 생략하지 말 것. 같은 로케이션·품번이 여러 행 나와도 그대로 모두 넣는다.';

const GEMINI_RESPONSE_SCHEMA_MGR = {
  type: 'OBJECT',
  properties: {
    rows: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          location: { type: 'STRING' },
          productCode: { type: 'STRING' },
          group: { type: 'STRING' },
          note: { type: 'STRING' },
          sourceWarehouse: { type: 'STRING' },
          sourcePosition: { type: 'STRING' }
        },
        required: ['location', 'productCode', 'group']
      }
    }
  },
  required: ['rows']
};

function normalizeParsedMgrRows_(rawRows) {
  const out = [];
  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i] || {};
    let loc = normalizeMgrLocation_(r.location || '');
    if (!loc) {
      const wh = normalizeMgrLocation_(r.sourceWarehouse || r.warehouse || '');
      const pos = normalizeMgrLocation_(r.sourcePosition || r.position || '');
      if (wh && pos) loc = wh + '-' + pos;
      else if (wh) loc = wh;
    }
    const code = cleanCode_(r.productCode != null ? r.productCode : r.code);
    if (!loc && !code) continue;
    let group = normalizeMgrGroup_(r.group != null ? r.group : (r.groupLabel != null ? r.groupLabel : (r['구분'] != null ? r['구분'] : '')));
    if (!group) {
      const f = String(r.force != null ? r.force : (r.gangbo != null ? r.gangbo : '')).trim() !== '';
      const sp = String(r.supply != null ? r.supply : (r.bochung != null ? r.bochung : '')).trim() !== '';
      if (f && sp) group = 'both'; else if (f) group = 'force'; else if (sp) group = 'supply';
    }
    if (!group) group = 'force';
    out.push({
      location: loc,
      productCode: code,
      group: group,
      groupLabel: mgrGroupLabel_(group),
      note: '',
      sourceNote: String(r.note == null ? '' : r.note).trim(),
      kind: kindOf_(loc),
      valid: loc !== '' && code !== ''
    });
  }
  return out;
}

// ============================================================
//  v11: MGR 목록 저장 (교체/이어붙이기 — 모두 로케이션 오름차순 정렬)
// ============================================================
function sanitizeMgrRows_(rows) {
  if (!rows || !rows.length) throw new Error('등록할 행이 없습니다.');
  if (rows.length > 2000) throw new Error('한 번에 2000건까지만 등록할 수 있어요.');
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] || {};
    const locRaw = r.location != null ? r.location : (r.loc != null ? r.loc : '');
    const codeRaw = r.productCode != null ? r.productCode : (r.code != null ? r.code : '');
    const loc = normalizeMgrLocation_(locRaw);
    const code = cleanCode_(codeRaw);
    const groupRaw = r.group != null ? r.group : (r.groupLabel != null ? r.groupLabel : (r['구분'] != null ? r['구분'] : ''));
    const group = normalizeMgrGroup_(groupRaw) || 'force';
    const note = String(r.note != null ? r.note : '').trim();
    const sourceNote = String(r.sourceNote != null ? r.sourceNote : (r.originalNote != null ? r.originalNote : '')).trim();
    if (!loc && !code) continue;
    if (!loc) throw new Error((i + 1) + '번째 행에 로케이션이 없습니다.');
    if (!code) throw new Error((i + 1) + '번째 행에 품번이 없습니다.');
    out.push({ location: loc, productCode: code, group: group, note: note, sourceNote: sourceNote });
  }
  if (!out.length) throw new Error('등록할 행이 없습니다. 표를 읽거나 직접 입력해 주세요.');
  return out;
}

function saveMgrItems_(sheet, rows, mode) {
  const lastRow = sheet.getLastRow();
  const oldSpan = lastRow >= DATA_START_ROW ? (lastRow - DATA_START_ROW + 1) : 0;
  let existingVals = [];
  if (oldSpan > 0) existingVals = sheet.getRange(DATA_START_ROW, 1, oldSpan, 10).getValues();

  const newRows = rows.map(function (r) {
    // [A 로케이션, B 품번, C 구분, D 비고(sourceNote), E MGR, F 확인, G 작업비고(note), H 실사, I 작업자, J 완료시각]
    return [r.location, r.productCode, mgrGroupLabel_(r.group), r.sourceNote || '', '', CHECK_TODO, r.note || '', false, '', ''];
  });

  let all;
  if (mode === 'append') {
    const existingRows = [];
    for (let i = 0; i < existingVals.length; i++) {
      const r = existingVals[i];
      const loc = String(r[0] == null ? '' : r[0]).trim();
      if (!loc) continue;
      existingRows.push([
        loc, String(r[1] == null ? '' : r[1]).trim(), String(r[2] == null ? '' : r[2]).trim(),
        String(r[3] == null ? '' : r[3]).trim(), String(r[4] == null ? '' : r[4]).trim(),
        isDoneValue_(r[5]) ? CHECK_DONE : CHECK_TODO,
        String(r[6] == null ? '' : r[6]).trim(), isTrue_(r[7]),
        String(r[8] == null ? '' : r[8]).trim(), r[9]
      ]);
    }
    all = sortRowsByLocationAsc_(existingRows.concat(newRows));
  } else {
    all = sortRowsByLocationAsc_(newRows);
  }
  writeMgrRows_(sheet, all, oldSpan);
  return all.length;
}

/** MGR 탭에 10열 행 배열 기록. 순서: clear → insertCheckboxes() 먼저 → setNumberFormat('@') → setValues → 배경색 재적용 */
function writeMgrRows_(sheet, rowArrays, oldSpan) {
  const clearCount = Math.max(oldSpan || 0, rowArrays.length);
  if (clearCount > 0) {
    const clearRng = sheet.getRange(DATA_START_ROW, 1, clearCount, 10);
    clearRng.clearContent();
    if (HIGHLIGHT_SHEET_ROWS) clearRng.setBackground(null);
  }
  if (!rowArrays.length) { SpreadsheetApp.flush(); return; }
  const n = rowArrays.length;
  // insertCheckboxes()는 범위 값을 전부 false로 덮어쓰므로 반드시 setValues 전에 호출한다.
  sheet.getRange(DATA_START_ROW, 8, n, 1).insertCheckboxes();          // H열: 실사 체크박스
  sheet.getRange(DATA_START_ROW, 1, n, 2).setNumberFormat('@');        // 로케이션·품번 텍스트 고정
  sheet.getRange(DATA_START_ROW, 1, n, 10).setValues(rowArrays);
  if (HIGHLIGHT_SHEET_ROWS) {
    for (let i = 0; i < rowArrays.length; i++) {
      const row = rowArrays[i];
      if (isDoneValue_(row[5])) {
        const bg = workerStyle_(row[8]).bg;
        if (bg) sheet.getRange(DATA_START_ROW + i, 1, 1, 10).setBackground(bg);
      }
    }
  }
  SpreadsheetApp.flush();
}

// ============================================================
//  v11: 구글 스프레드시트 링크 읽기 (parseSheetLink) — 읽기 전용, 시트에 쓰지 않음
// ============================================================
function parseSheetLink(url, workspace) {
  const ws = normalizeWorkspace_(workspace);
  const urlStr = String(url == null ? '' : url).trim();
  if (!urlStr) throw new Error('구글 스프레드시트 링크를 입력해 주세요.');
  const m = urlStr.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/) || urlStr.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (!m) throw new Error('구글 스프레드시트 링크가 아니에요. (…/spreadsheets/d/… 형식)');
  const sheetId = m[1];
  const gm = urlStr.match(/[?&#]gid=(\d+)/);
  const gid = gm ? gm[1] : '';

  let ss = null;
  try {
    ss = SpreadsheetApp.openById(sheetId);
  } catch (errOpen) {
    ss = null;
  }

  if (ss) {
    const sheets = ss.getSheets();
    const infos = [];
    for (let i = 0; i < sheets.length; i++) {
      const sh = sheets[i];
      let gidStr = '';
      try { gidStr = String(sh.getSheetId()); } catch (eG) { gidStr = ''; }
      let values = [];
      try {
        const lr = sh.getLastRow();
        const lc = sh.getLastColumn();
        if (lr > 0 && lc > 0) {
          const nR = Math.min(lr, 3000);
          const nC = Math.min(lc, 30);
          values = sh.getRange(1, 1, nR, nC).getValues();
        }
      } catch (eR) { values = []; }
      const det = detectSheetFormat_(values);
      infos.push({ name: sh.getName(), gid: gidStr, format: det ? det.format : '', headerRow: det ? det.headerRow : -1, values: values });
    }
    const picked = chooseSheetForWorkspace_(infos, gid, ws);
    const tabs = infos.map(function (x) { return { name: x.name, gid: x.gid, format: x.format || 'unknown' }; });
    if (!picked) {
      return {
        ok: false,
        code: 'NO_COMPATIBLE_TAB',
        workspace: ws,
        sheetId: sheetId,
        sheetTitle: ss.getName(),
        tabs: tabs,
        message: ws === WORKSPACE_MGR
          ? '이 스프레드시트에서 MGR-1 형식(층·보관렉·품번·강제보충·보충) 탭을 찾지 못했어요.'
          : '이 스프레드시트에서 강제보충 형식(강보-1·강보+MGR·업무지시 표) 탭을 찾지 못했어요.'
      };
    }
    const rows = parseTabValues_(picked.values, picked.format, picked.headerRow, ws);
    if (ws === WORKSPACE_MGR) sortMgrPreviewRows_(rows);
    return {
      ok: true,
      workspace: ws,
      sheetId: sheetId,
      sheetTitle: ss.getName(),
      usedTab: picked.name,
      usedFormat: picked.format,
      gid: picked.gid,
      tabs: tabs,
      rows: rows,
      count: rows.length,
      counts: summarizePreviewRows_(rows, ws)
    };
  }

  // openById 실패(권한 없음 등) → 공개 CSV export 폴백
  const csvResult = parseSheetLinkCsvFallback_(sheetId, gid, ws);
  if (csvResult) return csvResult;
  throw new Error('스프레드시트를 열 수 없어요. 링크의 공개 범위(링크가 있는 사용자 보기)와 주소를 확인해 주세요.');
}

function parseSheetLinkCsvFallback_(sheetId, gid, ws) {
  const url = 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(sheetId) +
    '/export?format=csv' + (gid ? ('&gid=' + encodeURIComponent(gid)) : '');
  let res;
  try {
    res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  } catch (errFetch) {
    return null;
  }
  if (!res || res.getResponseCode() !== 200) return null;
  const text = res.getContentText();
  if (!text || text.indexOf('<html') !== -1) return null;
  const values = parseCsvText_(text);
  const det = detectSheetFormat_(values);
  if (!det) return null;
  const rows = parseTabValues_(values, det.format, det.headerRow, ws);
  if (!rows.length) return null;
  if (ws === WORKSPACE_MGR) sortMgrPreviewRows_(rows);
  return {
    ok: true,
    workspace: ws,
    sheetId: sheetId,
    sheetTitle: '',
    usedTab: 'CSV' + (gid ? (' (gid ' + gid + ')') : ''),
    usedFormat: det.format,
    gid: gid || '',
    tabs: [{ name: 'CSV', gid: gid || '', format: det.format }],
    rows: rows,
    count: rows.length,
    counts: summarizePreviewRows_(rows, ws)
  };
}

function parseCsvText_(text) {
  const s = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rows = [];
  let row = [], cell = '', inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (inQ) {
      if (ch === '"') {
        if (s.charAt(i + 1) === '"') { cell += '"'; i++; }
        else inQ = false;
      } else cell += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function cleanHeaderCell_(v) { return String(v == null ? '' : v).replace(/\s+/g, ''); }

function detectSheetFormat_(values) {
  if (!values || !values.length) return null;
  const maxScan = Math.min(values.length, 6);
  for (let r = 0; r < maxScan; r++) {
    const cells = (values[r] || []).map(cleanHeaderCell_);
    const joined = cells.join('|');
    if (!joined.trim()) continue;
    const has = function (kw) { return joined.indexOf(kw) !== -1; };
    const exact = function (kw) { for (let i = 0; i < cells.length; i++) if (cells[i] === kw) return true; return false; };
    // 1) MGR-1: 층 | 보관렉 | 품번 | 강제보충 | 비고 | 보충  (또는 강제보충·보충 열 포함)
    if (has('품번') && has('강제보충') && (has('보충') || has('보관렉') || exact('층'))) {
      return { format: 'mgr1', headerRow: r };
    }
    // 2) MGR 목록 탭: 로케이션 | 품번 | 구분 | ...
    if (has('로케이션') && has('품번') && has('구분')) return { format: 'mgr-tab', headerRow: r };
    // 3) 강보-1: 층 | 보관렉 | 품번 | 카톤 | 중포 | 비고
    if (has('품번') && (has('카톤') || has('중포')) && (exact('층') || has('보관렉'))) return { format: 'gangbo-source', headerRow: r };
    // 4) 강보+MGR: 로케이션 | 품번 | 비고/수량 | 중포 | MGR | 확인 | 비고 | PLT 수거요청
    if (has('로케이션') && has('품번') && (has('비고/수량') || has('중포') || has('확인') || has('PLT'))) return { format: 'gangbo-main', headerRow: r };
    // 5) 업무지시 원본 표: No | 품번 | 품명 | 출고창고 | 보관위치 | 도착창고 | 도착위치 | CTN | 수량
    if (has('품번') && (has('출고창고') || has('보관위치'))) return { format: 'order', headerRow: r };
    // 6) 로케이션 | 품번 ... 기본 표
    if (has('로케이션') && has('품번')) return { format: 'location-table', headerRow: r };
  }
  return null;
}

function isCompatibleFormat_(format, ws) {
  if (ws === WORKSPACE_MGR) return format === 'mgr1' || format === 'mgr-tab';
  return format === 'gangbo-main' || format === 'gangbo-source' || format === 'order' || format === 'location-table';
}

function chooseSheetForWorkspace_(infos, gid, ws) {
  const gidInfo = gid ? infos.find(function (x) { return String(x.gid) === String(gid); }) : null;
  if (ws === WORKSPACE_MGR) {
    // gid가 MGR 워크스페이스에 맞는 탭이면 그대로 사용
    if (gidInfo && isCompatibleFormat_(gidInfo.format, ws)) return gidInfo;
    // gid가 강보+MGR 등 다른 탭이어도 MGR-1 원본 탭을 자동 선택
    const byName = infos.find(function (x) { return /^MGR-1$/i.test(String(x.name).trim()) && x.format === 'mgr1'; });
    if (byName) return byName;
    const anyMgr1 = infos.find(function (x) { return x.format === 'mgr1'; });
    if (anyMgr1) return anyMgr1;
    const namedMgr = infos.find(function (x) { return /^MGR$/i.test(String(x.name).trim()) && x.format === 'mgr-tab'; });
    if (namedMgr) return namedMgr;
    return infos.find(function (x) { return x.format === 'mgr-tab'; }) || null;
  }
  // gangbo
  if (gidInfo && isCompatibleFormat_(gidInfo.format, ws)) return gidInfo;
  const src = infos.find(function (x) { return /^강보-1$/i.test(String(x.name).trim()) && x.format === 'gangbo-source'; });
  if (src) return src;
  const anySrc = infos.find(function (x) { return x.format === 'gangbo-source'; });
  if (anySrc) return anySrc;
  const main = infos.find(function (x) { return String(x.name).trim() === SHEET_NAME && x.format === 'gangbo-main'; });
  if (main) return main;
  const anyMain = infos.find(function (x) { return x.format === 'gangbo-main'; });
  if (anyMain) return anyMain;
  const order = infos.find(function (x) { return x.format === 'order'; });
  if (order) return order;
  return infos.find(function (x) { return x.format === 'location-table'; }) || null;
}

function parseTabValues_(values, format, headerRow, ws) {
  if (!values || headerRow < 0 || headerRow >= values.length) return [];
  const H = (values[headerRow] || []).map(cleanHeaderCell_);
  function findCol(names) {
    // 1) 완전 일치 우선
    for (let a = 0; a < names.length; a++) {
      for (let b = 0; b < H.length; b++) if (H[b] === names[a]) return b;
    }
    // 2) 부분 일치
    for (let a2 = 0; a2 < names.length; a2++) {
      for (let b2 = 0; b2 < H.length; b2++) if (H[b2].indexOf(names[a2]) !== -1) return b2;
    }
    return -1;
  }
  const out = [];
  if (format === 'mgr1') {
    const iFloor = findCol(['층', '출고창고']);
    const iRack = findCol(['보관렉', '보관위치']);
    const iCode = findCol(['품번']);
    const iForce = findCol(['강제보충']);
    const iSupply = findCol(['보충']); // 완전 일치 '보충' 우선이라 '강제보충'과 구분됨
    const iNote = findCol(['비고']);
    const iGroup = findCol(['구분']);
    for (let r = headerRow + 1; r < values.length; r++) {
      const c = values[r] || [];
      const floor = String(c[iFloor] == null ? '' : c[iFloor]).trim();
      const rack = iRack !== -1 ? String(c[iRack] == null ? '' : c[iRack]).trim() : '';
      const code = iCode !== -1 ? cleanCode_(c[iCode]) : '';
      if (!floor && !code) continue;
      // 7층(P7*)만 자동 필터: MID(층, 2, 1) = "7"
      if (floor && (floor.length < 2 || floor.charAt(1) !== '7')) continue;
      let loc = floor;
      if (rack) loc = floor ? (floor + '-' + rack) : rack;
      if (!loc) continue;
      let group = '';
      if (iGroup !== -1) group = normalizeMgrGroup_(c[iGroup]);
      if (!group) {
        const f = iForce !== -1 && String(c[iForce] == null ? '' : c[iForce]).trim() !== '';
        const sp = iSupply !== -1 && String(c[iSupply] == null ? '' : c[iSupply]).trim() !== '';
        if (f && sp) group = 'both'; else if (f) group = 'force'; else if (sp) group = 'supply';
      }
      if (!group) continue;
      const locN = normalizeMgrLocation_(loc);
      out.push({
        location: locN,
        productCode: code,
        group: group,
        groupLabel: mgrGroupLabel_(group),
        note: '',
        sourceNote: iNote !== -1 ? String(c[iNote] == null ? '' : c[iNote]).trim() : '',
        kind: kindOf_(locN),
        valid: !!(locN && code)
      });
    }
    return out;
  }
  if (format === 'mgr-tab') {
    const iLoc = findCol(['로케이션']);
    const iCode = findCol(['품번']);
    const iGroup = findCol(['구분']);
    const iNote = findCol(['비고']);
    for (let r = headerRow + 1; r < values.length; r++) {
      const c = values[r] || [];
      const loc = normalizeMgrLocation_(c[iLoc]);
      const code = cleanCode_(c[iCode]);
      if (!loc && !code) continue;
      const group = normalizeMgrGroup_(iGroup !== -1 ? c[iGroup] : '') || 'force';
      out.push({
        location: loc, productCode: code, group: group, groupLabel: mgrGroupLabel_(group),
        note: '', sourceNote: iNote !== -1 ? String(c[iNote] == null ? '' : c[iNote]).trim() : '',
        kind: kindOf_(loc), valid: !!(loc && code)
      });
    }
    return out;
  }
  if (format === 'gangbo-source') {
    const iFloor = findCol(['층', '출고창고']);
    const iRack = findCol(['보관렉', '보관위치']);
    const iCode = findCol(['품번']);
    const iCarton = findCol(['카톤', 'CTN']);
    const iHeavy = findCol(['중포']);
    const iNote = findCol(['비고']);
    for (let r = headerRow + 1; r < values.length; r++) {
      const c = values[r] || [];
      const floor = String(c[iFloor] == null ? '' : c[iFloor]).trim();
      const rack = String(c[iRack] == null ? '' : c[iRack]).trim();
      const code = cleanCode_(c[iCode]);
      if (!floor && !rack && !code) continue;
      const loc = normalizeLocation_(rack ? (floor + '-' + rack) : floor);
      out.push({
        location: loc, productCode: code, carton: cleanCarton_(iCarton !== -1 ? c[iCarton] : ''),
        heavy: iHeavy !== -1 ? String(c[iHeavy] == null ? '' : c[iHeavy]).trim() : '',
        note: '', sourceNote: iNote !== -1 ? String(c[iNote] == null ? '' : c[iNote]).trim() : '',
        productName: '', destination: '', quantity: '',
        kind: kindOf_(loc), valid: loc !== '' && code !== ''
      });
    }
    return out;
  }
  if (format === 'gangbo-main' || format === 'location-table') {
    const iLoc = findCol(['로케이션']);
    const iCode = findCol(['품번']);
    const iC = findCol(['비고/수량']);
    const iHeavy = findCol(['중포']);
    let iQty = -1; // 완전 일치 '수량' 열만(부분 일치로 '비고/수량'을 잡지 않도록)
    for (let q = 0; q < H.length; q++) if (H[q] === '수량' || H[q] === '총수량') { iQty = q; break; }
    // '비고' 열(단독) — '비고/수량' 제외
    let iNote = -1;
    for (let b = 0; b < H.length; b++) if (H[b] === '비고') { iNote = b; break; }
    for (let r = headerRow + 1; r < values.length; r++) {
      const c = values[r] || [];
      const loc = normalizeLocation_(c[iLoc]);
      const code = cleanCode_(c[iCode]);
      if (!loc && !code) continue;
      let carton = '1';
      let mergedNote = '';
      if (iC !== -1) {
        const rawC = String(c[iC] == null ? '' : c[iC]).trim();
        const nl = rawC.indexOf('\n');
        if (nl !== -1) { mergedNote = rawC.slice(0, nl).replace(/\n/g, ' ').trim(); carton = rawC.slice(nl + 1).trim(); }
        else carton = rawC;
      } else if (iQty !== -1 && String(c[iQty] == null ? '' : c[iQty]).trim() !== '') {
        carton = String(c[iQty]).trim();
      }
      const gNote = iNote !== -1 ? String(c[iNote] == null ? '' : c[iNote]).trim() : '';
      const srcNote = [gNote, mergedNote].filter(function (x) { return !!x; }).join(' · ');
      out.push({
        location: loc, productCode: code, carton: cleanCarton_(carton),
        heavy: iHeavy !== -1 ? String(c[iHeavy] == null ? '' : c[iHeavy]).trim() : '',
        note: '', sourceNote: srcNote, productName: '', destination: '', quantity: '',
        kind: kindOf_(loc), valid: loc !== '' && code !== ''
      });
    }
    return out;
  }
  // order: 업무지시 원본 표 (9열/7열/변형)
  const iCode = findCol(['품번']);
  const iName = findCol(['품명']);
  const iWH = findCol(['출고창고', '층']);
  const iPos = findCol(['보관위치', '보관렉']);
  const iDestWH = findCol(['도착창고']);
  const iDestPos = findCol(['도착위치']);
  const iCTN = findCol(['CTN', '카톤']);
  const iQty = findCol(['수량']);
  const iNote = findCol(['비고']);
  for (let r = headerRow + 1; r < values.length; r++) {
    const c = values[r] || [];
    const wh = String(iWH !== -1 ? (c[iWH] == null ? '' : c[iWH]) : '').trim();
    const pos = String(iPos !== -1 ? (c[iPos] == null ? '' : c[iPos]) : '').trim();
    const locRaw = (iWH !== -1 && iPos !== -1 && wh && pos) ? (wh + '-' + pos) : (wh || pos);
    const loc = normalizeLocation_(locRaw);
    const code = iCode !== -1 ? cleanCode_(c[iCode]) : '';
    if (!loc && !code) continue;
    out.push({
      location: loc, productCode: code,
      carton: cleanCarton_(iCTN !== -1 ? c[iCTN] : ''),
      heavy: '', note: '',
      sourceNote: iNote !== -1 ? String(c[iNote] == null ? '' : c[iNote]).trim() : '',
      productName: iName !== -1 ? String(c[iName] == null ? '' : c[iName]).trim() : '',
      destination: (iDestWH !== -1 && iDestPos !== -1) ? (String(c[iDestWH] || '').trim() + '-' + String(c[iDestPos] || '').trim()) : '',
      quantity: iQty !== -1 ? String(c[iQty] == null ? '' : c[iQty]).trim() : '',
      kind: kindOf_(loc), valid: loc !== '' && code !== ''
    });
  }
  return out;
}

function sortMgrPreviewRows_(rows) {
  const wrapped = rows.map(function (row, i) { return { row: row, _idx: i }; });
  wrapped.sort(function (a, b) {
    return compareByLocationAsc_([a.row.location, a.row.productCode], [b.row.location, b.row.productCode]) || (a._idx - b._idx);
  });
  for (let i = 0; i < rows.length; i++) rows[i] = wrapped[i].row;
}

function summarizePreviewRows_(rows, ws) {
  let high = 0, force = 0, supply = 0, both = 0;
  for (let i = 0; i < rows.length; i++) {
    if (kindOf_(rows[i].location) === '하이') high++;
    if (ws === WORKSPACE_MGR) {
      if (rows[i].group === 'force') force++;
      else if (rows[i].group === 'supply') supply++;
      else if (rows[i].group === 'both') both++;
    }
  }
  return { total: rows.length, high: high, order: rows.length - high, gangboOnly: force, replenishOnly: supply, both: both };
}

// ============================================================
//  v11: TSV 텍스트 파싱 (서버 API — workspace 지원)
// ============================================================
function parseTsv(text, workspace) {
  const ws = normalizeWorkspace_(workspace);
  const raw = String(text == null ? '' : text).replace(/\r/g, '');
  const lines = raw.split('\n');
  const table = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cells = lines[i].indexOf('\t') !== -1 ? lines[i].split('\t') : lines[i].trim().split(/\s{2,}/);
    table.push(cells.map(function (c) { return String(c).trim(); }));
  }
  if (!table.length) return { ok: true, workspace: ws, rows: [], count: 0, format: 'empty', counts: summarizePreviewRows_([], ws) };

  // 머리글 행 탐색
  let headerRow = -1;
  let bestFormat = '';
  for (let h = 0; h < Math.min(table.length, 4); h++) {
    const det = detectSheetFormat_([table[h]]);
    if (det && (h === 0)) { headerRow = 0; bestFormat = det.format; break; }
  }
  let rows = [];
  let format = bestFormat || '';
  if (headerRow === 0) {
    if (bestFormat === 'mgr1' && ws === WORKSPACE_MGR) rows = parseTabValues_(table, 'mgr1', 0, ws);
    else if (bestFormat === 'mgr-tab') rows = parseTabValues_(table, 'mgr-tab', 0, ws);
    else if (bestFormat === 'gangbo-source') rows = parseTabValues_(table, 'gangbo-source', 0, ws);
    else if (bestFormat === 'gangbo-main' || bestFormat === 'location-table') rows = parseTabValues_(table, 'gangbo-main', 0, ws);
    else if (bestFormat === 'order') rows = parseTabValues_(table, 'order', 0, ws);
  }
  if (!rows.length && ws === WORKSPACE_MGR) {
    // 머리글 없음 폴백: 로케이션 \t 품번 \t 구분 \t 비고  또는  MGR-1 6열
    for (let k = 0; k < table.length; k++) {
      const t = table[k];
      if (t.length >= 4 && t.length <= 5) {
        const g = normalizeMgrGroup_(t[2]);
        if (g) {
          const loc = normalizeMgrLocation_(t[0]);
          rows.push({ location: loc, productCode: cleanCode_(t[1]), group: g, groupLabel: mgrGroupLabel_(g), note: '', sourceNote: t[3] || '', kind: kindOf_(loc), valid: true });
          format = 'mgr-4col';
          continue;
        }
      }
      if (t.length === 6) {
        const f = String(t[3] || '').trim() !== '';
        const s = String(t[5] || '').trim() !== '';
        if (f || s) {
          const floor = String(t[0] || '').trim();
          if (floor && floor.charAt(1) !== '7') continue;
          const loc = normalizeMgrLocation_(t[1] ? (floor + '-' + t[1]) : floor);
          const g = f && s ? 'both' : f ? 'force' : 'supply';
          rows.push({ location: loc, productCode: cleanCode_(t[2]), group: g, groupLabel: mgrGroupLabel_(g), note: '', sourceNote: t[4] || '', kind: kindOf_(loc), valid: true });
          format = 'mgr1-nohdr';
        }
      }
    }
  }
  if (ws === WORKSPACE_MGR) sortMgrPreviewRows_(rows);
  return { ok: true, workspace: ws, rows: rows, count: rows.length, format: format || 'unknown', counts: summarizePreviewRows_(rows, ws) };
}
