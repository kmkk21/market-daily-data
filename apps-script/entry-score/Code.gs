/**
 * 진입 점수 알림 (Google Apps Script)
 *
 * 몇 분마다 관심종목의 현재가를 한국투자증권(KIS) Open API에서 받아,
 * 저장소 kmkk21/market-daily-data 의 매일 분석(확정선·이동평균·RSI·일목·근거 점수)과 같은 기준으로
 * 0~100점의 "진입 점수"를 계산하고, 점수나 확정선을 넘나들 때만 내 Gmail로 알려 준다.
 *
 * - 시세 조회 주소만 쓴다. 주문·잔고·계좌 주소는 쓰지 않는다.
 * - 키는 코드에 적지 않는다. 프로젝트 설정 > 스크립트 속성에 직접 넣는다.
 *     KIS_APP_KEY, KIS_APP_SECRET   (필수, 한국투자증권에서 받은 앱키·앱시크릿)
 *     KIS_MODE                      (선택, "모의" 또는 "실전". 비우면 "모의")
 *     GITHUB_TOKEN                  (선택, 저장소가 비공개일 때만 필요한 읽기 전용 토큰)
 *     ALERT_EMAIL                   (선택, 비우면 이 스크립트 주인의 Gmail)
 *     GITHUB_DISPATCH_TOKEN         (선택, 매일 07:30 아침 데이터 실행용. DailyData.gs 참고)
 * - 처음 한 번 setup 을 실행하면 5분마다 도는 트리거가 생긴다.
 * - 웹 앱으로 배포하면 휴대폰에서 종목별 점수를 보고 종목을 넣고 뺄 수 있다 (WebApp.gs, Index.html).
 *   종목 목록은 스크립트 속성 WATCHLIST 에 저장되고, 비어 있으면 아래 CONFIG.WATCHLIST 를 쓴다.
 *
 * 참고용 분석이며 매매 추천이 아닙니다.
 */

// ───────── 설정 (여기만 고치면 됩니다) ─────────
var CONFIG = {
  REPO: 'kmkk21/market-daily-data', // 매일 분석이 쌓이는 저장소
  BRANCH: 'main',
  CHECK_MINUTES: 5,          // 몇 분마다 확인할지 (1, 5, 10, 15, 30 중 하나)
  HIGH: 70,                  // 이 점수 이상으로 올라가면 알림
  LOW: 30,                   // 이 점수 이하로 내려가면 알림
  REARM: 5,                  // 같은 알림을 다시 보내려면 이만큼 되돌아와야 함 (깜빡임 방지)
  LINE_BUFFER_PCT: 0.2,      // 확정선을 다시 넘었다고 볼 여유(%)
  MAX_ALERTS_PER_DAY: 8,     // 하루 최대 알림 메일 수 (모든 종목 합계)
  MAX_WATCHLIST: 10,         // 앱에서 넣을 수 있는 최대 종목 수 (모의투자 키는 호출이 느려서)
  DAILY_BARS: 300,           // 저장소 분석이 없는 종목에 쓸 일봉 수 (아침 분석과 같은 값이 나오는 데 충분)
  // 기본 관심종목 목록. 앱에서 종목을 넣거나 빼면 스크립트 속성 WATCHLIST 가 대신 쓰인다.
  //  market: 'KR'(국내, 09:00~15:30) 또는 'US'(미국 정규장, 뉴욕 09:30~16:00)
  //  code:   시세를 받을 종목코드 (국내 6자리, 미국 티커)
  //  excd:   미국 거래소 코드 (NAS 나스닥, NYS 뉴욕, AMS 아멕스)
  //  levels: 저장소의 매일 분석 이름 (history/analysis_<levels>.json, data/<levels>.csv)
  //          없으면 한국투자증권 일봉 300개로 아침 분석과 같은 엔진(Engine.gs)을 돌려 기준을 만든다
  //  proxy:  true 면 code 의 오늘 등락률을 levels 종목의 전날 종가에 곱해 추정 (지수처럼 직접 못 받는 종목)
  WATCHLIST: [
    { id: '418660', name: 'TIGER 미국나스닥100레버리지(합성)', market: 'KR', code: '418660', levels: '418660', tick: 1 },
    { id: 'NDX', name: '나스닥100 지수 (QQQ로 추정)', market: 'US', excd: 'NAS', code: 'QQQ', levels: 'NDX', proxy: true, tick: 0.01 },
  ],
};

var DISCLAIMER = '참고용 분석이며 매매 추천이 아닙니다.';
var TZ_KR = 'Asia/Seoul';
var TZ_US = 'America/New_York';

// ───────── 직접 실행하는 함수 ─────────

/** 처음 한 번 실행: 설정 확인, 트리거 만들기, 지금 점수를 메일로 보내기 */
function setup() {
  checkSettings_();
  stopAlerts();
  ScriptApp.newTrigger('runCheck').timeBased().everyMinutes(CONFIG.CHECK_MINUTES).create();
  var text = buildNowReport_();
  sendMail_('[진입 점수] 설치 완료', '앞으로 ' + CONFIG.CHECK_MINUTES + '분마다 장 시간에만 확인하고, 점수가 ' + CONFIG.HIGH +
    ' 이상이나 ' + CONFIG.LOW + ' 이하로 넘어가거나 확정선을 넘나들 때만 메일을 보내요.\n\n' + text);
  Logger.log(text);
}

