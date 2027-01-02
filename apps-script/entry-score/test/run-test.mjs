// Code.gs 를 Node에서 가짜 Apps Script 환경으로 돌려 보는 시험.
// 사용: node apps-script/entry-score/test/run-test.mjs   (저장소 루트에서)
// 실제 한국투자증권·GitHub에는 접속하지 않는다. 저장소 파일과 가짜 시세를 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const HERE = import.meta.dirname, ROOT = path.resolve(HERE, '../../..');
const code = fs.readFileSync(path.join(HERE, '..', 'Code.gs'), 'utf8');

function makeEnv({ ghToken = true } = {}) {
  const props = new Map([['KIS_APP_KEY', 'test-key'], ['KIS_APP_SECRET', 'test-secret']]);
  if (ghToken) props.set('GITHUB_TOKEN', 'test-gh');
  const env = { mails: [], fetches: [], quote: { '418660': { price: 27000, prev: 27195, vol: 1000 }, QQQ: { price: 640.57, prev: 640.57, vol: 1000 } }, now: null };
  const P = { getProperty: k => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, String(v)), deleteProperty: k => props.delete(k) };
  const parts = (d, tz) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(d).map(p => [p.type, p.value]));
  const resp = (code, body) => ({ getResponseCode: () => code, getContentText: () => body });
  const ctx = {
    console,
    Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => P },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: { getProjectTriggers: () => [], newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => {} }) }) }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
    MailApp: { sendEmail: m => env.mails.push(m) },
    Utilities: {
      sleep: () => {},
      formatDate: (d, tz, pat) => {
        const p = parts(d, tz);
        const dow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday];
        return pat.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute).replace(/^u$/, String(dow));
      },
    },
    UrlFetchApp: {
      fetch: (url, opt = {}) => {
        env.fetches.push(url);
        let m;
        if ((m = /api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\/([^?]+)/.exec(url))) {
          assert.equal(opt.headers.Authorization, 'Bearer test-gh');
          return resp(200, fs.readFileSync(path.join(ROOT, decodeURIComponent(m[1])), 'utf8'));
        }
        if ((m = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/main\/(.+)$/.exec(url))) {
          assert.ok(!opt.headers || !opt.headers.Authorization, '토큰 없이 읽음');
          return resp(200, fs.readFileSync(path.join(ROOT, decodeURIComponent(m[1])), 'utf8'));
        }
        if (url.includes('/oauth2/tokenP')) {
          assert.ok(url.startsWith('https://openapivts.koreainvestment.com:29443'), '기본은 모의투자 주소');
          return resp(200, JSON.stringify({ access_token: 'tok', access_token_token_expired: '2099-01-01 00:00:00', expires_in: 86400 }));
        }
        assert.equal(opt.headers.authorization, 'Bearer tok');
        if (url.includes('/domestic-stock/v1/quotations/inquire-price')) {
          assert.equal(opt.headers.tr_id, 'FHKST01010100');
          const q = env.quote['418660'];
          return resp(200, JSON.stringify({ rt_cd: '0', output: { stck_prpr: String(q.price), stck_sdpr: String(q.prev), acml_vol: String(q.vol), stck_hgpr: '0', stck_lwpr: '0' } }));
        }
        if (url.includes('/overseas-price/v1/quotations/price')) {
          assert.equal(opt.headers.tr_id, 'HHDFS00000300');
          const q = env.quote.QQQ;
          return resp(200, JSON.stringify({ rt_cd: '0', output: { last: String(q.price), base: String(q.prev), tvol: String(q.vol) } }));
        }
        // 주문·잔고 주소는 절대 부르지 않는다
        throw new Error('unexpected url ' + url);
      },
    },
  };
  // Date 를 env.now 로 고정
  const RealDate = Date;
  ctx.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(env.now ?? RealDate.now()); } static now() { return env.now ?? RealDate.now(); } };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return { ctx, env, props };
}

// 1) 매일 분석과 같은 값이 나오는지
{
  const { ctx } = makeEnv();
  for (const sym of ['418660', 'NDX']) {
    const hist = JSON.parse(fs.readFileSync(path.join(ROOT, 'history', `analysis_${sym}.json`), 'utf8'));
    const csv = fs.readFileSync(path.join(ROOT, 'data', `${sym}.csv`), 'utf8');
    const lv = ctx.buildLevels(sym, hist, csv), row = hist.at(-1);
    const c = lv.closes, sma = n => c.slice(-n).reduce((a, b) => a + b, 0) / n;
    const rsi = 100 - 100 / (1 + lv.rsiUp / lv.rsiDn);
    console.log(sym, row.date, '| SMA20', sma(20).toFixed(2), 'vs', row.sma20, '| SMA200', sma(199 > c.length ? c.length : 199).toFixed(0), '| RSI', rsi.toFixed(2), 'vs', row.rsi14, '| 확정선', lv.bear, lv.bull);
    assert.ok(Math.abs(sma(20) - row.sma20) / row.sma20 < 0.001, 'SMA20 일치');
    assert.ok(Math.abs(rsi - row.rsi14) < 1.0, 'RSI 거의 일치');
    for (const p of [lv.bear * 0.97, (lv.bear + lv.bull) / 2, lv.bull * 1.03]) {
      const s = ctx.computeScore(lv, p);
      assert.ok(s.score >= 0 && s.score <= 100);
      console.log('  가격', p.toFixed(2), '→', s.score, s.grade, '|', s.reason);
    }
  }
}

