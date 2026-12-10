/**
 * 차기스 RACER 명예의 전당 서버 (Google Apps Script)
 * - 2D(거리 기록)와 3D(버틴 시간 기록) 두 게임을 하나의 웹앱으로 처리합니다.
 * - 시트: '명예의전당'(2D, 기존 그대로) / '명예의전당3D'(3D, 없으면 자동 생성)
 *
 * 요청 형식
 *   GET  ?action=top            → 2D TOP5  {ok:true, top:[{nick,score}...]}
 *   GET  ?action=top&game=3d    → 3D TOP5  {ok:true, game:'3d', top:[...]}
 *   POST {action:'submit', nick, score, secs}            → 2D 기록 등록
 *   POST {action:'submit', game:'3d', nick, score, secs} → 3D 기록 등록 (score = 0.1초 단위 정수)
 *
 * 교체 후 반드시 「배포 → 배포 관리 → 연필(수정) → 버전: 새 버전 → 배포」를 눌러야 반영됩니다.
 */
var SHEETS = { '2d': '명예의전당', '3d': '명예의전당3D' };
var TOP_N = 5;
var BAD = ['시발', '씨발', '시바', '씨바', 'ㅅㅂ', '병신', '븅신', 'ㅂㅅ', '개새', '새끼', '좆', '좇', '지랄', '존나', 'ㅈㄴ', '썅', '씹', '보지', '자지', 'ㅂㅈ', 'ㅈㅈ', '꼬추', '성기', '야동', '창녀', '걸레', '강간', '섹스', '섹', 'sex', 'porn', 'fuck', 'shit', 'bitch', 'dick', 'pussy', 'cock', 'rape', 'whore', 'slut', '니애미', '느금', '엿먹'];

function doGet(e) {
  var p = (e && e.parameter) || {};
  var game = p.game === '3d' ? '3d' : '2d';
  if (p.action === 'top') return out({ ok: true, game: game, top: top(game) });
  return out({ ok: true, msg: 'chagis racer rank server', games: Object.keys(SHEETS) });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var body = {};
    try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { return out({ ok: false, error: '잘못된 요청' }); }
    if (body.action !== 'submit') return out({ ok: false, error: '알 수 없는 요청' });
    var game = body.game === '3d' ? '3d' : '2d';

    // 닉네임 검사 (클라이언트와 동일 규칙)
    var nick = String(body.nick || '').replace(/\s+/g, '').replace(/[<>"'`&\\]/g, '').slice(0, 8);
    if (nick.length < 2) return out({ ok: false, error: '닉네임은 2~8자로 입력해 주세요.' });
    if (!/^[0-9A-Za-z가-힣ㄱ-ㅎ_.\-]+$/.test(nick)) return out({ ok: false, error: '한글·영문·숫자만 쓸 수 있어요.' });
    var low = nick.toLowerCase().replace(/[\s._\-]/g, '');
    for (var i = 0; i < BAD.length; i++) if (low.indexOf(BAD[i]) > -1) return out({ ok: false, error: '사용할 수 없는 닉네임이에요. 음란·비속어 닉네임은 삭제·제재 대상입니다.' });

    // 점수 검사
    var score = Math.round(Number(body.score)), secs = Number(body.secs);
    if (!isFinite(score) || !isFinite(secs) || score <= 0 || secs <= 0) return out({ ok: false, error: '기록 값이 올바르지 않아요.' });
    if (game === '3d') {
      // score = 버틴 시간 × 10 (0.1초 단위). 1초 ~ 2시간, secs와 일치해야 함
      if (score < 10 || score > 72000) return out({ ok: false, error: '기록 범위를 벗어났어요.' });
      if (Math.abs(score - secs * 10) > 5) return out({ ok: false, error: '기록 검증에 실패했어요.' });
    } else {
      // 2D: 거리(m). 게임 공식으로 계산한 '그 시간에 가능한 최대 기록'을 넘으면 거부
      //   기본 거리 = (260·t + 5·t²)/9 m  (속도 260+10t px/s, 9px = 1m) + 코인(+100m)·아슬아슬 회피(+20m) 보너스 상한 220m/s
      //   ※ 예전의 '평균 120 m/s' 고정 상한은 70초 넘게 버틴 정상 기록(≈8,000m 이상)을 모두 거절해 명예의 전당이 7,944m에서 멈춰 있었음
      if (secs > 3600 || score > 200000) return out({ ok: false, error: '기록 범위를 벗어났어요.' });
      if (score > maxScore2d(secs)) return out({ ok: false, error: '기록 검증에 실패했어요.' });
    }

    // 같은 닉네임 연타 방지 (3초)
    var cache = CacheService.getScriptCache(), key = 'sub:' + game + ':' + nick;
    if (cache.get(key)) return out({ ok: false, error: '잠시 후 다시 시도해 주세요.' });
    cache.put(key, '1', 3);

    lock.waitLock(10000);
    var sh = sheet(game);
    sh.appendRow([new Date(), nick, score, secs, (e && e.parameter && e.parameter.ua) || '']);
    SpreadsheetApp.flush();
    return out({ ok: true, game: game, top: top(game) });
  } catch (err) {
    return out({ ok: false, error: '서버 오류: ' + err });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

/* 2D에서 secs초 동안 낼 수 있는 최대 기록(m). 여유 15% + 보너스 220m/s + 500m */
function maxScore2d(secs) { return ((260 * secs + 5 * secs * secs) / 9) * 1.15 + 220 * secs + 500; }

/* ---------- 시트 ---------- */
function sheet(game) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), name = SHEETS[game], sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(['시각', '닉네임', game === '3d' ? '점수(0.1초)' : '점수(m)', '초', '비고']);
    sh.setFrozenRows(1);
  }
  return sh;
}
/* 헤더에서 닉네임/점수 열을 찾습니다 (기존 시트의 열 순서가 달라도 동작). 못 찾으면 B·C열 */
function columns(sh) {
  var nickCol = 1, scoreCol = 2, startRow = 2;
  if (sh.getLastRow() >= 1) {
    var head = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0];
    if (head[0] instanceof Date || typeof head[0] === 'number') startRow = 1;   // 헤더 없이 바로 데이터인 시트
    else for (var i = 0; i < head.length; i++) {
      var h = String(head[i] || '');
      if (/닉|nick|이름/i.test(h)) nickCol = i;
      else if (/점수|score|기록|거리|m\)/i.test(h)) scoreCol = i;
    }
  }
  return { nick: nickCol, score: scoreCol, start: startRow };
}
function top(game) {
  var sh = sheet(game), n = sh.getLastRow(), col = columns(sh);
  if (n < col.start) return [];
  var rows = sh.getRange(col.start, 1, n - col.start + 1, Math.max(col.nick, col.score) + 1).getValues(), list = [];
  for (var i = 0; i < rows.length; i++) {
    var nick = String(rows[i][col.nick] || ''), score = Number(rows[i][col.score]);
    if (nick && isFinite(score) && score > 0) list.push({ nick: nick, score: Math.round(score) });
  }
  list.sort(function (a, b) { return b.score - a.score; });
  return list.slice(0, TOP_N);          // 전체 기록 기준 TOP5 (같은 닉네임 중복 허용)
}
function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