/** 장 시간과 상관없이 지금 점수를 메일로 받기 */
function checkNow() {
  checkSettings_();
  var text = buildNowReport_();
  sendMail_('[진입 점수] 지금 점수', text);
  Logger.log(text);
}

/** 알림 끄기: 이 스크립트의 트리거를 모두 지운다 */
function stopAlerts() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runCheck') ScriptApp.deleteTrigger(t);
  });
}

/** 트리거가 몇 분마다 부르는 함수 */
function runCheck() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return; // 앞 실행이 아직 도는 중이면 건너뜀
  try {
    var now = new Date();
    var open = getWatchlist_().filter(function (w) { return isSessionOpen_(w.market, now); });
    if (!open.length) return; // 장 시간이 아니면 아무것도 안 함 (API 호출도 안 함)
    open.forEach(function (w) {
      try { checkOne_(w, now); }
      catch (e) { reportError_(w, e); }
    });
  } finally {
    lock.releaseLock();
  }
}

// ───────── 한 종목 확인 ─────────

function checkOne_(w, now) {
  var lv = getLevels_(w, now);
  var q = getQuote_(w);
  if (!q || !(q.price > 0)) return;
  if (q.volume === 0) return; // 거래가 없으면 휴장일로 보고 건너뜀
  var price = currentPrice_(w, q, lv);
  var s = computeScore(lv, price);
  saveSnapshot_(w, q, lv, price, s, now);
  var day = sessionDate_(w.market, now);
  var key = '_STATE_' + w.id;
  var props = PropertiesService.getScriptProperties();
  var st = JSON.parse(props.getProperty(key) || 'null');
  if (!st || st.day !== day || st.levelsDate !== lv.date) {
    // 새 거래일: 전날 종가 기준 상태로 시작해서, 시가에 바로 넘어간 경우도 알림이 가게 한다
    var base = computeScore(lv, lv.close);
    st = { day: day, levelsDate: lv.date, zone: zoneOf_(base.score, null), side: sideOf_(lv, lv.close, null), sent: [] };
  }
  var ev = detectEvents(st, s, lv, price);
  props.setProperty(key, JSON.stringify(st));
  if (!ev.length) return;
  if (!takeAlertSlot_()) return;
  var subject = '[진입 점수] ' + w.name + ' ' + s.score + '점 · ' + ev.map(function (e) { return e.short; }).join(', ');
  sendMail_(subject, alertBody_(w, q, lv, price, s, ev));
}

/** 이번 확인에서 새로 생긴 사건만 돌려준다. st 는 제자리에서 갱신된다. */
function detectEvents(st, s, lv, price) {
  var ev = [];
  var zone = zoneOf_(s.score, st.zone);
  if (zone !== st.zone) {
    if (zone === 'high' && st.sent.indexOf('high') < 0) { ev.push({ id: 'high', short: CONFIG.HIGH + '점 이상', text: '점수가 ' + CONFIG.HIGH + '점 이상으로 올라갔어요 (' + s.score + '점).' }); st.sent.push('high'); }
    if (zone === 'low' && st.sent.indexOf('low') < 0) { ev.push({ id: 'low', short: CONFIG.LOW + '점 이하', text: '점수가 ' + CONFIG.LOW + '점 이하로 내려갔어요 (' + s.score + '점).' }); st.sent.push('low'); }
    st.zone = zone;
  }
  var side = sideOf_(lv, price, st.side);
  if (side !== st.side) {
    if (side === 'above' && st.sent.indexOf('above') < 0) { ev.push({ id: 'above', short: '상승 확정선 위', text: '장중 가격이 상승 확정선 ' + fmt_(lv.bull, lv.tick) + ' 위로 올라섰어요. 확정은 종가로 판단해요.' }); st.sent.push('above'); }
    if (side === 'below' && st.sent.indexOf('below') < 0) { ev.push({ id: 'below', short: '하락 확정선 아래', text: '장중 가격이 하락 확정선 ' + fmt_(lv.bear, lv.tick) + ' 아래로 내려갔어요. 확정은 종가로 판단해요.' }); st.sent.push('below'); }
    st.side = side;
  }
  return ev;
}

function zoneOf_(score, prev) {
  if (prev === 'high') return score >= CONFIG.HIGH - CONFIG.REARM ? 'high' : score <= CONFIG.LOW ? 'low' : 'mid';
  if (prev === 'low') return score <= CONFIG.LOW + CONFIG.REARM ? 'low' : score >= CONFIG.HIGH ? 'high' : 'mid';
  return score >= CONFIG.HIGH ? 'high' : score <= CONFIG.LOW ? 'low' : 'mid';
}

function sideOf_(lv, price, prev) {
  var b = CONFIG.LINE_BUFFER_PCT / 100;
  if (prev === 'above' && price >= lv.bull * (1 - b)) return 'above';
  if (prev === 'below' && price <= lv.bear * (1 + b)) return 'below';
  return price > lv.bull ? 'above' : price < lv.bear ? 'below' : 'between';
}

