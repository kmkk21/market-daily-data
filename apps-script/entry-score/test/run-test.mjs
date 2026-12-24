// Code.gs·Engine.gs·WebApp.gs 를 Node에서 가짜 Apps Script 환경으로 돌려 보는 시험.
// 사용: node apps-script/entry-score/test/run-test.mjs   (저장소 루트에서)
// 실제 한국투자증권·GitHub에는 접속하지 않는다. 저장소 파일과 가짜 시세를 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const HERE = import.meta.dirname, ROOT = path.resolve(HERE, '../../..');
const DIR = path.join(HERE, '..');
// Apps Script는 프로젝트의 .gs 파일을 모두 한 전역에서 읽는다
const code = ['Engine.gs', 'Code.gs', 'WebApp.gs', 'DailyData.gs'].map(f => fs.readFileSync(path.join(DIR, f), 'utf8')).join('\n');

// 가짜 한국투자증권 일봉: 저장소 CSV 를 그대로 쓴다 (새 종목 시험용)
function csvBars(sym) {
  const lines = fs.readFileSync(path.join(ROOT, 'data', sym + '.csv'), 'utf8').trim().split('\n'), h = lines[0].split(',');
  const ix = k => h.indexOf(k);
  return lines.slice(1).map(l => { const c = l.split(','); return { d: c[ix('date')].replace(/-/g, ''), o: c[ix('open')], h: c[ix('high')], l: c[ix('low')], c: c[ix('close')], v: c[ix('volume')] || '0' }; })
    .filter(r => +r.c > 0).sort((a, b) => (a.d < b.d ? 1 : -1)); // 최신부터
}

