/**
 * 아침 일봉 데이터 (매일 07:30 KST 무렵)
 *
 * GitHub 예약 실행(cron)은 몇 시간씩 늦거나 건너뛰는 일이 있어서, 구글 시간 트리거가 대신
 * 저장소의 daily-data 워크플로를 직접 실행시킨다 (workflow_dispatch). 데이터 받기·지표·분석 기록·커밋은
 * 지금처럼 GitHub Actions 가 한다. 직접 실행시키면 보통 몇 초 안에 시작해서 1분 안에 끝난다.
 *
 * - 스크립트 속성 GITHUB_DISPATCH_TOKEN 에 이 저장소만, Actions 읽기·쓰기 권한만 있는 토큰을 넣는다.
 *   (GITHUB_TOKEN 과는 다른 속성이다. 저장소 파일 읽기에는 쓰지 않는다.)
 * - 처음 한 번 setupDailyData 를 실행하면 매일 07:30 무렵 도는 트리거가 생긴다.
 *   (구글 시간 트리거는 정한 시각 앞뒤 15분 안에서 돈다. 08:10 아침 분석보다 앞선다.)
 * - 실행이 실패하면 한 번 더 시도하고, 그래도 안 되면 메일로 알려 준다. 성공하면 메일을 보내지 않는다.
 */

var DAILY = {
  WORKFLOW: 'daily.yml', // .github/workflows/daily.yml
  HOUR: 7,
  MINUTE: 30,
  WAIT_SECONDS: 150,     // 한 번 실행을 기다리는 최대 시간 (다시 시도까지 합쳐도 Apps Script 6분 한도 안)
  POLL_SECONDS: 15,
};

/** 처음 한 번 실행: 토큰 확인, 매일 07:30 트리거 만들기, 지금 한 번 실행해 보기 */
function setupDailyData() {
  dispatchToken_();
  stopDailyData();
  ScriptApp.newTrigger('runDailyData').timeBased().atHour(DAILY.HOUR).nearMinute(DAILY.MINUTE)
    .everyDays(1).inTimezone(TZ_KR).create();
  var r = runDailyDataOnce_();
  var msg = '매일 ' + DAILY.HOUR + '시 ' + DAILY.MINUTE + '분 무렵 아침 일봉 데이터를 받도록 설정했어요.\n\n지금 한 번 실행해 본 결과: ' + r.text;
  sendMail_('[아침 데이터] 설정 완료', msg);
  Logger.log(msg);
}

/** 매일 트리거를 끈다 (GitHub 예약 실행은 따로 남아 있으면 그대로 돈다) */
function stopDailyData() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runDailyData') ScriptApp.deleteTrigger(t);
  });
}

/** 지금 바로 한 번 실행 (시간과 상관없이) */
function dailyDataNow() {
  var r = runDailyDataOnce_();
  Logger.log(r.text);
  return r;
}

/** 트리거가 매일 부르는 함수: 실패하면 한 번 더, 그래도 안 되면 메일 */
function runDailyData() {
  var r;
  try {
    r = runDailyDataOnce_();
    if (!r.ok && r.retry) r = runDailyDataOnce_();
  } catch (e) {
    r = { ok: false, text: String(e && e.message || e) };
  }
  Logger.log(r.text);
  if (!r.ok) {
    sendMail_('[아침 데이터] 실행 실패',
      '오늘 아침 일봉 데이터를 받지 못했어요.\n\n' + r.text +
      '\n\nApps Script 편집기에서 dailyDataNow 를 실행하거나, 저장소 Actions 탭의 daily-data 에서 Run workflow 로 다시 돌릴 수 있어요.');
  }
  return r;
}

/** daily-data 워크플로를 한 번 실행시키고 끝날 때까지 기다린다 */
function runDailyDataOnce_() {
  var token = dispatchToken_();
  var start = Date.now();
  var base = 'https://api.github.com/repos/' + CONFIG.REPO + '/actions/workflows/' + DAILY.WORKFLOW;
  var res = ghApi_('post', base + '/dispatches', token, { ref: CONFIG.BRANCH });
  var code = res.getResponseCode();
  if (code !== 204) {
    return { ok: false, retry: code >= 500, text: '실행 요청 실패 (' + code + '). ' + dispatchHint_(code) };
  }
  var run = null, deadline = start + DAILY.WAIT_SECONDS * 1000;
  while (Date.now() < deadline) {
    Utilities.sleep(DAILY.POLL_SECONDS * 1000);
    var list = ghApi_('get', base + '/runs?event=workflow_dispatch&per_page=5', token);
    if (list.getResponseCode() !== 200) continue;
    var runs = (JSON.parse(list.getContentText()).workflow_runs || []).filter(function (r) {
      return Date.parse(r.created_at) >= start - 60 * 1000; // 방금 요청한 실행
    });
    if (!runs.length) continue;
    run = runs[runs.length - 1];
    if (run.status === 'completed') break;
  }
  if (!run) return { ok: false, retry: true, text: '실행을 요청했지만 ' + DAILY.WAIT_SECONDS + '초 안에 시작되지 않았어요.' };
  if (run.status !== 'completed') {
    return { ok: false, retry: false, text: '실행이 ' + DAILY.WAIT_SECONDS + '초 안에 끝나지 않았어요 (지금 상태: ' + run.status + '). ' + run.html_url };
  }
  if (run.conclusion !== 'success') {
    return { ok: false, retry: true, text: '실행이 실패로 끝났어요 (' + run.conclusion + '). ' + run.html_url };
  }
  return { ok: true, text: '성공 (' + Math.round((Date.now() - start) / 1000) + '초). ' + run.html_url };
}

function ghApi_(method, url, token, body) {
  var opt = {
    method: method,
    muteHttpExceptions: true,
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: 'Bearer ' + token },
  };
  if (body) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  return UrlFetchApp.fetch(url, opt);
}

function dispatchToken_() {
  var t = (PropertiesService.getScriptProperties().getProperty('GITHUB_DISPATCH_TOKEN') || '').trim();
  if (!t) throw new Error('스크립트 속성 GITHUB_DISPATCH_TOKEN 이 비어 있어요. README의 "아침 일봉 데이터" 부분대로 토큰을 만들어 넣어 주세요.');
  return t;
}

function dispatchHint_(code) {
  if (code === 401) return 'GITHUB_DISPATCH_TOKEN 이 틀렸거나 만료됐어요. 새로 만들어 속성 값을 바꿔 주세요.';
  if (code === 403 || code === 404) return '토큰에 market-daily-data 저장소의 Actions 읽기·쓰기 권한이 있는지 확인해 주세요.';
  if (code === 422) return '워크플로 파일이나 브랜치 이름이 맞는지 확인해 주세요.';
  return '잠시 뒤 다시 시도해 주세요.';
}