// ───────── 점수 (규칙 고정, 0~100) ─────────
// 1) 확정선 위치 30점: 상승 확정선 위 30, 하락 확정선 아래 0, 사이면 아래선에서 얼마나 올라왔는지 비율만큼
// 2) 이동평균 25점: 20일선 위 8, 60일선 위 8, 200일선 위 9 (오늘 현재가를 넣어 다시 계산한 값)
// 3) 일목 구름 15점: 구름 위 15, 구름 안 7, 구름 아래 0 (전날 분석의 구름)
// 4) RSI14 15점: 55~70 15, 45~55 10, 30~45 5, 30 미만 8(과매도, 반등 여지), 70 이상 5(과매수, 추격 부담)
// 5) 일봉 근거 15점: 전날 분석의 근거 점수 중 상승 쪽 비율 (상승 ÷ (상승+하락))
// 점수는 근거의 개수를 묶은 것일 뿐 확률이 아니다.

function computeScore(lv, price) {
  var parts = [];
  var ma = function (n) {
    var c = lv.closes; if (c.length < n - 1) return null;
    var s = price; for (var i = c.length - (n - 1); i < c.length; i++) s += c[i];
    return s / n;
  };
  // 1 확정선
  var p1, w1;
  if (price > lv.bull) { p1 = 30; w1 = '상승 확정선 ' + fmt_(lv.bull, lv.tick) + ' 위'; }
  else if (price < lv.bear) { p1 = 0; w1 = '하락 확정선 ' + fmt_(lv.bear, lv.tick) + ' 아래'; }
  else {
    var r = lv.bull > lv.bear ? (price - lv.bear) / (lv.bull - lv.bear) : 0.5;
    p1 = Math.round(30 * r);
    var toBear = (1 - lv.bear / price) * 100, toBull = (lv.bull / price - 1) * 100;
    w1 = '확정선 사이, ' + (toBear < toBull ? '하락 확정선까지 ' + toBear.toFixed(1) + '%' : '상승 확정선까지 ' + toBull.toFixed(1) + '%');
  }
  parts.push({ name: '확정선 위치', got: p1, max: 30, why: w1 });
  // 2 이동평균
  var m20 = ma(20), m60 = ma(60), m200 = ma(200), p2 = 0, above = [];
  if (m20 != null && price > m20) { p2 += 8; above.push('20일'); }
  if (m60 != null && price > m60) { p2 += 8; above.push('60일'); }
  if (m200 != null && price > m200) { p2 += 9; above.push('200일'); }
  parts.push({ name: '이동평균', got: p2, max: 25, why: above.length === 3 ? '20·60·200일선 모두 위' : above.length ? above.join('·') + '선 위' : '20·60·200일선 모두 아래',
    values: { sma20: m20, sma60: m60, sma200: m200 } });
  // 3 일목 구름
  var p3, w3;
  if (lv.cloudTop == null) { p3 = 7; w3 = '구름 값 없음'; }
  else if (price > lv.cloudTop) { p3 = 15; w3 = '구름 위'; }
  else if (price < lv.cloudBottom) { p3 = 0; w3 = '구름 아래'; }
  else { p3 = 7; w3 = '구름 안'; }
  parts.push({ name: '일목 구름', got: p3, max: 15, why: w3 });
  // 4 RSI (전날까지의 와일더 평균에 오늘 현재가를 한 번 더 반영)
  var rsiNow = null, p4 = 10, w4 = 'RSI 값 없음';
  if (lv.rsiUp != null) {
    var d = price - lv.close;
    var u = (lv.rsiUp * 13 + Math.max(d, 0)) / 14, dn = (lv.rsiDn * 13 + Math.max(-d, 0)) / 14;
    rsiNow = dn === 0 ? 100 : 100 - 100 / (1 + u / dn);
    if (rsiNow >= 70) { p4 = 5; w4 = '과매수'; }
    else if (rsiNow >= 55) { p4 = 15; w4 = '힘이 위쪽'; }
    else if (rsiNow >= 45) { p4 = 10; w4 = '보통'; }
    else if (rsiNow >= 30) { p4 = 5; w4 = '힘이 아래쪽'; }
    else { p4 = 8; w4 = '과매도'; }
    w4 = 'RSI ' + rsiNow.toFixed(0) + ' (' + w4 + ')';
  }
  parts.push({ name: 'RSI', got: p4, max: 15, why: w4 });
  // 5 일봉 근거
  var tot = lv.scoreUp + lv.scoreDown;
  var p5 = tot ? Math.round(15 * lv.scoreUp / tot) : 8;
  parts.push({ name: '일봉 근거', got: p5, max: 15, why: '전날 분석 상승 ' + lv.scoreUp + ' · 하락 ' + lv.scoreDown + ' · 중립 ' + lv.scoreNeutral });

  var score = Math.max(0, Math.min(100, parts.reduce(function (a, x) { return a + x.got; }, 0)));
  var grade = score >= CONFIG.HIGH ? '진입 근거가 많은 편' : score > CONFIG.LOW ? '근거가 엇갈림' : '진입 근거가 적은 편';
  var reason = [w1, parts[1].why, w4].join(' · ');
  return { score: score, grade: grade, reason: reason, parts: parts, rsi: rsiNow };
}

// ───────── 매일 분석 불러오기 (하루 한 번, 저장해 두고 씀) ─────────