// 2) 국내 장중: 알림은 넘나들 때만, 같은 사건은 하루 한 번
{
  const { ctx, env } = makeEnv();
  const t = s => new Date(s).getTime();
  env.now = t('2026-12-14T09:10:00+09:00'); // 월요일 09:10 KST
  env.quote['418660'] = { price: 27200, prev: 27195, vol: 5000 };
  ctx.runCheck();
  assert.equal(env.mails.length, 0, '확정선 사이에서는 알림 없음');
  env.now = t('2026-12-14T09:15:00+09:00'); env.quote['418660'].price = 27000; // 하락 확정선 27,155 아래
  ctx.runCheck();
  assert.equal(env.mails.length, 1, '하락 확정선 아래로 내려가면 알림');
  console.log('메일 제목:', env.mails[0].subject);
  assert.ok(env.mails[0].body.trim().endsWith('참고용 분석이며 매매 추천이 아닙니다.'));
  env.now = t('2026-12-14T09:20:00+09:00'); env.quote['418660'].price = 27300; ctx.runCheck();
  env.now = t('2026-12-14T09:25:00+09:00'); env.quote['418660'].price = 26900; ctx.runCheck();
  assert.equal(env.mails.length, 1, '같은 사건은 하루 한 번');
  env.now = t('2026-12-14T09:30:00+09:00'); env.quote['418660'].price = 31500; ctx.runCheck();
  console.log('메일 제목:', env.mails.at(-1).subject);
  assert.equal(env.mails.length, 2, '상승 확정선 위로 올라서면 알림');
  console.log(env.mails.at(-1).body);
  // 장 마감 뒤에는 API를 부르지 않는다
  const n = env.fetches.length;
  env.now = t('2026-12-14T16:00:00+09:00'); ctx.runCheck();
  env.now = t('2026-12-13T10:00:00+09:00'); ctx.runCheck(); // 일요일
  assert.equal(env.fetches.length, n, '장 시간이 아니면 호출 없음');
  // 거래량 0(휴장일)이면 건너뜀
  env.now = t('2026-12-15T10:00:00+09:00'); env.quote['418660'] = { price: 20000, prev: 27195, vol: 0 }; ctx.runCheck();
  assert.equal(env.mails.length, 2, '휴장일로 보이면 알림 없음');
}

// 3) 미국 장중: QQQ 등락률로 나스닥100 추정
{
  const { ctx, env } = makeEnv();
  env.now = new Date('2026-12-14T10:00:00-05:00').getTime(); // 뉴욕 월요일 10:00
  env.quote.QQQ = { price: 640.57 * 0.94, prev: 640.57, vol: 100000 }; // -6% → 24,734 (하락 확정선 24,910 아래)
  ctx.runCheck();
  assert.equal(env.mails.length, 1);
  console.log('메일 제목:', env.mails[0].subject);
  assert.ok(env.mails[0].body.includes('추정'));
}

// 4) 하루 알림 최대 수
{
  const { ctx, env } = makeEnv();
  ctx.CONFIG.MAX_ALERTS_PER_DAY = 1;
  env.now = new Date('2026-12-14T09:10:00+09:00').getTime();
  env.quote['418660'] = { price: 26000, prev: 27195, vol: 10 }; ctx.runCheck();
  env.now += 300000; env.quote['418660'].price = 32000; ctx.runCheck();
  assert.equal(env.mails.length, 1, '하루 최대 수를 넘지 않음');
}

// 5) checkNow 보고서
{
  const { ctx, env } = makeEnv();
  env.now = new Date('2026-12-14T12:00:00+09:00').getTime();
  ctx.checkNow();
  console.log('\n--- checkNow ---\n' + env.mails[0].body);
}
// 6) 공개 저장소: GITHUB_TOKEN 없이도 설치·확인이 됨
{
  const { ctx, env } = makeEnv({ ghToken: false });
  env.now = new Date('2026-12-14T12:00:00+09:00').getTime();
  ctx.setup();
  assert.equal(env.mails.length, 1);
  assert.ok(env.fetches.some(u => u.startsWith('https://raw.githubusercontent.com/kmkk21/market-daily-data/main/history/')));
  assert.ok(!env.fetches.some(u => u.includes('api.github.com')));
  assert.ok(!env.mails[0].body.includes('확인 실패'));
}
console.log('\n모든 시험 통과');
