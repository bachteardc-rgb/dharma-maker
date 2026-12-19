/**
 * 오늘의 법문 제작기 - 중앙 관리(승인, 로그인, 기록, 보관) Apps Script
 *
 * 구성
 *  - 공개: 사용 신청(승인 대기), 로그인(승인된 계정만)
 *  - 승인된 사용자: 법문 기록 저장/불러오기/삭제, 내 기록 CSV, 내 구글 시트 직접 연결
 *  - 관리자(admin): 신청 승인/반려/사용 중지/비밀번호 초기화, 12개월 자동 보관 점검
 *
 * 시트는 setupAll() 이 자동으로 만듭니다.
 *  - 사용자계정, 법문기록, 설정, 보관_안내 (보관은 보관_연도 시트가 생김)
 *
 * 주의
 *  - 이름이 밑줄(_)로 끝나는 함수는 google.script.run 에서 부를 수 없는 내부 함수입니다.
 *  - setupAll / setupArchiveTrigger / archiveOldRecords / setAdminPassword 는
 *    편집기에서 실행하거나 시간 트리거로만 동작하도록 지킵니다.
 */

var TZ = 'Asia/Seoul';
var APP_VERSION = '1.0.0';

var SHEET_USERS = '사용자계정';
var SHEET_RECORDS = '법문기록';
var SHEET_SETTINGS = '설정';
var SHEET_GUIDE = '보관_안내';
var ARCHIVE_PREFIX = '보관_';

var HEADERS_USERS = ['아이디', '사찰명', '신청자명', '연락처', '비밀번호해시', '비밀번호솔트', '상태', '권한', '신청일시', '처리일시', '메모', '내시트주소', '내시트토큰', '승인일시', '최근로그인', '세션번호'];
var HEADERS_RECORDS = ['기록ID', '아이디', '사찰명', '법문날짜', '테마ID', '테마명', '글꼴', '글씨크기', '구절ID', '출처표기', '법문문구', '쉬운풀이', '오늘의실천', '문자3줄', '음성모드', '카드파일링크', '카드파일ID', '음성파일링크', '음성파일ID', '저장일시'];
var HEADERS_ARCHIVE = HEADERS_RECORDS.concat(['보관일시']);
var HEADERS_SETTINGS = ['항목', '값', '설명'];

// 사용자계정 열 번호 (1부터 시작)
var UC = { userId: 1, temple: 2, applicant: 3, phone: 4, hash: 5, salt: 6, status: 7, role: 8, createdAt: 9, updatedAt: 10, memo: 11, sheetUrl: 12, sheetToken: 13, approvedAt: 14, lastLogin: 15, epoch: 16 };
// 법문기록 열 번호 (1부터 시작)
var RC = { recordId: 1, userId: 2, temple: 3, date: 4, themeId: 5, themeName: 6, font: 7, size: 8, presetId: 9, source: 10, verse: 11, explain: 12, practice: 13, sms3: 14, audioMode: 15, cardUrl: 16, cardId: 17, audioUrl: 18, audioId: 19, createdAt: 20 };

var STATUS_PENDING = '승인 대기';
var STATUS_APPROVED = '승인';
var STATUS_REJECTED = '반려';
var STATUS_STOPPED = '중지';

var ROLE_USER = 'user';
var ROLE_ADMIN = 'admin';

var DEFAULT_ADMIN_ID = 'admin';
var DEFAULT_ADMIN_PASSWORD = 'admin1234';
var DEFAULT_DRIVE_FOLDER = '오늘의 법문 보관함';
var DEFAULT_ARCHIVE_MONTHS = 12;

var CACHE_PREFIX = 'dm1_';
var CACHE_USERS = CACHE_PREFIX + 'users';
var CACHE_CONFIG = CACHE_PREFIX + 'config';
var SESSION_SECONDS = 21600; // 6시간
var CACHE_TTL = 300;         // 5분

var MAX_RECORDS_RETURN = 300;
var MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

/* ============================================================
   1. 웹 앱 진입점
   ============================================================ */

function doGet(e) {
  // 화면은 Vercel에 따로 배포하고, 이 주소(/exec)는 서버(API)로 씁니다.
  // 이 프로젝트에 index HTML 파일을 함께 넣었다면 예전처럼 그 화면을 보여 줍니다.
  try {
    var out = HtmlService.createHtmlOutputFromFile('index');
    out.setTitle('오늘의 법문 제작기');
    try {
      out.addMetaTag('viewport', 'width=device-width, initial-scale=1');
    } catch (err) {}
    return out;
  } catch (e1) {
    return jsonOut_({ ok: true, service: '오늘의 법문 제작기 서버', message: '이 주소는 화면이 아니라 서버(API) 주소입니다. 화면은 Vercel에 배포한 주소에서 열어 주세요.' });
  }
}

/** 공개 화면에서 서버 연결 상태를 확인할 때 쓴다. 개인 정보는 돌려주지 않는다. */
function getPublicInfo() {
  try {
    getSpreadsheet_();
    return { ok: true, appTitle: '오늘의 법문 제작기', version: APP_VERSION, serverTime: nowStr_() };
  } catch (e) {
    return { ok: false, needsSetup: true, error: '설치가 아직 끝나지 않았습니다. 관리자가 Apps Script 편집기에서 setupAll을 실행한 뒤 다시 시도해 주세요.' };
  }
}

/* ============================================================
   2. 편집기에서 실행하는 설치 함수 (소유자 또는 트리거만 실행 가능)
   ============================================================ */

function setupAll() {
  if (!isOwnerSession_()) return '관리자(소유자) 계정으로 편집기에서 실행해 주세요.';
  return runSetupAll_();
}

function setupArchiveTrigger() {
  if (!isOwnerSession_()) return '관리자(소유자) 계정으로 편집기에서 실행해 주세요.';
  var info = installArchiveTrigger_();
  Logger.log(info.message);
  return info.message;
}

function removeArchiveTrigger() {
  if (!isOwnerSession_()) return '관리자(소유자) 계정으로 편집기에서 실행해 주세요.';
  var n = removeArchiveTriggerInternal_();
  return '자동 보관 트리거 ' + n + '개를 없앴습니다.';
}

function archiveOldRecords(e) {
  if (!isTrustedArchiveCall_(e)) {
    return { ok: false, error: '보관 작업은 관리자 화면 버튼, 편집기 실행, 또는 자동 보관 트리거로만 실행할 수 있습니다.' };
  }
  var res = performArchive_();
  try { Logger.log(JSON.stringify(res)); } catch (err) {}
  return res;
}

function setAdminPassword(newPassword) {
  if (!isOwnerSession_()) return '관리자(소유자) 계정으로 편집기에서 실행해 주세요.';
  var pw = String(newPassword || '');
  if (!pw) {
    try { pw = String(PropertiesService.getScriptProperties().getProperty('NEW_ADMIN_PASSWORD') || ''); } catch (e0) {}
  }
  if (pw.length < 6 || pw.length > 60) {
    return '새 비밀번호가 없습니다. 프로젝트 설정의 스크립트 속성에 NEW_ADMIN_PASSWORD(새 비밀번호)를 추가한 뒤 다시 실행하거나, 배포 후 관리자 화면의 [관리자 비밀번호 바꾸기]를 이용해 주세요.';
  }
  var users = getUsers_();
  var admin = null;
  for (var i = 0; i < users.length; i++) {
    if (users[i].role === ROLE_ADMIN) { admin = users[i]; break; }
  }
  if (!admin) return '관리자 계정이 없습니다. setupAll을 먼저 실행해 주세요.';
  updatePasswordRow_(admin, pw);
  putSetting_('ADMIN_PASSWORD_CHANGED', 'Y');
  try { PropertiesService.getScriptProperties().deleteProperty('NEW_ADMIN_PASSWORD'); } catch (e1) {}
  return '관리자 비밀번호를 바꿨습니다.';
}