function getLevels_(w, now) {
  var props = PropertiesService.getScriptProperties();
  var key = levelsKey_(w);
  var cached = JSON.parse(props.getProperty(key) || 'null');
  if (cached && cached.fetchedAt >= lastRefreshBoundary_(now).getTime()) { if (w.tick) cached.tick = w.tick; return cached; }
  var lv;
  if (w.levels) { // 저장소의 매일 분석
    var hist = JSON.parse(githubRaw_('history/analysis_' + w.levels + '.json'));
    var csv = githubRaw_('data/' + w.levels + '.csv');
    lv = buildLevels(w.levels, hist, csv);
    lv.source = 'repo';
  } else { // 저장소에 분석이 없는 종목: 한국투자증권 일봉으로 같은 엔진을 돌린다
    lv = levelsFromBars(w, kisDailyBars_(w, now).bars);
  }
  lv.fetchedAt = now.getTime();
  props.setProperty(key, JSON.stringify(lv));
  if (w.tick) lv.tick = w.tick;
  return lv;
}

function levelsKey_(w) { return w.levels ? '_LEVELS_' + w.levels : '_LEVELS_KIS_' + w.market + '_' + w.code; }

/** 매일 07:30 KST 데이터 작업 뒤인 08:00 KST를 넘으면 새로 받는다 */
function lastRefreshBoundary_(now) {
  var ymd = Utilities.formatDate(now, TZ_KR, 'yyyy-MM-dd');
  var b = new Date(ymd + 'T08:00:00+09:00');
  if (now.getTime() < b.getTime()) b = new Date(b.getTime() - 86400000);
  return b;
}

/** 저장소의 분석 기록(JSON 배열)과 일봉 CSV로 장중 계산에 필요한 값만 추린다 */
function buildLevels(sym, hist, csvText) {
  if (!hist || !hist.length) throw new Error(sym + ' 분석 기록이 비어 있어요.');
  var row = hist[hist.length - 1];
  var lines = csvText.trim().split('\n'), head = lines[0].split(',');
  var di = head.indexOf('date'), ci = head.indexOf('close');
  var bars = [];
  for (var i = 1; i < lines.length; i++) {
    var c = lines[i].split(','), v = +c[ci];
    if (c[di] && isFinite(v) && v > 0 && c[di] <= row.date) bars.push({ date: c[di], close: v });
  }
  bars.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  var tick = row.close >= 1000 && Math.round(row.close) === row.close ? 1 : 0.01;
  return levelsFromRow_(sym, row, bars, tick);
}

/** 일봉(오래된 것부터, 끝난 날만)으로 매일 분석과 같은 엔진을 돌려 장중 계산 기준을 만든다 */
function levelsFromBars(w, bars) {
  var tick = w.tick || (w.market === 'KR' ? 1 : 0.01);
  var row = analyzeBarsRow(w.code, w.name || w.code, tick, bars);
  var lv = levelsFromRow_(w.code, row, bars.map(function (b) { return { date: b.date, close: b.c }; }), tick);
  lv.source = 'kis';
  lv.barCount = bars.length;
  return lv;
}

/** scripts/analyze.mjs 의 analyzeDay 와 같은 방법으로 그날의 분석 한 줄을 만든다 (장중 계산에 쓰는 값만) */
function analyzeBarsRow(sym, name, tick, bars) {
  if (bars.length < 120) throw new Error(sym + ' 일봉이 ' + bars.length + '개뿐이라 분석할 수 없어요 (120개 이상 필요). 상장한 지 얼마 안 된 종목은 아직 넣을 수 없어요.');
  var B = bars.map(function (b) { return [Date.parse(b.date + 'T00:00:00Z') / 1000, b.o, b.h, b.l, b.c, b.v || 0]; });
  var lastBar = B[B.length - 1];
  var F = CA_ENGINE.analyze({ symbol: sym, resolution: 'D', now: lastBar[0] + 86400 * 7, bars: B, status: 'closed', isLog: false, studies: [],
    info: { tick: tick, type: 'stock', desc: name, name: sym }, mine: [], shapes: 0, last: null, can: { success: true } }, null);
  var ic = F.ichimoku || {}, up = 0, dn = 0, neu = 0;
  F.score.rows.forEach(function (r) { if (r[1] === '🟢') up++; else if (r[1] === '🔴') dn++; else neu++; });
  return {
    date: F.chart.lastBar, close: F.chart.price, rsi14: F.momentum.rsi14,
    cloudTop: ic.cloudTop == null ? null : ic.cloudTop, cloudBottom: ic.cloudBottom == null ? null : ic.cloudBottom,
    bullConfirm: F.confirm.bull.price, bullConfirmKind: F.confirm.bull.kind, bearConfirm: F.confirm.bear.price, bearConfirmKind: F.confirm.bear.kind,
    scoreUp: up, scoreDown: dn, scoreNeutral: neu, verdict: null,
  };
}

