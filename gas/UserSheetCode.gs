/**
 * 오늘의 법문 제작기 - 내 구글 시트 저장용 (사찰 개인 시트 전용)
 *
 * 사용 방법
 *  1. 내 구글 스프레드시트에 붙여넣을 Apps Script 프로젝트를 만들고 이 파일 전체를 붙여넣습니다.
 *  2. 아래 ACCESS_TOKEN 에 나만 아는 긴 글자를 적습니다. (영문, 숫자 20자 이상 권장)
 *  3. [배포] > [새 배포] > 유형 [웹 앱], 실행 계정 [나], 액세스 권한 [모든 사용자]로 배포합니다.
 *  4. 나온 /exec 주소와 ACCESS_TOKEN 을 중앙 제작기의 [내 시트 설정]에 넣습니다.
 *
 * 저장되는 것은 글자 기록만입니다. 카드 이미지(PNG)와 녹음(MP3)은 저장하지 않습니다.
 */

var ACCESS_TOKEN = '';            // 여기에 내가 정한 긴 글자(토큰)를 적습니다. 비워 두면 토큰 확인을 하지 않습니다.
var SHEET_NAME = '법문기록';
var US_HEADERS = ['기록ID', '아이디', '사찰명', '법문날짜', '테마ID', '테마명', '글꼴', '글씨크기', '구절ID', '출처표기', '법문문구', '쉬운풀이', '오늘의실천', '문자3줄', '음성모드', '저장일시'];
var US_MAX = 300;

function doGet(e) {
  var req = (e && e.parameter) ? e.parameter : {};
  return us_handle_(req);
}

function doPost(e) {
  var req = {};
  try {
    if (e && e.postData && e.postData.contents) req = JSON.parse(e.postData.contents);
  } catch (err) {}
  if (!req || typeof req !== 'object') req = {};
  if (e && e.parameter) {
    var keys = Object.keys(e.parameter);
    for (var i = 0; i < keys.length; i++) if (req[keys[i]] === undefined) req[keys[i]] = e.parameter[keys[i]];
  }
  return us_handle_(req);
}

/** 편집기에서 한 번 실행해도 되고, 첫 저장 때 자동으로 만들어집니다. */
function setupUserSheet() {
  var sheet = us_getSheet_();
  return '내 시트가 준비되었습니다: ' + sheet.getParent().getName() + ' / ' + SHEET_NAME;
}

function us_handle_(req) {
  var out;
  try {
    var action = String(req.action || 'ping');
    if (ACCESS_TOKEN && String(req.token || '') !== String(ACCESS_TOKEN)) {
      return us_respond_({ ok: false, error: '접근 토큰이 올바르지 않습니다. [내 시트 설정]의 토큰을 확인해 주세요.' });
    }
    if (action === 'ping') {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      out = {
        ok: true, service: 'dharma-user-sheet', version: '1.0', tokenSet: !!ACCESS_TOKEN,
        spreadsheetName: ss ? ss.getName() : '', sheetName: SHEET_NAME, time: us_now_()
      };
    } else if (action === 'save') {
      out = us_save_(req.record || req, String(req.owner || ''));
    } else if (action === 'list') {
      out = us_list_(String(req.owner || ''));
    } else if (action === 'delete') {
      out = us_delete_(String(req.owner || ''), String(req.recordId || ''));
    } else {
      out = { ok: false, error: '알 수 없는 요청입니다: ' + action };
    }
  } catch (err) {
    out = { ok: false, error: '내 시트 처리 중 오류가 났습니다: ' + (err && err.message ? err.message : err) };
  }
  return us_respond_(out);
}

function us_respond_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function us_getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('이 스크립트가 스프레드시트에 연결되어 있지 않습니다.');
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, US_HEADERS.length).setValues([US_HEADERS])
      .setFontWeight('bold').setBackground('#8C4B5A').setFontColor('#FFFFFF').setHorizontalAlignment('center');
    try { sheet.setFrozenRows(1); } catch (err) {}
    try { sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).setNumberFormat('@'); } catch (err2) {}
    try {
      sheet.setColumnWidth(1, 170); sheet.setColumnWidth(2, 110); sheet.setColumnWidth(3, 130);
      sheet.setColumnWidth(11, 300); sheet.setColumnWidth(12, 320); sheet.setColumnWidth(13, 220); sheet.setColumnWidth(14, 320);
    } catch (err3) {}
  }
  return sheet;
}