/** setupAll 실제 동작 */
function runSetupAll_() {
  var ss = getSpreadsheet_(true);
  var created = [];

  // 새 스프레드시트의 빈 기본 시트(Sheet1 / 시트1)가 있으면 법문기록으로 이름을 바꿔 재사용한다.
  var firstEmpty = null;
  try {
    var sh = ss.getSheets();
    if (sh.length === 1 && sh[0].getLastRow() === 0 && /^(Sheet1|시트1|Sheet)$/i.test(sh[0].getName())) firstEmpty = sh[0];
  } catch (e) {}

  var users = ss.getSheetByName(SHEET_USERS);
  if (!users) { users = ss.insertSheet(SHEET_USERS); created.push(SHEET_USERS); }

  var records = ss.getSheetByName(SHEET_RECORDS);
  if (!records) {
    if (firstEmpty && firstEmpty.getName() !== SHEET_USERS) { firstEmpty.setName(SHEET_RECORDS); records = firstEmpty; }
    else { records = ss.insertSheet(SHEET_RECORDS); }
    created.push(SHEET_RECORDS);
  }
  var settings = ss.getSheetByName(SHEET_SETTINGS);
  if (!settings) { settings = ss.insertSheet(SHEET_SETTINGS); created.push(SHEET_SETTINGS); }
  var guide = ss.getSheetByName(SHEET_GUIDE);
  if (!guide) { guide = ss.insertSheet(SHEET_GUIDE); created.push(SHEET_GUIDE); }

  setupTableSheet_(users, HEADERS_USERS, [130, 150, 100, 130, 0, 0, 90, 70, 150, 150, 220, 260, 160, 150, 150, 70], [11]);
  setupTableSheet_(records, HEADERS_RECORDS, [170, 110, 130, 100, 80, 110, 60, 70, 80, 160, 300, 320, 220, 320, 90, 240, 170, 240, 170, 150], [10, 11, 12, 13, 14]);

  // 설정 시트
  if (settings.getLastRow() === 0) {
    settings.getRange(1, 1, 1, 3).setNumberFormat('@').setValues([HEADERS_SETTINGS]);
  }
  try {
    settings.getRange(1, 1, 1, 3).setValues([HEADERS_SETTINGS]).setFontWeight('bold').setBackground('#8C4B5A').setFontColor('#FFFFFF');
    settings.setFrozenRows(1);
    settings.setColumnWidth(1, 220); settings.setColumnWidth(2, 260); settings.setColumnWidth(3, 320);
  } catch (e2) {}

  var cfg = readSettingsMap_();
  ensureSetting_(settings, cfg, 'DRIVE_FOLDER_NAME', DEFAULT_DRIVE_FOLDER, '카드 이미지와 녹음 파일을 함께 보관할 때 쓰는 내 드라이브 폴더 이름');
  ensureSetting_(settings, cfg, 'ARCHIVE_MONTHS', String(DEFAULT_ARCHIVE_MONTHS), '몇 개월이 지난 법문 기록을 보관 시트로 옮길지 정하는 기준 (기본 12개월)');
  ensureSetting_(settings, cfg, 'APP_VERSION', APP_VERSION, '설치된 배포본 버전');
  try {
    settings.getRange(1, 1, settings.getMaxRows(), settings.getMaxColumns()).setNumberFormat('@');
  } catch (e3) {}

  // 관리자 계정
  var adminUsers = getUsersFresh_();
  var hasAdmin = false;
  for (var i = 0; i < adminUsers.length; i++) if (adminUsers[i].role === ROLE_ADMIN) hasAdmin = true;
  var adminNote = '';
  var adminChanged = 'N';
  if (!hasAdmin) {
    var props = PropertiesService.getScriptProperties();
    var initialPw = props.getProperty('ADMIN_INITIAL_PASSWORD');
    if (!initialPw) initialPw = DEFAULT_ADMIN_PASSWORD;
    adminChanged = (initialPw !== DEFAULT_ADMIN_PASSWORD) ? 'Y' : 'N';
    var salt = generateSalt_();
    var hash = hashPassword_(initialPw, salt);
    var now = nowStr_();
    var row = [DEFAULT_ADMIN_ID, '관리자', '관리자', '', hash, salt, STATUS_APPROVED, ROLE_ADMIN, now, now, '기본 관리자 계정', '', '', now, '', 1];
    users.getRange(users.getLastRow() + 1, 1, 1, HEADERS_USERS.length).setNumberFormat('@').setValues([row]);
    ensureSetting_(settings, cfg, 'ADMIN_PASSWORD_CHANGED', adminChanged, '관리자 비밀번호를 바꿨는지 표시 (Y면 바뀜)');
    adminNote = '관리자 계정(admin)을 만들었습니다.';
  } else if (!cfg.ADMIN_PASSWORD_CHANGED) {
    ensureSetting_(settings, cfg, 'ADMIN_PASSWORD_CHANGED', 'N', '관리자 비밀번호를 바꿨는지 표시 (Y면 바뀜)');
  }

  writeGuide_(guide, cfg.ARCHIVE_MONTHS || String(DEFAULT_ARCHIVE_MONTHS));

  invalidateUsers_();
  invalidateConfig_();

  var url = '';
  try { url = ss.getUrl(); } catch (e4) {}
  var summary = '설치 완료. 시트: 사용자계정, 법문기록, 설정, 보관_안내. 새로 만든 시트: ' + (created.length ? created.join(', ') : '없음(기존 시트 사용)') + '. '
    + (adminNote || '관리자 계정이 이미 있습니다.')
    + ' 기본 관리자 아이디는 admin이며, 처음 비밀번호는 배포_안내를 확인해 주세요.';
  Logger.log(summary);
  return summary + (url ? '\n시트 주소: ' + url : '');
}

function setupTableSheet_(sheet, headers, widths, wrapCols) {
  sheet.getRange(1, 1, 1, headers.length).setNumberFormat('@').setValues([headers])
    .setFontWeight('bold').setBackground('#8C4B5A').setFontColor('#FFFFFF').setVerticalAlignment('middle').setHorizontalAlignment('center');
  try { sheet.setFrozenRows(1); } catch (e) {}
  try {
    sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).setNumberFormat('@');
  } catch (e2) {}
  if (widths) {
    for (var c = 0; c < widths.length && c < headers.length; c++) {
      if (widths[c] > 0) { try { sheet.setColumnWidth(c + 1, widths[c]); } catch (e3) {} }
    }
  }
  if (wrapCols) {
    for (var i = 0; i < wrapCols.length; i++) {
      try { sheet.getRange(1, wrapCols[i], sheet.getMaxRows(), 1).setWrap(true); } catch (e4) {}
    }
  }
}

function ensureSetting_(sheet, cfgMap, key, value, note) {
  if (cfgMap && cfgMap[key] !== undefined && cfgMap[key] !== '') return;
  var last = sheet.getLastRow();
  if (last >= 2) {
    var keys = sheet.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < keys.length; i++) {
      if (String(keys[i][0]).trim() === key) return;
    }
  }
  sheet.getRange(last + 1, 1, 1, 3).setNumberFormat('@').setValues([[key, String(value), note || '']]);
  if (cfgMap) cfgMap[key] = String(value);
}

function readSettingsMap_() {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(SHEET_SETTINGS);
  var map = {};
  if (!sheet || sheet.getLastRow() < 2) return map;
  var vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  for (var i = 0; i < vals.length; i++) {
    var k = String(vals[i][0] || '').trim();
    if (k) map[k] = String(vals[i][1] == null ? '' : vals[i][1]);
  }
  return map;
}