function levelsFromRow_(sym, row, bars, tick) {
  var closes = bars.map(function (b) { return b.close; });
  // 와일더 RSI14의 마지막 평균 상승폭·하락폭
  var up = [], dn = [];
  for (var k = 1; k < closes.length; k++) { var d = closes[k] - closes[k - 1]; up.push(Math.max(d, 0)); dn.push(Math.max(-d, 0)); }
  var rmaLast = function (a, n) {
    if (a.length < n) return null;
    var e = 0; for (var j = 0; j < n; j++) e += a[j]; e /= n;
    for (var j2 = n; j2 < a.length; j2++) e = (a[j2] + e * (n - 1)) / n;
    return e;
  };
  return {
    sym: sym, date: row.date, close: row.close, tick: tick,
    bull: row.bullConfirm, bear: row.bearConfirm, bullKind: row.bullConfirmKind, bearKind: row.bearConfirmKind,
    cloudTop: row.cloudTop, cloudBottom: row.cloudBottom,
    scoreUp: row.scoreUp || 0, scoreDown: row.scoreDown || 0, scoreNeutral: row.scoreNeutral || 0,
    rsiDaily: row.rsi14, verdict: row.verdict,
    csvLastDate: bars.length ? bars[bars.length - 1].date : null,
    closes: closes.slice(-199),
    dates: bars.slice(-CHART_BARS).map(function (b) { return b.date; }),
    rsiUp: rmaLast(up, 14), rsiDn: rmaLast(dn, 14),
  };
}

function githubRaw_(path) {
  var token = (PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN') || '').trim();
  var url, headers = {};
  if (token) { // 비공개 저장소: 토큰으로 API를 통해 읽는다
    headers = { Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28', Authorization: 'Bearer ' + token };
    url = 'https://api.github.com/repos/' + CONFIG.REPO + '/contents/' + path + '?ref=' + encodeURIComponent(CONFIG.BRANCH);
  } else { // 공개 저장소: 토큰 없이 원본 파일 주소에서 읽는다 (API는 토큰 없으면 시간당 60번 제한)
    url = 'https://raw.githubusercontent.com/' + CONFIG.REPO + '/' + CONFIG.BRANCH + '/' + path;
  }
  var res = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true });
  var code = res.getResponseCode();
  if (code === 401 || code === 403 || code === 404) {
    throw new Error('저장소의 ' + path + ' 를 읽지 못했어요 (' + code + '). ' + (token
      ? 'GITHUB_TOKEN 이 맞는지, 이 저장소 읽기 권한이 있는지 확인해 주세요.'
      : '저장소가 공개인지 확인해 주세요. 비공개라면 스크립트 속성에 GITHUB_TOKEN 을 넣어야 해요.'));
  }
  if (code !== 200) throw new Error('저장소 읽기 실패 (' + code + '): ' + path);
  return res.getContentText('UTF-8');
}

// ───────── 한국투자증권 시세 ─────────

function kisMode_() {
  var m = (PropertiesService.getScriptProperties().getProperty('KIS_MODE') || '모의').trim();
  return /실전|real|prod/i.test(m) ? '실전' : '모의';
}

function kisBase_() {
  return kisMode_() === '실전' ? 'https://openapi.koreainvestment.com:9443' : 'https://openapivts.koreainvestment.com:29443';
}

/** 접근 토큰: 하루짜리라 저장해 두고 만료 30분 전까지 다시 쓴다 (발급은 1분에 1번만 가능) */
function kisToken_(forceNew) {
  var props = PropertiesService.getScriptProperties();
  var mode = kisMode_();
  var c = JSON.parse(props.getProperty('_KIS_TOKEN') || 'null');
  if (!forceNew && c && c.mode === mode && c.exp - Date.now() > 30 * 60 * 1000) return c.token;
  var last = +(props.getProperty('_KIS_TOKEN_TRIED') || 0);
  if (Date.now() - last < 65 * 1000) throw new Error('접근 토큰은 1분에 한 번만 받을 수 있어서, 다음 확인 때 다시 시도해요.');
  props.setProperty('_KIS_TOKEN_TRIED', String(Date.now()));
  var res = UrlFetchApp.fetch(kisBase_() + '/oauth2/tokenP', {
    method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true,
    payload: JSON.stringify({ grant_type: 'client_credentials', appkey: prop_('KIS_APP_KEY'), appsecret: prop_('KIS_APP_SECRET') }),
  });
  var j = safeJson_(res.getContentText('UTF-8'));
  if (res.getResponseCode() !== 200 || !j || !j.access_token) {
    throw new Error('한국투자증권 접근 토큰을 받지 못했어요 (' + res.getResponseCode() + ' ' + ((j && (j.error_description || j.msg1)) || '') + '). 앱키·앱시크릿과 KIS_MODE(모의/실전)가 맞는지 확인해 주세요.');
  }
  var exp = j.access_token_token_expired ? new Date(String(j.access_token_token_expired).replace(' ', 'T') + '+09:00').getTime()
    : Date.now() + (+j.expires_in || 86400) * 1000;
  props.setProperty('_KIS_TOKEN', JSON.stringify({ mode: mode, token: j.access_token, exp: exp }));
  return j.access_token;
}

// 한국투자증권 서버의 일시 오류(예: "호출 후처리(MCI전송) 오류")나 접속 실패는 잠깐 쉬고 다시 부른다.
// 서버가 오래 멈췄을 때 실행 시간을 다 쓰지 않게, 한 번 실행에서 모든 종목을 합쳐 이만큼만 다시 부른다.
var KIS_RETRY_LEFT = 4;