function makeEnv({ ghToken = true } = {}) {
  const props = new Map([['KIS_APP_KEY', 'test-key'], ['KIS_APP_SECRET', 'test-secret']]);
  if (ghToken) props.set('GITHUB_TOKEN', 'test-gh');
  const env = { mails: [], fetches: [], quote: { '418660': { price: 27000, prev: 27195, vol: 1000 }, QQQ: { price: 640.57, prev: 640.57, vol: 1000 } }, now: null,
    daily: { KR: {}, US: {} }, triggers: [], gh: () => { throw new Error('gh not mocked'); } };
  const P = { getProperty: k => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, String(v)), deleteProperty: k => props.delete(k) };
  const parts = (d, tz) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(d).map(p => [p.type, p.value]));
  const resp = (code, body) => ({ getResponseCode: () => code, getContentText: () => body });
  const ctx = {
    console,
    Logger: { log: () => {} },
    PropertiesService: { getScriptProperties: () => P },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      getProjectTriggers: () => env.triggers.slice(),
      deleteTrigger: t => { env.triggers = env.triggers.filter(x => x !== t); },
      newTrigger: fn => {
        const t = { getHandlerFunction: () => fn, spec: {} };
        const b = { everyMinutes: m => { t.spec.minutes = m; return b; }, atHour: h => { t.spec.hour = h; return b; }, nearMinute: m => { t.spec.minute = m; return b; },
          everyDays: d => { t.spec.days = d; return b; }, inTimezone: z => { t.spec.tz = z; return b; }, create: () => { env.triggers.push(t); return t; } };
        return { timeBased: () => b };
      },
    },
    HtmlService: { createTemplateFromFile: f => ({ evaluate: () => { const o = { file: f, meta: {}, setTitle: t => { o.title = t; return o; }, setFaviconUrl: u => { o.icon = u; return o; }, addMetaTag: (k, v) => { o.meta[k] = v; return o; } }; return o; } }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'me@example.com' }) },
    MailApp: { sendEmail: m => env.mails.push(m) },
    Utilities: {
      sleep: ms => { if (env.sleepAdvances && env.now != null) env.now += ms; },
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
        if (url.includes('/actions/workflows/')) return env.gh(url, opt);
        if ((m = /api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\/([^?]+)/.exec(url))) {
          assert.equal(opt.headers.Authorization, 'Bearer test-gh');
          const f = path.join(ROOT, decodeURIComponent(m[1]));
          if (!fs.existsSync(f)) return resp(404, '{"message":"Not Found"}');
          return resp(200, fs.readFileSync(f, 'utf8'));
        }
        if ((m = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/main\/(.+)$/.exec(url))) {
          assert.ok(!opt.headers || !opt.headers.Authorization, '토큰 없이 읽음');
          const f = path.join(ROOT, decodeURIComponent(m[1]));
          if (!fs.existsSync(f)) return resp(404, '404: Not Found');
          return resp(200, fs.readFileSync(f, 'utf8'));
        }
        if (url.includes('/oauth2/tokenP')) {
          assert.ok(url.startsWith('https://openapivts.koreainvestment.com:29443'), '기본은 모의투자 주소');
          return resp(200, JSON.stringify({ access_token: 'tok', access_token_token_expired: '2099-01-01 00:00:00', expires_in: 86400 }));
        }
        assert.equal(opt.headers.authorization, 'Bearer tok');
        const bad = env.failNext && env.failNext.shift(); // 시세 서버 오류 흉내
        if (bad === 'throw') throw new Error('사용할 수 없는 주소: ' + url);
        if (bad) return resp(bad.code || 200, JSON.stringify(bad));
        const qp = Object.fromEntries(new URL(url).searchParams);
        if (url.includes('/domestic-stock/v1/quotations/inquire-daily-itemchartprice')) {
          assert.equal(opt.headers.tr_id, 'FHKST03010100');
          const src = env.daily.KR[qp.FID_INPUT_ISCD];
          if (!src) return resp(200, JSON.stringify({ rt_cd: '0', output1: {}, output2: [] }));
          const rows = csvBars(src.csv).filter(r => r.d >= qp.FID_INPUT_DATE_1 && r.d <= qp.FID_INPUT_DATE_2).slice(0, 100);
          return resp(200, JSON.stringify({ rt_cd: '0', output1: { hts_kor_isnm: src.name }, output2: rows.map(r => ({ stck_bsop_date: r.d, stck_oprc: r.o, stck_hgpr: r.h, stck_lwpr: r.l, stck_clpr: r.c, acml_vol: r.v })) }));
        }
        if (url.includes('/overseas-price/v1/quotations/dailyprice')) {
          assert.equal(opt.headers.tr_id, 'HHDFS76240000');
          const src = env.daily.US[qp.SYMB];
          if (!src) return resp(200, JSON.stringify({ rt_cd: '0', output1: {}, output2: [] }));
          const by = qp.BYMD || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(env.now)).replace(/-/g, '');
          const rows = csvBars(src.csv).filter(r => r.d <= by).slice(0, 100);
          return resp(200, JSON.stringify({ rt_cd: '0', output1: {}, output2: rows.map(r => ({ xymd: r.d, open: r.o, high: r.h, low: r.l, clos: r.c, tvol: r.v })) }));
        }
        if (url.includes('/domestic-stock/v1/quotations/inquire-price')) {
          assert.equal(opt.headers.tr_id, 'FHKST01010100');
          const q = env.quote[qp.FID_INPUT_ISCD] || env.quote['418660'];
          return resp(200, JSON.stringify({ rt_cd: '0', output: { stck_prpr: String(q.price), stck_sdpr: String(q.prev), acml_vol: String(q.vol), stck_hgpr: '0', stck_lwpr: '0' } }));
        }
        if (url.includes('/overseas-price/v1/quotations/price')) {
          assert.equal(opt.headers.tr_id, 'HHDFS00000300');
          const q = env.quote[qp.SYMB] || env.quote.QQQ;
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

// 1-2) 한국투자증권 서버의 일시 오류는 다시 부르고, 계속되면 정해진 횟수에서 멈춘다
{
  const mci = { rt_cd: '1', msg_cd: 'TEST0001', msg1: '호출 후처리(MCI전송) 오류' };
  const w = { market: 'KR', code: '418660' };
  const quotes = env => env.fetches.filter(u => u.includes('/quotations/')).length;
  for (const bad of [mci, 'throw', { code: 502 }]) {
    const { ctx, env } = makeEnv();
    env.failNext = [bad, bad];
    assert.equal(ctx.getQuote_(w).price, 27000, '두 번 실패해도 세 번째에 성공');
    assert.equal(quotes(env), 3);
  }
  const { ctx, env } = makeEnv();
  env.failNext = Array(50).fill(mci);
  for (let i = 0; i < 5; i++) assert.throws(() => ctx.getQuote_(w), /잠깐 응답하지 못했어요.*MCI/);
  assert.equal(quotes(env), 5 + 4, '재시도는 한 번 실행에 모두 4번까지');
  const other = makeEnv();
  other.env.failNext = [{ rt_cd: '1', msg_cd: 'TEST0002', msg1: '없는 종목' }];
  assert.throws(() => other.ctx.getQuote_(w), /시세 조회 실패/);
  assert.equal(quotes(other.env), 1, '다른 오류는 다시 부르지 않음');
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


// 7) Engine.gs 가 매일 분석 엔진에서 그대로 만들어졌는지
{
  const { buildEngine } = await import('../build-engine.mjs');
  assert.equal(fs.readFileSync(path.join(DIR, 'Engine.gs'), 'utf8'), buildEngine(), 'Engine.gs 를 다시 만들어 주세요: node apps-script/entry-score/build-engine.mjs');
}

// 8) 저장소 분석이 없는 종목: 한국투자증권 일봉 300개로 같은 엔진을 돌리면 아침 분석과 같은 확정선·근거 점수가 나오는지
for (const [sym, market, csv] of [['418660', 'KR', '418660'], ['NDX', 'US', 'NDX']]) {
  const { ctx, env } = makeEnv({ ghToken: false });
  const hist = JSON.parse(fs.readFileSync(path.join(ROOT, 'history', `analysis_${sym}.json`), 'utf8')), row = hist.at(-1);
  // 분석 마지막 날의 다음 평일 장중으로 시각을 맞춘다 (오늘 봉은 빠져야 함)
  const next = new Date(row.date + 'T12:00:00Z'); do { next.setUTCDate(next.getUTCDate() + 1); } while ([0, 6].includes(next.getUTCDay()));
  const ymd = next.toISOString().slice(0, 10);
  env.now = new Date(market === 'KR' ? ymd + 'T10:00:00+09:00' : ymd + 'T10:00:00-05:00').getTime();
  env.daily[market][sym] = { csv, name: '시험 종목' };
  const w = market === 'KR' ? { id: sym, name: sym, market, code: sym, tick: 1 } : { id: sym, name: sym, market, excd: 'NAS', code: sym, tick: 0.01 };
  const got = ctx.kisDailyBars_(w, new Date(env.now));
  assert.equal(got.bars.length, 300, '일봉 300개');
  assert.equal(got.bars.at(-1).date, row.date, '마지막 일봉은 전 거래일');
  const lv = ctx.levelsFromBars(w, got.bars);
  console.log('새 종목 방식', sym, lv.date, '확정선', lv.bear, lv.bull, 'vs 아침 분석', row.bearConfirm, row.bullConfirm, '| 근거', lv.scoreUp, lv.scoreDown, 'vs', row.scoreUp, row.scoreDown);
  assert.equal(lv.date, row.date);
  assert.equal(lv.bull, row.bullConfirm); assert.equal(lv.bear, row.bearConfirm);
  assert.equal(lv.cloudTop, row.cloudTop); assert.equal(lv.cloudBottom, row.cloudBottom);
  assert.equal(lv.scoreUp, row.scoreUp); assert.equal(lv.scoreDown, row.scoreDown);
  const repoLv = ctx.buildLevels(sym, hist, fs.readFileSync(path.join(ROOT, 'data', sym + '.csv'), 'utf8'));
  for (const p of [row.bearConfirm * 0.98, row.close, row.bullConfirm * 1.02]) {
    assert.equal(ctx.computeScore(lv, p).score, ctx.computeScore(repoLv, p).score, '같은 가격이면 같은 점수');
  }
}

// 9) 웹 앱: 종목 추가·빼기, 화면으로 키가 나가지 않음, 알림 확인에도 새 종목이 들어감
{
  const { ctx, env, props } = makeEnv({ ghToken: false });
  props.set('KIS_APP_KEY', 'SECRET-APPKEY-123'); props.set('KIS_APP_SECRET', 'SECRET-APPSECRET-456');
  env.now = new Date('2026-12-14T10:00:00+09:00').getTime();
  env.daily.KR['005930'] = { csv: '418660', name: '삼성전자' };
  env.daily.US.AAPL = { csv: 'QQQ', name: '' };
  env.quote['005930'] = { price: 27000, prev: 27195, vol: 5000 };
  env.quote.AAPL = { price: 640, prev: 641, vol: 5000 };
  const page = ctx.doGet();
  assert.equal(page.file, 'Index'); assert.ok(page.meta.viewport.includes('width=device-width'));

  let d = ctx.appScores(false);
  assert.deepEqual(Array.from(d.items, i => i.id), ['418660', 'NDX'], '처음에는 기본 두 종목');
  assert.ok(d.items.every(i => !i.error), JSON.stringify(d.items.filter(i => i.error)));
  const n = env.fetches.length;
  d = ctx.appScores(false);
  assert.equal(env.fetches.length, n, '5분 안에 다시 열면 저장해 둔 점수를 보여 주고 시세를 다시 부르지 않음');

  d = ctx.appAddSymbol({ market: 'KR', code: '005930', name: '' });
  const sam = d.items.find(i => i.id === '005930');
  assert.ok(sam && !sam.error, JSON.stringify(sam));
  assert.equal(sam.name, '삼성전자', '이름은 한국투자증권에서 채움');
  assert.equal(sam.source, 'kis'); assert.ok(sam.sourceText.includes('한국투자증권 일봉'));
  assert.ok(sam.score >= 0 && sam.score <= 100);
  assert.equal(sam.chart.closes.length, 60, '미니 차트용 최근 60일 종가');
  assert.equal(sam.chart.sma20.length, 60); assert.ok(sam.chart.sma60.every(v => v != null), '60일선도 다 채워짐');
  assert.equal(sam.chart.bull, sam.bull); assert.equal(sam.chart.price, Math.round(sam.price * 10000) / 10000);
  assert.ok(sam.chart.firstDate && sam.chart.lastDate === sam.levelsDate);
  const ndxItem = d.items.find(i => i.id === 'NDX');
  assert.ok(ndxItem.chart && ndxItem.chart.closes.length === 60, '저장소 분석 종목도 차트');
  console.log('추가한 종목:', sam.name, sam.score + '점', sam.grade, '|', sam.sourceText);

  d = ctx.appAddSymbol({ market: 'NAS', code: 'aapl', name: '애플' });
  const aapl = d.items.find(i => i.id === 'AAPL');
  assert.ok(aapl && !aapl.error && aapl.name === '애플' && aapl.marketText === '나스닥', JSON.stringify(aapl));

  assert.throws(() => ctx.appAddSymbol({ market: 'KR', code: '005930' }), /이미 목록/);
  assert.throws(() => ctx.appAddSymbol({ market: 'KR', code: '12' }), /6자리/);
  assert.throws(() => ctx.appAddSymbol({ market: 'KR', code: '999999' }), /일봉을 받지 못했어요/);
  assert.throws(() => ctx.appAddSymbol({ market: 'XX', code: 'AAPL' }), /시장/);

  const json = JSON.stringify(d) + JSON.stringify(ctx.appScores(true));
  assert.ok(!/SECRET-APP|test-key|test-secret|Bearer|tok\b/.test(json), '화면으로 키·토큰이 나가지 않음');
  assert.ok(!json.includes('access_token'));

  // 장중 알림 확인에도 새 종목이 들어간다
  env.now = new Date('2026-12-14T10:05:00+09:00').getTime();
  env.quote['005930'] = { price: 40000, prev: 27195, vol: 9000 };
  const before = env.mails.length;
  ctx.runCheck();
  assert.ok(env.mails.slice(before).some(m => m.subject.includes('삼성전자')), '새 종목도 알림');

  // 빼기
  d = ctx.appRemoveSymbol('005930');
  assert.ok(!d.items.some(i => i.id === '005930'));
  assert.ok(!props.has('_SNAP_005930') && !props.has('_STATE_005930') && !props.has('_LEVELS_KIS_KR_005930'), '저장해 둔 값도 지움');
  assert.throws(() => ctx.appRemoveSymbol('005930'), /목록에 없는/);

  // 기본 종목을 뺐다가 다시 넣으면 저장소 아침 분석을 다시 쓴다
  ctx.appRemoveSymbol('418660');
  d = ctx.appAddSymbol({ market: 'KR', code: '418660', name: 'TIGER 나스닥100레버리지' });
  const back = d.items.find(i => i.id === '418660');
  assert.equal(back.source, 'repo'); assert.ok(back.sourceText.startsWith('아침 분석'));

  // 최대 개수
  ctx.CONFIG.MAX_WATCHLIST = 3;
  assert.throws(() => ctx.appAddSymbol({ market: 'KR', code: '005930' }), /3개까지/);
}

// 7) 아침 일봉 데이터: workflow_dispatch 로 실행시키고 끝날 때까지 기다림
{
  const mk = (script) => {
    const { ctx, env, props } = makeEnv();
    env.now = new Date('2026-12-15T07:30:00+09:00').getTime();
    env.sleepAdvances = true;
    props.set('GITHUB_DISPATCH_TOKEN', 'test-dispatch');
    const calls = [];
    env.gh = (url, opt) => {
      assert.equal(opt.headers.Authorization, 'Bearer test-dispatch');
      assert.ok(url.startsWith('https://api.github.com/repos/kmkk21/market-daily-data/actions/workflows/daily.yml/'));
      calls.push(opt.method + ' ' + url.replace(/^.*daily\.yml/, ''));
      return script(url, opt, env, calls);
    };
    return { ctx, env, props, calls };
  };
  const resp = (code, body) => ({ getResponseCode: () => code, getContentText: () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const runAt = (env, status, conclusion, id = 1) => ({ workflow_runs: [{ id, status, conclusion, created_at: new Date(env.now - 5000).toISOString(), html_url: 'https://github.com/x/actions/runs/' + id }] });

  // 성공: 요청 → 진행 중 → 끝, 메일 없음
  {
    let polls = 0;
    const { ctx, env, calls } = mk((url, opt, env) => {
      if (opt.method === 'post') { assert.equal(JSON.parse(opt.payload).ref, 'main'); return resp(204, ''); }
      polls++;
      return resp(200, runAt(env, polls < 3 ? 'in_progress' : 'completed', polls < 3 ? null : 'success'));
    });
    const r = ctx.runDailyData();
    assert.equal(r.ok, true, r.text);
    assert.equal(env.mails.length, 0, '성공하면 메일 없음');
    assert.equal(calls.filter(c => c.startsWith('post')).length, 1);
    console.log('아침 데이터 성공:', r.text);
  }
  // 실패 → 한 번 더 → 또 실패 → 메일
  {
    const { ctx, env, calls } = mk((url, opt, env) => (opt.method === 'post' ? resp(204, '') : resp(200, runAt(env, 'completed', 'failure'))));
    const r = ctx.runDailyData();
    assert.equal(r.ok, false);
    assert.equal(calls.filter(c => c.startsWith('post')).length, 2, '실패하면 한 번 더 시도');
    assert.equal(env.mails.length, 1);
    assert.ok(env.mails[0].subject.includes('실행 실패'));
    console.log('아침 데이터 실패 메일:', env.mails[0].subject);
  }
  // 토큰 권한 없음(403): 다시 시도하지 않고 메일, 6분 한도 안
  {
    const { ctx, env, calls } = mk(() => resp(403, '{"message":"Resource not accessible"}'));
    const t0 = env.now;
    const r = ctx.runDailyData();
    assert.equal(r.ok, false);
    assert.equal(calls.length, 1);
    assert.ok(env.mails[0].body.includes('Actions 읽기·쓰기'));
    assert.ok(env.now - t0 < 6 * 60 * 1000);
  }
  // 토큰 없음: 메일로 알림
  {
    const { ctx, env, props } = mk(() => resp(204, ''));
    props.delete('GITHUB_DISPATCH_TOKEN');
    const r = ctx.runDailyData();
    assert.equal(r.ok, false);
    assert.ok(env.mails[0].body.includes('GITHUB_DISPATCH_TOKEN'));
  }
  // 최악의 경우(두 번 다 시간 초과)도 6분 안
  {
    const { ctx, env } = mk((url, opt, env) => (opt.method === 'post' ? resp(204, '') : resp(200, { workflow_runs: [] })));
    const t0 = env.now;
    ctx.runDailyData();
    assert.ok(env.now - t0 < 6 * 60 * 1000, '두 번 시도해도 6분 안: ' + (env.now - t0) / 1000 + '초');
  }
  // setupDailyData: 07:30 트리거 하나, 5분 트리거는 그대로
  {
    const { ctx, env } = mk((url, opt, env) => (opt.method === 'post' ? resp(204, '') : resp(200, runAt(env, 'completed', 'success'))));
    env.triggers.push({ getHandlerFunction: () => 'runCheck', spec: { minutes: 5 } });
    ctx.setupDailyData(); ctx.setupDailyData();
    const d = env.triggers.filter(t => t.getHandlerFunction() === 'runDailyData');
    assert.equal(d.length, 1, '두 번 실행해도 트리거 하나');
    assert.deepEqual({ ...d[0].spec }, { hour: 7, minute: 30, days: 1, tz: 'Asia/Seoul' });
    assert.equal(env.triggers.filter(t => t.getHandlerFunction() === 'runCheck').length, 1, '5분 알림 트리거는 그대로');
    ctx.stopAlerts();
    assert.equal(env.triggers.filter(t => t.getHandlerFunction() === 'runDailyData').length, 1, 'stopAlerts 는 아침 데이터 트리거를 건드리지 않음');
    console.log('setupDailyData 메일:', env.mails.at(-1).subject);
  }
}

console.log('\n모든 시험 통과');