function writeGuide_(sheet, months) {
  var lines = [
    ['오늘의 법문 제작기 - 12개월 자동 보관 안내', ''],
    ['', ''],
    ['1. 무엇을 하는 기능인가요', '법문기록 시트에서 법문 날짜가 오늘보다 ' + months + '개월 이전인 기록을 연도별 보관 시트(보관_연도)로 옮깁니다. 기록은 지워지지 않으며 보관 시트에 그대로 남습니다. 메인 법문기록 시트는 가볍게 유지됩니다.'],
    ['2. 자동 실행 켜기', 'Apps Script 편집기에서 setupArchiveTrigger 함수를 한 번 실행하거나, 관리자 화면의 [월 1회 자동 보관 켜기] 버튼을 누릅니다. 그러면 매월 1일 새벽 4시 무렵에 archiveOldRecords 함수가 자동으로 실행됩니다.'],
    ['3. 지금 바로 점검하기', '관리자 화면의 [지금 보관 점검] 버튼을 누르거나, Apps Script 편집기에서 archiveOldRecords 함수를 실행합니다.'],
    ['4. 기준', '보관 기준일: 실행한 날로부터 ' + months + '개월 전 날짜 (예: 2026-12-19 실행이면 2025-12-19 이전 기록). 보관 시트 이름: 보관_연도 (예: 보관_2025).'],
    ['5. 기준을 바꾸고 싶다면', '설정 시트의 ARCHIVE_MONTHS 값을 12 대신 원하는 개월 수로 바꿉니다.'],
    ['6. 주의', '보관 시트로 옮겨진 기록은 앱의 [내 기록] 목록에는 보이지 않습니다. 필요하면 구글 시트에서 직접 확인하세요.']
  ];
  sheet.clear();
  sheet.getRange(1, 1, lines.length, 2).setValues(lines);
  try {
    sheet.getRange(1, 1, sheet.getMaxRows(), 2).setNumberFormat('@');
    sheet.getRange(1, 1, 1, 2).setFontWeight('bold').setFontSize(14).setFontColor('#6E3644');
    sheet.getRange(3, 1, lines.length - 2, 1).setFontWeight('bold');
    sheet.getRange(1, 1, lines.length, 2).setWrap(true).setVerticalAlignment('top');
    sheet.setColumnWidth(1, 230);
    sheet.setColumnWidth(2, 680);
  } catch (e) {}
}

/* ============================================================
   3. 12개월 자동 보관
   ============================================================ */

function installArchiveTrigger_() {
  removeArchiveTriggerInternal_();
  ScriptApp.newTrigger('archiveOldRecords').timeBased().onMonthDay(1).atHour(4).nearMinute(10).create();
  return { ok: true, message: '매월 1일 새벽 4시 무렵에 12개월 지난 기록을 자동 보관하도록 설정했습니다.' };
}

function removeArchiveTriggerInternal_() {
  var ts = ScriptApp.getProjectTriggers();
  var n = 0;
  for (var i = 0; i < ts.length; i++) {
    try {
      if (ts[i].getHandlerFunction() === 'archiveOldRecords') { ScriptApp.deleteTrigger(ts[i]); n++; }
    } catch (e) {}
  }
  return n;
}

function getArchiveTriggerStatus_() {
  try {
    var ts = ScriptApp.getProjectTriggers();
    for (var i = 0; i < ts.length; i++) {
      try { if (ts[i].getHandlerFunction() === 'archiveOldRecords') return { on: true }; } catch (e) {}
    }
    return { on: false };
  } catch (e2) {
    return { on: false, error: String(e2 && e2.message ? e2.message : e2) };
  }
}

function isTrustedArchiveCall_(e) {
  // 1) 진짜 시간 트리거가 부른 경우: triggerUid가 실제 등록된 트리거의 고유번호와 같아야 한다.
  try {
    if (e && e.triggerUid) {
      var ts = ScriptApp.getProjectTriggers();
      for (var i = 0; i < ts.length; i++) {
        try {
          if (String(ts[i].getUniqueId()) === String(e.triggerUid) && ts[i].getHandlerFunction() === 'archiveOldRecords') return true;
        } catch (e1) {}
      }
      return false;
    }
  } catch (e2) {}
  // 2) 편집기에서 소유자 본인이 실행한 경우
  return isOwnerSession_();
}

function archiveCutoffStr_(months) {
  var now = new Date();
  var dt = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
  return Utilities.formatDate(dt, TZ, 'yyyy-MM-dd');
}

function ensureArchiveSheet_(sheet) {
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS_ARCHIVE.length).setValues([HEADERS_ARCHIVE])
      .setFontWeight('bold').setBackground('#8C4B5A').setFontColor('#FFFFFF');
    try { sheet.setFrozenRows(1); } catch (e) {}
  }
}

function performArchive_() {
  try {
    var cfg = getConfig_();
    var months = parseInt(cfg.ARCHIVE_MONTHS, 10);
    if (!(months > 0)) months = DEFAULT_ARCHIVE_MONTHS;
    var cutoff = archiveCutoffStr_(months);
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(SHEET_RECORDS);
    if (!sheet || sheet.getLastRow() < 2) {
      return { ok: true, moved: 0, cutoff: cutoff, kept: 0, years: {}, message: '보관할 기록이 없습니다. (기준일 ' + cutoff + ')' };
    }
    var last = sheet.getLastRow();
    var data = sheet.getRange(2, 1, last - 1, HEADERS_RECORDS.length).getValues();
    var keep = [];
    var old = [];
    for (var i = 0; i < data.length; i++) {
      var row = data[i];
      var joined = '';
      for (var j = 0; j < row.length; j++) joined += String(row[j] == null ? '' : row[j]);
      if (joined.trim() === '') continue;
      var d = cellDateStr_(row[RC.date - 1]);
      if (d && d < cutoff) old.push({ row: row, date: d });
      else keep.push(row);
    }
    if (!old.length) {
      return { ok: true, moved: 0, cutoff: cutoff, kept: keep.length, years: {}, message: '12개월이 지난 기록이 없어 옮길 내용이 없습니다. (기준일 ' + cutoff + ')' };
    }
    var byYear = {};
    for (var k = 0; k < old.length; k++) {
      var y = String(old[k].date).slice(0, 4);
      if (!/^\d{4}$/.test(y)) y = '기타';
      if (!byYear[y]) byYear[y] = [];
      byYear[y].push(old[k].row);
    }
    var now = nowStr_();
    var moved = 0;
    var years = {};
    var yearKeys = Object.keys(byYear);
    for (var yi = 0; yi < yearKeys.length; yi++) {
      var year = yearKeys[yi];
      var name = ARCHIVE_PREFIX + year;
      var asheet = ss.getSheetByName(name);
      if (!asheet) asheet = ss.insertSheet(name);
      ensureArchiveSheet_(asheet);
      var rows = byYear[year].map(function (r) { return r.concat([now]); });
      var start = Math.max(asheet.getLastRow(), 1) + 1;
      asheet.getRange(start, 1, rows.length, HEADERS_ARCHIVE.length).setNumberFormat('@').setValues(rows);
      years[year] = rows.length;
      moved += rows.length;
    }
    if (keep.length) {
      sheet.getRange(2, 1, keep.length, HEADERS_RECORDS.length).setValues(keep);
    }
    var toClear = (last - 1) - keep.length;
    if (toClear > 0) {
      sheet.getRange(2 + keep.length, 1, toClear, HEADERS_RECORDS.length).clearContent();
    }
    var parts = [];
    for (var yk = 0; yk < yearKeys.length; yk++) parts.push(ARCHIVE_PREFIX + yearKeys[yk] + ' 시트로 ' + years[yearKeys[yk]] + '건');
    return { ok: true, moved: moved, cutoff: cutoff, kept: keep.length, years: years, message: parts.join(', ') + ' 옮겼습니다. (기준일 ' + cutoff + ')' };
  } catch (e) {
    return { ok: false, error: '보관 처리 중 오류가 났습니다: ' + (e && e.message ? e.message : e) };
  }
}

/* ============================================================
   4. 공개 API: 사용 신청, 로그인, 내 계정
   ============================================================ */