function kisRetryLater_(tries) {
  if (tries >= 2 || KIS_RETRY_LEFT <= 0) return false;
  KIS_RETRY_LEFT--;
  Utilities.sleep(1500 * (tries + 1));
  return true;
}

function kisGet_(path, trId, params, retried, tries) {
  tries = tries || 0;
  var qs = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  var opt = {
    method: 'get', muteHttpExceptions: true,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      authorization: 'Bearer ' + kisToken_(false),
      appkey: prop_('KIS_APP_KEY'), appsecret: prop_('KIS_APP_SECRET'),
      tr_id: trId, custtype: 'P',
    },
  };
  var res;
  try { res = UrlFetchApp.fetch(kisBase_() + path + '?' + qs, opt); }
  catch (e) {
    if (kisRetryLater_(tries)) return kisGet_(path, trId, params, retried, tries + 1);
    throw new Error('한국투자증권 서버에 접속하지 못했어요. 잠시 뒤 다시 확인해요. (' + String(e.message).split('http')[0].trim() + ')');
  }
  // 모의투자는 초당 호출 수가 적어서 호출 사이를 띄운다
  Utilities.sleep(kisMode_() === '실전' ? 150 : 1100);
  var j = safeJson_(res.getContentText('UTF-8')) || {};
  if (j.rt_cd === '0') return j;
  var msg = (j.msg_cd || res.getResponseCode()) + ' ' + (j.msg1 || '');
  if (!retried && /EGW00123|EGW00121|token|토큰/i.test(msg)) { // 토큰 만료 → 새로 받고 한 번 더
    PropertiesService.getScriptProperties().deleteProperty('_KIS_TOKEN');
    return kisGet_(path, trId, params, true, tries);
  }
  if (!retried && /EGW00201|초당/.test(msg)) { Utilities.sleep(1500); return kisGet_(path, trId, params, true, tries); }
  if (/후처리|MCI/i.test(msg) || res.getResponseCode() >= 500 && !j.msg_cd) {
    if (kisRetryLater_(tries)) return kisGet_(path, trId, params, retried, tries + 1);
    throw new Error('한국투자증권 서버가 잠깐 응답하지 못했어요. 잠시 뒤 다시 확인해요. (' + msg + ')');
  }
  throw new Error('시세 조회 실패: ' + msg);
}

/** 국내: 주식현재가 시세[v1_국내주식-008], 미국: 해외주식 현재체결가[v1_해외주식-009] */
function getQuote_(w) {
  if (w.market === 'KR') {
    var o = kisGet_('/uapi/domestic-stock/v1/quotations/inquire-price', 'FHKST01010100', { FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: w.code }).output || {};
    return { price: +o.stck_prpr, prevClose: +o.stck_sdpr, high: +o.stck_hgpr, low: +o.stck_lwpr, volume: num_(o.acml_vol) };
  }
  var u = kisGet_('/uapi/overseas-price/v1/quotations/price', 'HHDFS00000300', { AUTH: '', EXCD: w.excd || 'NAS', SYMB: w.code }).output || {};
  return { price: +u.last, prevClose: +u.base, volume: num_(u.tvol) };
}

/** proxy 종목은 받은 종목의 오늘 등락률을 분석 종목의 전날 종가에 곱한다 */
function currentPrice_(w, q, lv) {
  if (!w.proxy) return q.price;
  if (!(q.prevClose > 0)) throw new Error(w.code + ' 전일 종가를 받지 못해 추정할 수 없어요.');
  return lv.close * q.price / q.prevClose;
}

/**
 * 일봉 (오래된 것부터, 끝난 거래일만). 저장소 분석이 없는 종목에 쓴다.
 * 국내: 국내주식기간별시세[v1_국내주식-016] inquire-daily-itemchartprice (한 번에 100개)
 * 미국: 해외주식 기간별시세[v1_해외주식-010] dailyprice (한 번에 100개)
 */
