/**
 * 진입 점수 웹 앱 (휴대폰 홈 화면에 두고 쓰는 화면)
 *
 * 배포: 배포 > 새 배포 > 유형 "웹 앱", 실행 사용자 "나", 액세스 권한 "나만". (appsscript.json 의 webapp 설정과 같음)
 * 화면에는 점수와 근거만 보낸다. 한국투자증권 키, 토큰, 스크립트 속성 값은 화면으로 보내지 않는다.
 *
 * 참고용 분석이며 매매 추천이 아닙니다.
 */

// 바로가기 아이콘 (이 폴더의 icon-192.png). PR을 합친 뒤 브랜치를 지우면 main 주소로 바꾼다.
var APP_ICON_URL = 'https://raw.githubusercontent.com/kmkk21/market-daily-data/claude/project-thread-w12orn/apps-script/entry-score/icon-192.png';

function doGet() {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('진입 점수')
    .setFaviconUrl(APP_ICON_URL) // 홈 화면 바로가기 아이콘
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .addMetaTag('mobile-web-app-capable', 'yes')
    .addMetaTag('apple-mobile-web-app-capable', 'yes');
}

/** 화면이 부르는 함수: 종목별 점수. live 가 true 면 지금 시세로 다시 계산한다. */
function appScores(live) {
  return withLock_(function () { return scoresPayload_(!!live); });
}

/**
 * 화면이 부르는 함수: 종목 추가.
 * form = { market: 'KR' | 'NAS' | 'NYS' | 'AMS', code: '005930' 또는 'AAPL', name: '부르고 싶은 이름(선택)' }
 */
function appAddSymbol(form) {
  return withLock_(function () {
    var w = parseNewSymbol_(form || {});
    var list = getWatchlist_();
    if (list.some(function (x) { return x.id === w.id || (x.market === w.market && x.code === w.code && !x.proxy); })) {
      throw new Error(w.code + ' 는 이미 목록에 있어요.');
    }
    if (list.length >= CONFIG.MAX_WATCHLIST) {
      throw new Error('종목은 ' + CONFIG.MAX_WATCHLIST + '개까지 넣을 수 있어요. 하나를 빼고 다시 넣어 주세요.');
    }
    checkSettings_();
    var now = new Date();
    // 저장소에 매일 분석이 있으면 그걸 쓰고, 없으면 한국투자증권 일봉으로 같은 엔진을 돌린다
    if (repoHasAnalysis_(w.code)) {
      w.levels = w.code;
    } else {
      var got = kisDailyBars_(w, now);
      if (!got.bars.length) throw new Error(w.code + ' 일봉을 받지 못했어요. 종목코드와 시장이 맞는지 확인해 주세요.');
      if (!w.nameGiven && got.name) w.name = got.name;
      var lv = levelsFromBars(w, got.bars);
      lv.fetchedAt = now.getTime();
      PropertiesService.getScriptProperties().setProperty(levelsKey_(w), JSON.stringify(lv));
    }
    delete w.nameGiven;
    list.push(w);
    saveWatchlist_(list);
    var payload = scoresPayload_(false);
    payload.message = w.name + ' 를 넣었어요.';
    return payload;
  });
}

/** 화면이 부르는 함수: 종목 빼기 */
function appRemoveSymbol(id) {
  return withLock_(function () {
    var list = getWatchlist_(), gone = null;
    var rest = list.filter(function (w) { if (w.id === id) { gone = w; return false; } return true; });
    if (!gone) throw new Error('목록에 없는 종목이에요.');
    saveWatchlist_(rest);
    var props = PropertiesService.getScriptProperties();
    ['_STATE_', '_SNAP_', '_ERR_'].forEach(function (p) { props.deleteProperty(p + gone.id); });
    if (!gone.levels) props.deleteProperty(levelsKey_(gone));
    var payload = scoresPayload_(false);
    payload.message = gone.name + ' 를 뺐어요.';
    return payload;
  });
}

// ───────── 안쪽 도구 ─────────

function scoresPayload_(live) {
  var now = new Date(), props = PropertiesService.getScriptProperties();
  var fresh = (CONFIG.CHECK_MINUTES + 1) * 60 * 1000;
  var items = getWatchlist_().map(function (w) {
    var base = { id: w.id, name: w.name, code: w.code, market: w.market, marketText: marketText_(w), proxy: !!w.proxy,
      source: w.levels ? 'repo' : 'kis' };
    try {
      var snap = JSON.parse(props.getProperty('_SNAP_' + w.id) || 'null');
      var lv = null;
      if (live || !snap || now.getTime() - snap.at > fresh) {
        lv = getLevels_(w, now);
        var q = getQuote_(w), price = currentPrice_(w, q, lv), s = computeScore(lv, price);
        snap = saveSnapshot_(w, q, lv, price, s, now);
      }
      var chart = null;
      try { chart = chartData_(lv || getLevels_(w, now), snap.price); } catch (e2) { chart = null; } // 차트가 안 돼도 점수는 보여 준다
      return merge_(base, snap, {
        chart: chart,
        open: isSessionOpen_(w.market, now),
        sourceText: snap.source === 'repo' ? '아침 분석 기준 (' + snap.levelsDate + ' 일봉까지)'
          : '한국투자증권 일봉으로 아침 분석과 같은 규칙 계산 (' + snap.levelsDate + ' 일봉까지)',
      });
    } catch (e) {
      return merge_(base, { error: e.message });
    }
  });
  return {
    items: items, at: now.getTime(), high: CONFIG.HIGH, low: CONFIG.LOW, checkMinutes: CONFIG.CHECK_MINUTES,
    max: CONFIG.MAX_WATCHLIST, alertsOn: ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'runCheck'; }),
    disclaimer: DISCLAIMER,
  };
}

function parseNewSymbol_(form) {
  var mk = String(form.market || '').trim().toUpperCase();
  var code = String(form.code || '').trim().toUpperCase();
  var name = String(form.name || '').trim().slice(0, 30);
  var w;
  if (mk === 'KR') {
    if (!/^[0-9A-Z]{6}$/.test(code)) throw new Error('국내 종목코드는 6자리예요 (예: 005930).');
    w = { id: code, market: 'KR', code: code, tick: 1 };
  } else if (mk === 'NAS' || mk === 'NYS' || mk === 'AMS') {
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(code)) throw new Error('미국 종목은 티커로 넣어 주세요 (예: AAPL).');
    w = { id: code, market: 'US', excd: mk, code: code, tick: 0.01 };
  } else {
    throw new Error('시장을 골라 주세요.');
  }
  w.name = name || code;
  w.nameGiven = !!name;
  return w;
}

/** 저장소에 이 종목의 매일 분석과 일봉이 있는지 */
function repoHasAnalysis_(code) {
  if (!/^[0-9A-Z.\-]+$/.test(code)) return false;
  try { githubRaw_('history/analysis_' + code + '.json'); githubRaw_('data/' + code + '.csv'); return true; }
  catch (e) { return false; }
}

function marketText_(w) {
  if (w.market === 'KR') return '국내';
  return { NAS: '나스닥', NYS: '뉴욕', AMS: '아멕스' }[w.excd] || '미국';
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('다른 확인이 돌고 있어요. 잠시 뒤 다시 눌러 주세요.');
  try { return fn(); } finally { lock.releaseLock(); }
}

function merge_() {
  var o = {};
  for (var i = 0; i < arguments.length; i++) for (var k in arguments[i]) if (Object.prototype.hasOwnProperty.call(arguments[i], k)) o[k] = arguments[i][k];
  return o;
}