function us_save_(record, owner) {
  var r = record || {};
  var userId = String(owner || r.owner || r.userId || '').trim().toLowerCase();
  if (!/^[a-z0-9_]{4,20}$/.test(userId)) return { ok: false, error: '아이디가 올바르지 않습니다.' };
  var verse = us_clean_(r.verse, 4000);
  if (!verse) return { ok: false, error: '법문 문구가 비어 있습니다.' };
  var date = String(r.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  var themeId = ['pink', 'ivory', 'jade', 'sky', 'white'].indexOf(String(r.themeId)) >= 0 ? String(r.themeId) : 'pink';
  var font = (r.font === 'sans') ? 'sans' : 'serif';
  var size = (r.size === 'large' || r.size === 'xlarge') ? r.size : 'normal';
  var audioMode = (r.audioMode === 'file' || r.audioMode === 'none') ? r.audioMode : 'tts';
  var now = us_now_();
  var recordId = 'US' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMddHHmmss') + '-' + Utilities.getUuid().slice(0, 8);
  var row = [
    recordId, userId, us_clean_(r.templeName, 40), date, themeId, us_clean_(r.themeName, 40), font, size,
    us_clean_(r.presetId, 40), us_clean_(r.source, 120), verse, us_clean_(r.explain, 6000), us_clean_(r.practice, 400),
    us_clean_(r.sms3, 2000), audioMode, now
  ];
  var sheet = us_getSheet_();
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, US_HEADERS.length).setNumberFormat('@').setValues([row]);
  return {
    ok: true, recordId: recordId, savedAt: now,
    record: {
      recordId: recordId, templeName: row[2], date: date, themeId: themeId, themeName: row[5], font: font, size: size,
      presetId: row[8], source: row[9], verse: verse, explain: row[11], practice: row[12], sms3: row[13], audioMode: audioMode, createdAt: now
    }
  };
}

function us_list_(owner) {
  var userId = String(owner || '').trim().toLowerCase();
  if (!userId) return { ok: false, error: '아이디가 필요합니다.' };
  var sheet = us_getSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return { ok: true, records: [], count: 0 };
  var vals = sheet.getRange(2, 1, last - 1, US_HEADERS.length).getValues();
  var list = [];
  for (var i = vals.length - 1; i >= 0; i--) {
    var row = vals[i];
    if (String(row[1] || '').trim().toLowerCase() !== userId) continue;
    list.push({
      recordId: String(row[0] || ''), templeName: String(row[2] || ''), date: us_date_(row[3]),
      themeId: String(row[4] || 'pink'), themeName: String(row[5] || ''), font: String(row[6] || 'serif'),
      size: String(row[7] || 'normal'), presetId: String(row[8] || ''), source: String(row[9] || ''),
      verse: String(row[10] || ''), explain: String(row[11] || ''), practice: String(row[12] || ''),
      sms3: String(row[13] || ''), audioMode: String(row[14] || 'tts'), createdAt: us_time_(row[15])
    });
  }
  list.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
  var total = list.length;
  if (list.length > US_MAX) list = list.slice(0, US_MAX);
  return { ok: true, records: list, count: list.length, total: total };
}

function us_delete_(owner, recordId) {
  var userId = String(owner || '').trim().toLowerCase();
  var rid = String(recordId || '');
  if (!userId || !rid) return { ok: false, error: '삭제할 기록 번호가 없습니다.' };
  var sheet = us_getSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return { ok: false, error: '기록을 찾을 수 없습니다.' };
  var ids = sheet.getRange(2, 1, last - 1, 2).getValues();
  for (var i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]) === rid && String(ids[i][1] || '').trim().toLowerCase() === userId) {
      sheet.deleteRow(i + 2);
      return { ok: true, message: '기록을 삭제했습니다.' };
    }
  }
  return { ok: false, error: '기록을 찾을 수 없습니다.' };
}

function us_clean_(v, max) {
  var s = String(v === null || v === undefined ? '' : v).replace(/\r\n?/g, '\n');
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (max && s.length > max) s = s.slice(0, max);
  return s;
}

function us_date_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd');
  var s = String(v).trim();
  var m = /^(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/.exec(s);
  if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return s.slice(0, 10);
}

function us_time_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
  return String(v).trim();
}

function us_now_() {
  return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm:ss');
}