function kisDailyBars_(w, now) {
  var want = CONFIG.DAILY_BARS, byDate = {}, name = null, calls = 0;
  var cursor = Utilities.formatDate(now, w.market === 'US' ? TZ_US : TZ_KR, 'yyyyMMdd');
  while (Object.keys(byDate).length < want && calls < Math.ceil(want / 100) + 1) {
    calls++;
    var rows;
    if (w.market === 'KR') {
      var j = kisGet_('/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice', 'FHKST03010100', {
        FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: w.code, FID_INPUT_DATE_1: ymdShift_(cursor, -200), FID_INPUT_DATE_2: cursor,
        FID_PERIOD_DIV_CODE: 'D', FID_ORG_ADJ_PRC: '0' });
      if (!name && j.output1 && j.output1.hts_kor_isnm) name = String(j.output1.hts_kor_isnm).trim();
      rows = (j.output2 || []).map(function (r) {
        return { d: r.stck_bsop_date, o: num_(r.stck_oprc), h: num_(r.stck_hgpr), l: num_(r.stck_lwpr), c: num_(r.stck_clpr), v: num_(r.acml_vol) };
      });
    } else {
      var u = kisGet_('/uapi/overseas-price/v1/quotations/dailyprice', 'HHDFS76240000', {
        AUTH: '', EXCD: w.excd || 'NAS', SYMB: w.code, GUBN: '0', BYMD: calls === 1 ? '' : cursor, MODP: '1' });
      rows = (u.output2 || []).map(function (r) {
        return { d: r.xymd, o: num_(r.open), h: num_(r.high), l: num_(r.low), c: num_(r.clos), v: num_(r.tvol) };
      });
    }
    rows = rows.filter(function (r) { return /^\d{8}$/.test(String(r.d)) && r.c > 0 && r.h > 0 && r.l > 0; });
    if (!rows.length) break;
    var oldest = null;
    rows.forEach(function (r) {
      var d = String(r.d);
      byDate[d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6)] = { o: r.o > 0 ? r.o : r.c, h: r.h, l: r.l, c: r.c, v: r.v || 0 };
      if (!oldest || d < oldest) oldest = d;
    });
    var next = ymdShift_(oldest, -1);
    if (next >= cursor) break;
    cursor = next;
    if (rows.length < 50) break; // 더 오래된 일봉이 없음 (상장 초기)
  }
  // 아직 끝나지 않은 오늘 봉은 뺀다 (장중 기준은 전날까지의 일봉)
  var cut = lastClosedSessionDate_(w.market, now);
  var bars = Object.keys(byDate).filter(function (d) { return d <= cut; }).sort().map(function (d) {
    var b = byDate[d]; return { date: d, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v };
  });
  return { bars: bars.slice(-want), name: name };
}

function ymdShift_(ymd, days) {
  var t = Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) + days * 86400000;
  var d = new Date(t);
  return String(d.getUTCFullYear()) + ('0' + (d.getUTCMonth() + 1)).slice(-2) + ('0' + d.getUTCDate()).slice(-2);
}

var CHART_BARS = 60; // 앱 미니 차트에 그릴 최근 일봉 수

/** 앱 미니 차트용: 최근 일봉 종가, 20·60일선, 확정선, 오늘 가격. 저장해 둔 기준(lv)으로만 만든다. */
function chartData_(lv, price) {
  var c = lv.closes || [], n = Math.min(CHART_BARS, c.length), from = c.length - n;
  var r = function (x) { return x == null || !isFinite(x) ? null : Math.round(x * 10000) / 10000; };
  var sma = function (k) {
    var out = [];
    for (var i = from; i < c.length; i++) {
      if (i < k - 1) { out.push(null); continue; }
      var s = 0; for (var j = i - k + 1; j <= i; j++) s += c[j];
      out.push(r(s / k));
    }
    return out;
  };
  var dates = lv.dates || [];
  return {
    closes: c.slice(from).map(r), sma20: sma(20), sma60: sma(60),
    firstDate: dates.length >= n ? dates[dates.length - n] : null, lastDate: dates.length ? dates[dates.length - 1] : lv.date,
    bull: r(lv.bull), bear: r(lv.bear), price: r(price),
  };
}

// ───────── 관심종목 목록 (앱에서 넣고 빼기) ─────────

function getWatchlist_() {
  var raw = PropertiesService.getScriptProperties().getProperty('WATCHLIST');
  if (raw) {
    var list = safeJson_(raw);
    if (Array.isArray(list)) return list.filter(function (w) { return w && w.id && w.code && (w.market === 'KR' || w.market === 'US'); });
  }
  return CONFIG.WATCHLIST.map(function (w) { return JSON.parse(JSON.stringify(w)); });
}

function saveWatchlist_(list) {
  PropertiesService.getScriptProperties().setProperty('WATCHLIST', JSON.stringify(list));
}

/** 앱에 보여 줄 마지막 계산 결과. 키나 설정 값은 넣지 않는다. */
function saveSnapshot_(w, q, lv, price, s, now) {
  var snap = {
    at: now.getTime(), score: s.score, grade: s.grade, reason: s.reason,
    parts: s.parts.map(function (p) { return { name: p.name, got: p.got, max: p.max, why: p.why }; }),
    price: price, priceText: fmt_(price, lv.tick), quoteCode: w.proxy ? w.code : null, quoteText: w.proxy ? fmt_(q.price, 0.01) : null,
    bull: lv.bull, bear: lv.bear, bullText: fmt_(lv.bull, lv.tick), bearText: fmt_(lv.bear, lv.tick),
    levelsDate: lv.date, source: lv.source || (w.levels ? 'repo' : 'kis'), open: isSessionOpen_(w.market, now),
  };
  PropertiesService.getScriptProperties().setProperty('_SNAP_' + w.id, JSON.stringify(snap));
  return snap;
}

// ───────── 시간 ─────────

function isSessionOpen_(market, now) {
  var tz = market === 'US' ? TZ_US : TZ_KR;
  var dow = +Utilities.formatDate(now, tz, 'u'); // 1=월 … 7=일
  var hm = +Utilities.formatDate(now, tz, 'HHmm');
  if (dow > 5) return false;
  return market === 'US' ? hm >= 930 && hm <= 1600 : hm >= 900 && hm <= 1530;
}

function sessionDate_(market, now) {
  return Utilities.formatDate(now, market === 'US' ? TZ_US : TZ_KR, 'yyyy-MM-dd');
}