function applyAccount(payload) {
  try {
    var p = payload || {};
    var templeName = String(p.templeName || '').trim().replace(/\s+/g, ' ');
    if (!templeName) return { ok: false, error: '사찰명을 입력해 주세요.', field: 'templeName' };
    if (templeName.length > 30) return { ok: false, error: '사찰명은 30자 이하로 적어 주세요.', field: 'templeName' };
    var applicantName = String(p.applicantName || '').trim().replace(/\s+/g, ' ');
    if (!applicantName) return { ok: false, error: '신청자명을 입력해 주세요.', field: 'applicantName' };
    if (applicantName.length > 20) return { ok: false, error: '신청자명은 20자 이하로 적어 주세요.', field: 'applicantName' };
    var phone = normalizePhone_(p.phone);
    if (!phone) return { ok: false, error: '연락처는 010 뒤 숫자 8자리로 입력해 주세요.', field: 'phone' };
    var userId = String(p.userId || '').trim().toLowerCase();
    if (!/^[a-z0-9_]{4,20}$/.test(userId)) return { ok: false, error: '희망 아이디는 영문 소문자, 숫자, 밑줄(_) 4~20자로 정해 주세요.', field: 'userId' };
    var password = String(p.password || '');
    if (password.length < 6 || password.length > 60) return { ok: false, error: '비밀번호는 6자 이상 60자 이하로 정해 주세요.', field: 'password' };
    var memo = String(p.memo || '').trim().slice(0, 200);

    var users = getUsers_();
    for (var i = 0; i < users.length; i++) {
      if (users[i].userId === userId) {
        return { ok: false, error: '이미 등록된 아이디입니다. 다른 아이디를 정하거나 관리자에게 문의해 주세요.', field: 'userId' };
      }
    }

    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(SHEET_USERS);
    if (!sheet) throw new Error('사용자계정 시트가 없습니다. 관리자가 setupAll을 실행해야 합니다.');
    var salt = generateSalt_();
    var hash = hashPassword_(password, salt);
    var now = nowStr_();
    var row = [userId, templeName, applicantName, phone, hash, salt, STATUS_PENDING, ROLE_USER, now, now, memo, '', '', '', '', 1];
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, HEADERS_USERS.length).setNumberFormat('@').setValues([row]);
    invalidateUsers_();
    return { ok: true, status: STATUS_PENDING, message: '사용 신청을 접수했습니다. 관리자 승인 후 로그인할 수 있습니다.' };
  } catch (e) {
    return { ok: false, error: '신청을 저장하지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function loginUser(userId, password) {
  try {
    var id = String(userId || '').trim().toLowerCase();
    var pw = String(password || '');
    if (!id || !pw) return { ok: false, error: '아이디와 비밀번호를 모두 입력해 주세요.' };

    var cache = CacheService.getScriptCache();
    var failKey = CACHE_PREFIX + 'fail_' + id;
    var fails = 0;
    try { var fr = cache.get(failKey); if (fr) fails = Number(fr) || 0; } catch (e1) {}
    if (fails >= 8) return { ok: false, error: '로그인 시도가 너무 많습니다. 10분 뒤에 다시 시도해 주세요.' };

    var u = findUser_(id);
    var hash = u ? hashPassword_(pw, u.passwordSalt) : '';
    if (!u || hash !== u.passwordHash) {
      try { cache.put(failKey, String(fails + 1), 600); } catch (e2) {}
      return { ok: false, error: '아이디 또는 비밀번호가 올바르지 않습니다.' };
    }
    if (u.status !== STATUS_APPROVED) {
      return { ok: false, error: statusMessage_(u.status), code: 'STATUS', status: u.status };
    }
    try { cache.remove(failKey); } catch (e3) {}

    var token = generateToken_();
    var session = { userId: u.userId, role: u.role, epoch: Number(u.sessionEpoch) || 1, createdAt: nowStr_() };
    cachePut_(CACHE_PREFIX + 'sess_' + token, session, SESSION_SECONDS);
    try {
      var ss = getSpreadsheet_();
      var sheet = ss.getSheetByName(SHEET_USERS);
      sheet.getRange(u.row, UC.lastLogin).setValue(nowStr_());
    } catch (e4) {}
    invalidateUsers_();
    return { ok: true, token: token, user: publicUser_(u) };
  } catch (e) {
    return { ok: false, error: '로그인 처리 중 오류가 났습니다: ' + (e && e.message ? e.message : e) };
  }
}

function logoutUser(token) {
  try {
    var t = String(token || '');
    if (t) cacheRemove_(CACHE_PREFIX + 'sess_' + t);
    return { ok: true };
  } catch (e) {
    return { ok: true };
  }
}

function getMyAccount(token) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    return { ok: true, user: publicUser_(r.user) };
  } catch (e) {
    return { ok: false, error: '계정 정보를 불러오지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function changeMyPassword(token, currentPassword, newPassword) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = r.user;
    var cur = String(currentPassword || '');
    var np = String(newPassword || '');
    if (hashPassword_(cur, u.passwordSalt) !== u.passwordHash) {
      return { ok: false, error: '현재 비밀번호가 올바르지 않습니다.', field: 'current' };
    }
    if (np.length < 6 || np.length > 60) {
      return { ok: false, error: '새 비밀번호는 6자 이상 60자 이하로 정해 주세요.', field: 'new' };
    }
    if (np === cur) return { ok: false, error: '현재 비밀번호와 다른 비밀번호로 정해 주세요.', field: 'new' };

    var newEpoch = updatePasswordRow_(u, np);
    if (u.role === ROLE_ADMIN) putSetting_('ADMIN_PASSWORD_CHANGED', 'Y');
    // 지금 쓰고 있는 세션은 이어서 쓸 수 있게 세션 번호만 올려 준다.
    var sess = cacheGet_(CACHE_PREFIX + 'sess_' + token);
    if (sess) { sess.epoch = newEpoch; cachePut_(CACHE_PREFIX + 'sess_' + token, sess, SESSION_SECONDS); }
    return { ok: true, message: '비밀번호를 바꿨습니다. 다른 기기에서는 다시 로그인해 주세요.' };
  } catch (e) {
    return { ok: false, error: '비밀번호를 바꾸지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

/* ============================================================
   5. 내 구글 시트 연결 (UserSheetCode.gs 웹앱으로 중계)
   ============================================================ */

function saveMySheetSettings(token, url, sheetToken) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = r.user;
    var raw = String(url || '').trim();
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(SHEET_USERS);
    if (!raw) {
      sheet.getRange(u.row, UC.sheetUrl).setValue('');
      sheet.getRange(u.row, UC.sheetToken).setValue('');
      invalidateUsers_();
      return { ok: true, userSheetUrl: '', userSheetTokenSet: false, message: '내 시트 주소를 지웠습니다. 이제 기본(중앙 시트)에 저장합니다.' };
    }
    var norm = normalizeExecUrl_(raw);
    if (!norm) {
      return { ok: false, error: '웹앱 주소 형식이 올바르지 않습니다. https://script.google.com/macros/s/.../exec 형태의 주소를 넣어 주세요.', field: 'url' };
    }
    var tok = String(sheetToken || '');
    var tokenSet = !!u.userSheetToken;
    if (tok !== '') {
      sheet.getRange(u.row, UC.sheetToken).setValue(tok.slice(0, 200));
      tokenSet = true;
    } else if (norm !== (u.userSheetUrl || '')) {
      // 주소가 바뀌었는데 새 토큰을 비워 두면 예전 시트의 토큰은 지운다.
      sheet.getRange(u.row, UC.sheetToken).setValue('');
      tokenSet = false;
    }
    sheet.getRange(u.row, UC.sheetUrl).setValue(norm);
    invalidateUsers_();
    return { ok: true, userSheetUrl: norm, userSheetTokenSet: tokenSet, message: '내 시트 주소를 저장했습니다. 이제 [제작기]의 [내 시트에 저장]을 쓸 수 있습니다.' };
  } catch (e) {
    return { ok: false, error: '내 시트 설정을 저장하지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function testMySheetConnection(token, url, sheetToken) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = r.user;
    var raw = String(url || '').trim();
    if (!raw) raw = u.userSheetUrl || '';
    var norm = normalizeExecUrl_(raw);
    if (!norm) return { ok: false, error: '먼저 내 시트 웹앱 주소(/exec)를 입력해 주세요.', field: 'url' };
    var tok = String(sheetToken || '');
    if (tok === '' && norm === (u.userSheetUrl || '')) tok = u.userSheetToken || '';
    var res = callUserSheet_(norm, { action: 'ping', token: tok });
    if (!res.ok) return { ok: false, error: res.error };
    var info = res.data || {};
    return {
      ok: true,
      info: {
        service: info.service || '', sheetName: info.sheetName || '', spreadsheetName: info.spreadsheetName || '',
        time: info.time || '', version: info.version || '', tokenSet: info.tokenSet === true
      },
      message: '연결되었습니다.'
    };
  } catch (e) {
    return { ok: false, error: '연결을 확인하지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function saveToMySheet(token, payload) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = r.user;
    if (!u.userSheetUrl) return { ok: false, error: '내 시트 주소가 아직 없습니다. [내 시트 설정]에서 먼저 연결해 주세요.' };
    var rec = sanitizeRecordPayload_(payload || {});
    if (!rec.verse) return { ok: false, error: '법문 문구를 먼저 입력해 주세요.', field: 'verse' };
    var res = callUserSheet_(u.userSheetUrl, { action: 'save', token: u.userSheetToken || '', owner: u.userId, record: rec });
    if (!res.ok) return { ok: false, error: res.error };
    var out = res.data && res.data.record ? res.data.record : null;
    var saved = out ? recordFromApi_(out) : null;
    if (saved) saved.templeName = u.templeName;
    return { ok: true, record: saved, message: '내 시트에 저장했습니다. (글자 기록만 저장되며 카드·음성 파일은 내려받아 보관하세요.)' };
  } catch (e) {
    return { ok: false, error: '내 시트에 저장하지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function listMySheetRecords(token) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = r.user;
    if (!u.userSheetUrl) return { ok: false, error: '내 시트 주소가 아직 없습니다. [내 시트 설정]에서 먼저 연결해 주세요.' };
    var res = callUserSheet_(u.userSheetUrl, { action: 'list', token: u.userSheetToken || '', owner: u.userId });
    if (!res.ok) return { ok: false, error: res.error };
    var raw = (res.data && res.data.records) || [];
    var list = [];
    for (var i = 0; i < raw.length; i++) {
      var rec = recordFromApi_(raw[i]);
      if (!rec.recordId) continue;
      rec.templeName = u.templeName;
      list.push(rec);
    }
    return { ok: true, records: list, count: list.length };
  } catch (e) {
    return { ok: false, error: '내 시트 기록을 불러오지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function deleteMySheetRecord(token, recordId) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = r.user;
    if (!u.userSheetUrl) return { ok: false, error: '내 시트 주소가 아직 없습니다.' };
    var res = callUserSheet_(u.userSheetUrl, { action: 'delete', token: u.userSheetToken || '', owner: u.userId, recordId: String(recordId || '') });
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, message: '내 시트에서 기록을 삭제했습니다.' };
  } catch (e) {
    return { ok: false, error: '내 시트 기록을 삭제하지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function callUserSheet_(url, payload) {
  try {
    var res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json; charset=utf-8',
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
      followRedirects: true
    });
    var code = res.getResponseCode();
    var text = res.getContentText();
    var data = null;
    try { data = JSON.parse(text); } catch (e1) {}
    if (!data || typeof data !== 'object') {
      if (code >= 400) return { ok: false, error: '내 시트 웹앱이 응답하지 않았습니다(HTTP ' + code + '). 웹앱 배포 상태와 액세스 권한을 확인해 주세요.' };
      return { ok: false, error: '내 시트 웹앱 응답을 알아볼 수 없습니다. 웹앱 주소가 /exec로 끝나는지, 배포 액세스 권한이 [모든 사용자]인지 확인해 주세요.' };
    }
    if (data.ok !== true) return { ok: false, error: data.error || '내 시트 웹앱이 요청을 거절했습니다.' };
    return { ok: true, data: data };
  } catch (e) {
    return { ok: false, error: '내 시트에 연결하지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

/* ============================================================
   6. 중앙 기록 저장/조회/삭제
   ============================================================ */

function saveRecord(token, payload) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = r.user;
    var p = payload || {};
    var rec = sanitizeRecordPayload_(p);
    if (!rec.verse) return { ok: false, error: '법문 문구를 먼저 입력해 주세요.', field: 'verse' };

    var recordId = generateRecordId_();
    var cardUrl = '';
    var cardId = '';
    var audioUrl = '';
    var audioId = '';
    var notes = [];

    if (p.storeFiles === true) {
      if (p.cardImageBase64) {
        var up1 = uploadDataUrlToDrive_(p.cardImageBase64, 'image/png', '법문카드_' + rec.date + '_' + safeFileName_(u.templeName) + '.png');
        if (up1.error) notes.push('카드 이미지: ' + up1.error);
        else { cardUrl = up1.url; cardId = up1.id; }
      }
      if (p.audioBase64) {
        var an = safeFileName_(String(p.audioName || '법문음성'));
        if (!/\.(mp3|m4a|wav|aac|ogg|flac|webm|mp4)$/i.test(an)) an += '.mp3';
        var up2 = uploadDataUrlToDrive_(p.audioBase64, p.audioMime || 'audio/mpeg', '법문음성_' + rec.date + '_' + safeFileName_(u.templeName) + '_' + an);
        if (up2.error) notes.push('음성 파일: ' + up2.error);
        else { audioUrl = up2.url; audioId = up2.id; }
      }
    }

    var now = nowStr_();
    var row = [recordId, u.userId, u.templeName, rec.date, rec.themeId, rec.themeName, rec.font, rec.size, rec.presetId, rec.source, rec.verse, rec.explain, rec.practice, rec.sms3, rec.audioMode, cardUrl, cardId, audioUrl, audioId, now];
    appendRecordRow_(row);

    var out = {
      recordId: recordId, templeName: u.templeName, date: rec.date, themeId: rec.themeId, themeName: rec.themeName,
      font: rec.font, size: rec.size, presetId: rec.presetId, source: rec.source, verse: rec.verse, explain: rec.explain,
      practice: rec.practice, sms3: rec.sms3, audioMode: rec.audioMode, cardUrl: cardUrl, cardId: cardId,
      audioUrl: audioUrl, audioId: audioId, createdAt: now
    };
    var msg = '기록을 저장했습니다.';
    if (cardId || audioId) msg += ' 카드·음성 파일은 드라이브 보관함에 함께 저장했습니다.';
    if (notes.length) msg += ' (' + notes.join(' / ') + ')';
    return { ok: true, record: out, message: msg, notes: notes };
  } catch (e) {
    return { ok: false, error: '기록을 저장하지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function listMyRecords(token) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var userId = r.user.userId;
    var rows = readAllRecordRows_();
    var mine = [];
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][RC.userId - 1]) !== userId) continue;
      mine.push(recordFromRow_(rows[i]));
    }
    mine.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
    var total = mine.length;
    if (mine.length > MAX_RECORDS_RETURN) mine = mine.slice(0, MAX_RECORDS_RETURN);
    return { ok: true, records: mine, count: mine.length, total: total, limited: total > mine.length };
  } catch (e) {
    return { ok: false, error: '기록을 불러오지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function deleteMyRecord(token, recordId) {
  try {
    var r = requireUser_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var rid = String(recordId || '');
    if (!rid) return { ok: false, error: '기록 번호가 없습니다.' };
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(SHEET_RECORDS);
    if (!sheet || sheet.getLastRow() < 2) return { ok: false, error: '기록을 찾을 수 없습니다.' };
    var last = sheet.getLastRow();
    var ids = sheet.getRange(2, 1, last - 1, 2).getValues();
    for (var i = ids.length - 1; i >= 0; i--) {
      if (String(ids[i][0]) === rid && String(ids[i][1]) === r.user.userId) {
        sheet.deleteRow(i + 2);
        return { ok: true, message: '기록을 삭제했습니다.' };
      }
    }
    return { ok: false, error: '기록을 찾을 수 없습니다. 이미 지워졌을 수 있습니다.' };
  } catch (e) {
    return { ok: false, error: '기록을 삭제하지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

/* ============================================================
   7. 관리자 API
   ============================================================ */

function adminGetDashboard(token) {
  try {
    var r = requireAdmin_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var users = getUsers_();
    var accounts = [];
    var summary = { total: 0, pending: 0, approved: 0, rejected: 0, stopped: 0 };
    for (var i = 0; i < users.length; i++) {
      var u = users[i];
      if (u.role === ROLE_ADMIN) continue;
      summary.total++;
      if (u.status === STATUS_PENDING) summary.pending++;
      else if (u.status === STATUS_APPROVED) summary.approved++;
      else if (u.status === STATUS_REJECTED) summary.rejected++;
      else if (u.status === STATUS_STOPPED) summary.stopped++;
      accounts.push({
        userId: u.userId, templeName: u.templeName, applicantName: u.applicantName, phone: u.phone,
        status: u.status, createdAt: u.createdAt, updatedAt: u.updatedAt, approvedAt: u.approvedAt,
        lastLoginAt: u.lastLoginAt, memo: u.memo, userSheetSet: !!u.userSheetUrl
      });
    }
    var order = {};
    order[STATUS_PENDING] = 0; order[STATUS_APPROVED] = 1; order[STATUS_STOPPED] = 2; order[STATUS_REJECTED] = 3;
    accounts.sort(function (a, b) {
      var d = (order[a.status] || 9) - (order[b.status] || 9);
      if (d !== 0) return d;
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });

    var cfg = getConfig_();
    var months = parseInt(cfg.ARCHIVE_MONTHS, 10);
    if (!(months > 0)) months = DEFAULT_ARCHIVE_MONTHS;
    var cutoff = archiveCutoffStr_(months);
    var rows = readAllRecordRows_();
    var oldCount = 0;
    for (var j = 0; j < rows.length; j++) {
      var d = cellDateStr_(rows[j][RC.date - 1]);
      if (d && d < cutoff) oldCount++;
    }
    var ss = getSpreadsheet_();
    var sheets = ss.getSheets();
    var arch = [];
    for (var s = 0; s < sheets.length; s++) {
      var nm = sheets[s].getName();
      if (/^보관_\d{4}$/.test(nm) || nm === ARCHIVE_PREFIX + '기타') {
        arch.push({ name: nm, rows: Math.max(sheets[s].getLastRow() - 1, 0) });
      }
    }
    var trig = getArchiveTriggerStatus_();
    return {
      ok: true,
      accounts: accounts,
      summary: summary,
      archive: {
        months: months, cutoff: cutoff, totalRecords: rows.length, oldCount: oldCount,
        archiveSheets: arch, triggerOn: trig.on, triggerError: trig.error || '',
        driveFolderName: cfg.DRIVE_FOLDER_NAME || DEFAULT_DRIVE_FOLDER
      },
      adminPasswordIsDefault: cfg.ADMIN_PASSWORD_CHANGED !== 'Y'
    };
  } catch (e) {
    return { ok: false, error: '관리 화면을 불러오지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

function adminApprove(token, userId) {
  try {
    var r = requireAdmin_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = findUser_(String(userId || '').trim().toLowerCase());
    if (!u || u.role === ROLE_ADMIN) return { ok: false, error: '계정을 찾을 수 없습니다.' };
    if (u.status === STATUS_APPROVED) return { ok: true, message: '이미 승인된 계정입니다.' };
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(SHEET_USERS);
    var now = nowStr_();
    sheet.getRange(u.row, UC.status).setValue(STATUS_APPROVED);
    sheet.getRange(u.row, UC.updatedAt).setValue(now);
    if (!u.approvedAt) sheet.getRange(u.row, UC.approvedAt).setValue(now);
    invalidateUsers_();
    return { ok: true, message: u.templeName + ' ' + u.applicantName + '님(' + u.userId + ')을 승인했습니다. 이제 로그인할 수 있습니다.' };
  } catch (e) {
    return { ok: false, error: '승인 처리 중 오류가 났습니다: ' + (e && e.message ? e.message : e) };
  }
}

function adminReject(token, userId) {
  try {
    var r = requireAdmin_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = findUser_(String(userId || '').trim().toLowerCase());
    if (!u || u.role === ROLE_ADMIN) return { ok: false, error: '계정을 찾을 수 없습니다.' };
    if (u.status !== STATUS_PENDING) return { ok: false, error: '승인 대기 상태의 신청만 반려할 수 있습니다.' };
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(SHEET_USERS);
    sheet.getRange(u.row, UC.status).setValue(STATUS_REJECTED);
    sheet.getRange(u.row, UC.updatedAt).setValue(nowStr_());
    invalidateUsers_();
    return { ok: true, message: u.templeName + ' ' + u.applicantName + '님(' + u.userId + ')의 신청을 반려했습니다.' };
  } catch (e) {
    return { ok: false, error: '반려 처리 중 오류가 났습니다: ' + (e && e.message ? e.message : e) };
  }
}

function adminSuspend(token, userId) {
  try {
    var r = requireAdmin_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = findUser_(String(userId || '').trim().toLowerCase());
    if (!u || u.role === ROLE_ADMIN) return { ok: false, error: '계정을 찾을 수 없습니다.' };
    if (u.status !== STATUS_APPROVED) return { ok: false, error: '승인된 계정만 사용을 중지할 수 있습니다.' };
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(SHEET_USERS);
    sheet.getRange(u.row, UC.status).setValue(STATUS_STOPPED);
    sheet.getRange(u.row, UC.updatedAt).setValue(nowStr_());
    sheet.getRange(u.row, UC.epoch).setValue((Number(u.sessionEpoch) || 1) + 1);
    invalidateUsers_();
    return { ok: true, message: u.templeName + ' ' + u.applicantName + '님(' + u.userId + ')의 사용을 중지했습니다. 이미 로그인한 기기에서도 바로 로그아웃됩니다.' };
  } catch (e) {
    return { ok: false, error: '사용 중지 처리 중 오류가 났습니다: ' + (e && e.message ? e.message : e) };
  }
}

function adminResetPassword(token, userId) {
  try {
    var r = requireAdmin_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var u = findUser_(String(userId || '').trim().toLowerCase());
    if (!u) return { ok: false, error: '계정을 찾을 수 없습니다.' };
    if (u.role === ROLE_ADMIN) return { ok: false, error: '관리자 비밀번호는 [관리자 비밀번호 바꾸기]에서 바꿔 주세요.' };
    var temp = generateTempPassword_();
    updatePasswordRow_(u, temp);
    return {
      ok: true, tempPassword: temp,
      message: u.templeName + ' ' + u.applicantName + '님(' + u.userId + ')의 비밀번호를 임시 비밀번호로 초기화했습니다. 이 값은 지금 한 번만 보입니다.'
    };
  } catch (e) {
    return { ok: false, error: '비밀번호 초기화 중 오류가 났습니다: ' + (e && e.message ? e.message : e) };
  }
}

function adminArchiveNow(token) {
  try {
    var r = requireAdmin_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    return performArchive_();
  } catch (e) {
    return { ok: false, error: '보관 점검 중 오류가 났습니다: ' + (e && e.message ? e.message : e) };
  }
}

function adminEnableArchiveTrigger(token) {
  try {
    var r = requireAdmin_(token);
    if (r.error) return { ok: false, error: r.error, code: r.code };
    var info = installArchiveTrigger_();
    return { ok: true, message: info.message };
  } catch (e) {
    return { ok: false, error: '자동 보관 트리거를 켜지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

/* ============================================================
   8. 세션, 계정, 비밀번호 내부 함수
   ============================================================ */

function statusMessage_(status) {
  if (status === STATUS_PENDING) return '관리자 승인을 기다리는 중입니다. 승인된 뒤에 로그인할 수 있습니다.';
  if (status === STATUS_REJECTED) return '사용 신청이 반려되었습니다. 관리자에게 문의해 주세요.';
  if (status === STATUS_STOPPED) return '사용이 중지된 계정입니다. 관리자에게 문의해 주세요.';
  if (status === STATUS_APPROVED) return '';
  return '사용할 수 없는 계정 상태입니다. 관리자에게 문의해 주세요.';
}

function requireUser_(token) {
  var t = String(token || '');
  if (!t) return { error: '로그인이 필요합니다. 다시 로그인해 주세요.', code: 'AUTH' };
  var s = cacheGet_(CACHE_PREFIX + 'sess_' + t);
  if (!s || !s.userId) return { error: '로그인이 만료되었습니다. 다시 로그인해 주세요.', code: 'AUTH' };
  var u = findUser_(s.userId);
  if (!u) return { error: '계정을 찾을 수 없습니다. 다시 로그인해 주세요.', code: 'AUTH' };
  if (u.status !== STATUS_APPROVED) return { error: statusMessage_(u.status), code: 'STATUS' };
  if ((Number(u.sessionEpoch) || 1) !== (Number(s.epoch) || 1)) {
    return { error: '비밀번호가 바뀌었거나 사용이 중지되어 로그인이 만료되었습니다. 다시 로그인해 주세요.', code: 'AUTH' };
  }
  cachePut_(CACHE_PREFIX + 'sess_' + t, s, SESSION_SECONDS);
  return { user: u, session: s };
}

function requireAdmin_(token) {
  var r = requireUser_(token);
  if (r.error) return r;
  if (r.user.role !== ROLE_ADMIN) return { error: '관리자만 사용할 수 있는 기능입니다.', code: 'FORBIDDEN' };
  return r;
}

function publicUser_(u) {
  return {
    userId: u.userId, role: u.role, templeName: u.templeName, applicantName: u.applicantName,
    phone: u.phone, status: u.status, userSheetUrl: u.userSheetUrl || '', userSheetTokenSet: !!u.userSheetToken
  };
}

function updatePasswordRow_(u, newPassword) {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(SHEET_USERS);
  var salt = generateSalt_();
  var hash = hashPassword_(newPassword, salt);
  var newEpoch = (Number(u.sessionEpoch) || 1) + 1;
  sheet.getRange(u.row, UC.hash).setValue(hash);
  sheet.getRange(u.row, UC.salt).setValue(salt);
  sheet.getRange(u.row, UC.epoch).setValue(newEpoch);
  sheet.getRange(u.row, UC.updatedAt).setValue(nowStr_());
  invalidateUsers_();
  return newEpoch;
}

function getUsersFresh_() {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(SHEET_USERS);
  var list = [];
  if (sheet && sheet.getLastRow() >= 2) {
    var vals = sheet.getRange(2, 1, sheet.getLastRow() - 1, HEADERS_USERS.length).getValues();
    for (var i = 0; i < vals.length; i++) {
      var u = userFromRow_(vals[i], i + 2);
      if (u.userId) list.push(u);
    }
  }
  return list;
}

function getUsers_() {
  var cached = cacheGet_(CACHE_USERS);
  if (cached && cached.list && cached.list.length !== undefined) return cached.list;
  var list = getUsersFresh_();
  cachePut_(CACHE_USERS, { list: list }, CACHE_TTL);
  return list;
}

function invalidateUsers_() { cacheRemove_(CACHE_USERS); }
function invalidateConfig_() { cacheRemove_(CACHE_CONFIG); }

function userFromRow_(r, rowNum) {
  return {
    row: rowNum,
    userId: String(r[UC.userId - 1] || '').trim(),
    templeName: String(r[UC.temple - 1] || '').trim(),
    applicantName: String(r[UC.applicant - 1] || '').trim(),
    phone: String(r[UC.phone - 1] || '').trim(),
    passwordHash: String(r[UC.hash - 1] || ''),
    passwordSalt: String(r[UC.salt - 1] || ''),
    status: String(r[UC.status - 1] || '').trim(),
    role: String(r[UC.role - 1] || '').trim() || ROLE_USER,
    createdAt: cellTimeStr_(r[UC.createdAt - 1]),
    updatedAt: cellTimeStr_(r[UC.updatedAt - 1]),
    memo: String(r[UC.memo - 1] || ''),
    userSheetUrl: String(r[UC.sheetUrl - 1] || '').trim(),
    userSheetToken: String(r[UC.sheetToken - 1] || ''),
    approvedAt: cellTimeStr_(r[UC.approvedAt - 1]),
    lastLoginAt: cellTimeStr_(r[UC.lastLogin - 1]),
    sessionEpoch: Number(r[UC.epoch - 1]) || 1
  };
}

function findUser_(userId) {
  var id = String(userId || '').trim().toLowerCase();
  var list = getUsers_();
  for (var i = 0; i < list.length; i++) {
    if (String(list[i].userId).toLowerCase() === id) return list[i];
  }
  return null;
}

/* ============================================================
   9. 기록 내부 함수
   ============================================================ */

function readAllRecordRows_() {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(SHEET_RECORDS);
  if (!sheet) return [];
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, HEADERS_RECORDS.length).getValues();
}

function appendRecordRow_(rowArr) {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(SHEET_RECORDS);
  if (!sheet) throw new Error('법문기록 시트가 없습니다. 관리자가 setupAll을 실행해야 합니다.');
  var row = sheet.getLastRow() + 1;
  sheet.getRange(row, 1, 1, HEADERS_RECORDS.length).setNumberFormat('@').setValues([rowArr]);
}

function recordFromRow_(row) {
  return {
    recordId: String(row[RC.recordId - 1] || ''),
    templeName: String(row[RC.temple - 1] || ''),
    date: cellDateStr_(row[RC.date - 1]),
    themeId: String(row[RC.themeId - 1] || 'pink'),
    themeName: String(row[RC.themeName - 1] || ''),
    font: String(row[RC.font - 1] || 'serif'),
    size: String(row[RC.size - 1] || 'normal'),
    presetId: String(row[RC.presetId - 1] || ''),
    source: String(row[RC.source - 1] || ''),
    verse: String(row[RC.verse - 1] || ''),
    explain: String(row[RC.explain - 1] || ''),
    practice: String(row[RC.practice - 1] || ''),
    sms3: String(row[RC.sms3 - 1] || ''),
    audioMode: String(row[RC.audioMode - 1] || 'tts'),
    cardUrl: String(row[RC.cardUrl - 1] || ''),
    cardId: String(row[RC.cardId - 1] || ''),
    audioUrl: String(row[RC.audioUrl - 1] || ''),
    audioId: String(row[RC.audioId - 1] || ''),
    createdAt: cellTimeStr_(row[RC.createdAt - 1])
  };
}

function recordFromApi_(o) {
  o = o || {};
  return {
    recordId: String(o.recordId || ''),
    templeName: String(o.templeName || ''),
    date: String(o.date || ''),
    themeId: String(o.themeId || 'pink'),
    themeName: String(o.themeName || ''),
    font: String(o.font || 'serif'),
    size: String(o.size || 'normal'),
    presetId: String(o.presetId || ''),
    source: String(o.source || ''),
    verse: String(o.verse || ''),
    explain: String(o.explain || ''),
    practice: String(o.practice || ''),
    sms3: String(o.sms3 || ''),
    audioMode: String(o.audioMode || 'tts'),
    cardUrl: '', cardId: '', audioUrl: '', audioId: '',
    createdAt: String(o.createdAt || o.savedAt || '')
  };
}

function sanitizeRecordPayload_(p) {
  p = p || {};
  var themeId = String(p.themeId || 'pink');
  if (['pink', 'ivory', 'jade', 'sky', 'white'].indexOf(themeId) < 0) themeId = 'pink';
  var font = (p.font === 'sans') ? 'sans' : 'serif';
  var size = (p.size === 'large' || p.size === 'xlarge') ? p.size : 'normal';
  var audioMode = (p.audioMode === 'file' || p.audioMode === 'none') ? p.audioMode : 'tts';
  var date = String(p.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  return {
    date: date,
    themeId: themeId,
    themeName: cleanText_(p.themeName, 40),
    font: font,
    size: size,
    presetId: cleanText_(p.presetId, 40),
    source: cleanText_(p.source, 120),
    verse: cleanText_(p.verse, 4000),
    explain: cleanText_(p.explain, 6000),
    practice: cleanText_(p.practice, 400),
    sms3: cleanText_(p.sms3, 2000),
    audioMode: audioMode
  };
}

/* ============================================================
   10. 드라이브 파일 보관 (선택)
   ============================================================ */

function getOrCreateDriveFolder_() {
  var cfg = getConfig_();
  var name = String(cfg.DRIVE_FOLDER_NAME || DEFAULT_DRIVE_FOLDER).trim() || DEFAULT_DRIVE_FOLDER;
  var key = CACHE_PREFIX + 'folder_' + name;
  var cached = cacheGet_(key);
  if (cached && cached.id) {
    try { return DriveApp.getFolderById(cached.id); } catch (e1) {}
  }
  var it = DriveApp.getFoldersByName(name);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(name);
  cachePut_(key, { id: folder.getId() }, 3600);
  return folder;
}

function uploadDataUrlToDrive_(dataUrl, defaultMime, fileName) {
  try {
    var s = String(dataUrl || '');
    var mime = defaultMime || 'application/octet-stream';
    var b64 = s;
    var m = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/.exec(s);
    if (m) {
      if (m[1]) mime = m[1];
      b64 = m[2];
    } else {
      b64 = s.replace(/^data:[^,]*,/, '');
    }
    if (b64.length > Math.ceil(MAX_UPLOAD_BYTES * 4 / 3) + 16) return { error: '파일이 8MB를 넘어 보관하지 않았습니다.' };
    var bytes = Utilities.base64Decode(b64);
    if (bytes.length > MAX_UPLOAD_BYTES) return { error: '파일이 8MB를 넘어 보관하지 않았습니다.' };
    var folder = getOrCreateDriveFolder_();
    var safeName = String(fileName || '법문파일').replace(/[\\\/:*?"<>|]/g, '_').slice(0, 120);
    var blob = Utilities.newBlob(bytes, mime, safeName);
    var file = folder.createFile(blob);
    return { id: file.getId(), url: file.getUrl(), name: safeName };
  } catch (e) {
    return { error: '드라이브에 저장하지 못했습니다: ' + (e && e.message ? e.message : e) };
  }
}

/* ============================================================
   11. 공통 유틸
   ============================================================ */

function getSpreadsheet_(createIfMissing) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SPREADSHEET_ID');
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (e1) {}
  }
  var active = null;
  try { active = SpreadsheetApp.getActiveSpreadsheet(); } catch (e2) {}
  if (active) {
    try { props.setProperty('SPREADSHEET_ID', active.getId()); } catch (e3) {}
    return active;
  }
  if (createIfMissing) {
    var ss = SpreadsheetApp.create('오늘의 법문 제작기 데이터');
    props.setProperty('SPREADSHEET_ID', ss.getId());
    return ss;
  }
  throw new Error('데이터 시트가 아직 준비되지 않았습니다. 관리자가 Apps Script 편집기에서 setupAll을 먼저 실행해야 합니다.');
}

function getConfig_() {
  var cached = cacheGet_(CACHE_CONFIG);
  if (cached && cached.DRIVE_FOLDER_NAME) return cached;
  var cfg = { DRIVE_FOLDER_NAME: DEFAULT_DRIVE_FOLDER, ARCHIVE_MONTHS: String(DEFAULT_ARCHIVE_MONTHS), ADMIN_PASSWORD_CHANGED: 'N' };
  try {
    var map = readSettingsMap_();
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) cfg[keys[i]] = map[keys[i]];
  } catch (e) {}
  cachePut_(CACHE_CONFIG, cfg, CACHE_TTL);
  return cfg;
}

function putSetting_(key, value) {
  try {
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(SHEET_SETTINGS);
    if (!sheet) { invalidateConfig_(); return; }
    var last = sheet.getLastRow();
    if (last >= 2) {
      var keys = sheet.getRange(2, 1, last - 1, 1).getValues();
      for (var i = 0; i < keys.length; i++) {
        if (String(keys[i][0]).trim() === key) {
          sheet.getRange(i + 2, 2).setValue(String(value));
          invalidateConfig_();
          return;
        }
      }
    }
    sheet.getRange(last + 1, 1, 1, 2).setNumberFormat('@').setValues([[key, String(value)]]);
  } catch (e) {}
  invalidateConfig_();
}

function cacheGet_(key) {
  try {
    var raw = CacheService.getScriptCache().get(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (e) { return null; }
}

function cachePut_(key, value, seconds) {
  try {
    var raw = JSON.stringify(value);
    if (raw.length > 95000) return false;
    CacheService.getScriptCache().put(key, raw, seconds || CACHE_TTL);
    return true;
  } catch (e) { return false; }
}

function cacheRemove_(key) {
  try { CacheService.getScriptCache().remove(key); } catch (e) {}
}

function hashPassword_(password, salt) {
  var raw = String(salt || '') + ':' + String(password || '');
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var v = bytes[i] & 0xff;
    if (v < 0) v += 256;
    hex += (v < 16 ? '0' : '') + v.toString(16);
  }
  return hex;
}

function generateSalt_() {
  return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
}

function generateToken_() {
  return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
}

function generateTempPassword_() {
  var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  var seed = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  var out = '';
  for (var i = 0; i < 10; i++) {
    var v = parseInt(seed.charAt(i) + seed.charAt(i + 10), 16);
    if (isNaN(v)) v = seed.charCodeAt(i);
    out += alphabet.charAt(v % alphabet.length);
  }
  return out;
}

function generateRecordId_() {
  return 'DH' + Utilities.formatDate(new Date(), TZ, 'yyyyMMddHHmmss') + '-' + Utilities.getUuid().slice(0, 8);
}

function nowStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
}

function cellDateStr_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    try { return Utilities.formatDate(v, TZ, 'yyyy-MM-dd'); } catch (e) { return ''; }
  }
  var s = String(v).trim();
  var m = /^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/.exec(s);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return s.slice(0, 10);
}

function cellTimeStr_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    try { return Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm:ss'); } catch (e) { return ''; }
  }
  return String(v).trim();
}

function normalizePhone_(input) {
  var d = String(input || '').replace(/[^0-9]/g, '');
  if (d.length !== 11 || d.slice(0, 3) !== '010') return null;
  var local = d.slice(3);
  if (/^0+$/.test(local)) return null;
  return '010-' + local.slice(0, 4) + '-' + local.slice(4);
}

function normalizeExecUrl_(url) {
  var u = String(url || '').trim();
  if (!u) return '';
  u = u.replace(/[?#].*$/, '').replace(/\/+$/, '');
  var ok = /^https:\/\/script\.google\.com\/(?:macros|a\/macros\/[^\/]+)\/s\/[A-Za-z0-9_-]+\/exec$/i.test(u);
  return ok ? u : null;
}

function cleanText_(v, max) {
  var s = String(v === null || v === undefined ? '' : v);
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = s.trim();
  if (max && s.length > max) s = s.slice(0, max);
  return s;
}

function safeFileName_(name) {
  return String(name || '').replace(/[\\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || '파일';
}

function isOwnerSession_() {
  try {
    var active = Session.getActiveUser().getEmail();
    var eff = Session.getEffectiveUser().getEmail();
    if (active && eff && String(active).toLowerCase() === String(eff).toLowerCase()) return true;
  } catch (e) {}
  return false;
}

/* ============================================================
   11. Vercel 화면용 JSON API 라우터 (doPost)
   ------------------------------------------------------------
   Vercel에 배포한 화면은 아래 형식의 JSON을 POST(text/plain)로 보냅니다.
     { "action": "함수이름", "args": [인자1, 인자2, ...] }
   응답은 { "ok": true, "data": ... } 또는 { "ok": false, "error": ... } 입니다.
   아래 화이트리스트(PUBLIC_API_)에 있는 공개 함수만 실행합니다.
   setupAll / setupArchiveTrigger / removeArchiveTrigger / archiveOldRecords / setAdminPassword
   같은 편집기·소유자 전용 함수는 절대 화이트리스트에 넣지 않습니다.
   ============================================================ */

var PUBLIC_API_ = {
  getPublicInfo: getPublicInfo,
  applyAccount: applyAccount,
  loginUser: loginUser,
  logoutUser: logoutUser,
  getMyAccount: getMyAccount,
  changeMyPassword: changeMyPassword,
  saveMySheetSettings: saveMySheetSettings,
  testMySheetConnection: testMySheetConnection,
  saveToMySheet: saveToMySheet,
  listMySheetRecords: listMySheetRecords,
  deleteMySheetRecord: deleteMySheetRecord,
  saveRecord: saveRecord,
  listMyRecords: listMyRecords,
  deleteMyRecord: deleteMyRecord,
  adminGetDashboard: adminGetDashboard,
  adminApprove: adminApprove,
  adminReject: adminReject,
  adminSuspend: adminSuspend,
  adminResetPassword: adminResetPassword,
  adminArchiveNow: adminArchiveNow,
  adminEnableArchiveTrigger: adminEnableArchiveTrigger
};

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) body = JSON.parse(e.postData.contents);
    if (!body || typeof body !== 'object') body = {};
    var action = String(body.action || '');
    if (!Object.prototype.hasOwnProperty.call(PUBLIC_API_, action)) {
      return jsonOut_({ ok: false, error: '허용되지 않은 요청입니다.', code: 'FORBIDDEN' });
    }
    var args = Object.prototype.toString.call(body.args) === '[object Array]' ? body.args : [];
    var result = PUBLIC_API_[action].apply(null, args);
    if (result && result.ok === true) {
      return jsonOut_({ ok: true, data: result });
    }
    var errOut = { ok: false, error: (result && (result.error || result.message)) ? String(result.error || result.message) : '요청을 처리하지 못했습니다.' };
    if (result && result.code) errOut.code = result.code;
    if (result && result.field) errOut.field = result.field;
    if (result && result.message) errOut.message = result.message;
    if (result && result.status) errOut.status = result.status;
    return jsonOut_(errOut);
  } catch (err) {
    return jsonOut_({ ok: false, error: '처리 중 오류가 났습니다: ' + (err && err.message ? err.message : err), code: 'ERROR' });
  }
}