/** 끝난 마지막 거래일(이 날짜까지의 일봉만 쓴다). 장이 끝나기 전이면 오늘은 빼고, 끝났으면 오늘까지. */
function lastClosedSessionDate_(market, now) {
  var tz = market === 'US' ? TZ_US : TZ_KR;
  var today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  var hm = +Utilities.formatDate(now, tz, 'HHmm');
  if (hm >= (market === 'US' ? 1600 : 1530)) return today;
  var y = ymdShift_(today.replace(/-/g, ''), -1);
  return y.slice(0, 4) + '-' + y.slice(4, 6) + '-' + y.slice(6);
}

// ───────── 메일 ─────────

function takeAlertSlot_() {
  var props = PropertiesService.getScriptProperties();
  var today = Utilities.formatDate(new Date(), TZ_KR, 'yyyy-MM-dd');
  var d = JSON.parse(props.getProperty('_ALERTS_DAY') || 'null');
  if (!d || d.day !== today) d = { day: today, count: 0 };
  if (d.count >= CONFIG.MAX_ALERTS_PER_DAY) return false;
  d.count++;
  props.setProperty('_ALERTS_DAY', JSON.stringify(d));
  return true;
}

function alertBody_(w, q, lv, price, s, ev) {
  var L = [];
  ev.forEach(function (e) { L.push('• ' + e.text); });
  L.push('');
  L.push(w.name + ' 진입 점수 ' + s.score + '점 (' + s.grade + ')');
  L.push(s.reason);
  L.push('');
  L.push(describe_(w, q, lv, price, s));
  L.push('');
  L.push(DISCLAIMER);
  return L.join('\n');
}

function describe_(w, q, lv, price, s) {
  var L = [];
  L.push('현재가: ' + fmt_(price, lv.tick) + (w.proxy ? ' (추정, ' + w.code + ' ' + fmt_(q.price, 0.01) + ' 기준)' : ''));
  L.push('상승 확정선 ' + fmt_(lv.bull, lv.tick) + ' · 하락 확정선 ' + fmt_(lv.bear, lv.tick) + ' (' + lv.date + ' 분석)');
  s.parts.forEach(function (p) { L.push('- ' + p.name + ' ' + p.got + '/' + p.max + ': ' + p.why); });
  if (lv.csvLastDate && lv.csvLastDate !== lv.date) L.push('※ 일봉은 ' + lv.csvLastDate + '까지 있지만 분석 기록은 ' + lv.date + '까지라 그 기준으로 계산했어요.');
  return L.join('\n');
}

function buildNowReport_() {
  var now = new Date(), out = [];
  getWatchlist_().forEach(function (w) {
    try {
      var lv = getLevels_(w, now), q = getQuote_(w), price = currentPrice_(w, q, lv), s = computeScore(lv, price);
      saveSnapshot_(w, q, lv, price, s, now);
      out.push(w.name + ': ' + s.score + '점 (' + s.grade + ')' + (isSessionOpen_(w.market, now) ? '' : ' · 장 시간이 아니라 마지막 가격 기준'));
      out.push(s.reason);
      out.push(describe_(w, q, lv, price, s));
    } catch (e) {
      out.push(w.name + ': 확인 실패 · ' + e.message);
    }
    out.push('');
  });
  out.push(DISCLAIMER);
  return out.join('\n');
}

/** 같은 문제는 하루 한 번만 메일로 알린다 */
function reportError_(w, e) {
  console.error(w.id + ': ' + e.message);
  var props = PropertiesService.getScriptProperties();
  var key = '_ERR_' + w.id, today = Utilities.formatDate(new Date(), TZ_KR, 'yyyy-MM-dd');
  if (props.getProperty(key) === today) return;
  props.setProperty(key, today);
  sendMail_('[진입 점수] ' + w.name + ' 확인 실패', '오늘 ' + w.name + ' 시세 확인이 실패했어요. 같은 문제는 오늘 다시 알리지 않아요.\n\n' + e.message + '\n\n' + DISCLAIMER);
}

function sendMail_(subject, body) {
  var to = (PropertiesService.getScriptProperties().getProperty('ALERT_EMAIL') || '').trim() || Session.getEffectiveUser().getEmail();
  MailApp.sendEmail({ to: to, subject: subject, body: body });
}

// ───────── 작은 도구 ─────────

function checkSettings_() {
  var miss = ['KIS_APP_KEY', 'KIS_APP_SECRET'].filter(function (k) {
    return !(PropertiesService.getScriptProperties().getProperty(k) || '').trim();
  });
  if (miss.length) throw new Error('스크립트 속성에 ' + miss.join(', ') + ' 가 없어요. 프로젝트 설정 > 스크립트 속성에서 추가해 주세요.');
}

function prop_(k) {
  var v = (PropertiesService.getScriptProperties().getProperty(k) || '').trim();
  if (!v) throw new Error('스크립트 속성 ' + k + ' 가 비어 있어요.');
  return v;
}

function num_(x) { var n = +String(x == null ? '' : x).replace(/,/g, ''); return isFinite(n) ? n : null; }
function safeJson_(t) { try { return JSON.parse(t); } catch (e) { return null; } }
function fmt_(p, tick) {
  if (p == null || !isFinite(p)) return '-';
  var d = tick < 1 ? 2 : 0, s = (+p).toFixed(d).split('.');
  s[0] = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return s.join('.');
}
