// 매일 분석 기록 만들기: data/<종목>.csv 일봉으로 chart-analysis 엔진(v1.0.0)과 같은 규칙의 분석을 돌려
// history/analysis_<종목>.json 에 하루 한 줄씩 덧붙인다. 같은 데이터면 언제 돌려도 같은 값이 나온다.
// 사용: node scripts/analyze.mjs            (기록에 없는 날만 덧붙임)
//       node scripts/analyze.mjs --rebuild  (처음부터 다시 계산)
// 옵션(CBOE) 데이터는 과거 값을 다시 만들 수 없어서 점수에 넣지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { analyze } from './engine/ca_core.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SYMBOLS = [
  { sym: '418660', name: 'TIGER 미국나스닥100레버리지(합성)', tick: 1, type: 'fund' },
  { sym: 'NDX', name: '나스닥100 지수', tick: 0.01, type: 'index' },
];
const MIN_BARS = 250; // 이만큼 쌓인 날부터 기록한다(기준 구간 250봉과 200일선이 채워지게)
const ENGINE = 'chart-analysis 1.0.0';
const rebuild = process.argv.includes('--rebuild');

const KEYS = { '큰 흐름 (구조)': 'sStructure', '상위 시간봉': 'sHigherTf', '이동평균선': 'sMa', '일목균형표': 'sIchimoku', '힘 (모멘텀)': 'sMomentum', '거래량': 'sVolume', '가격 위치': 'sValueArea', '옵션': 'sOptions' };
const VAL = { '🟢': 1, '🔴': -1, '🟡': 0 };

function loadBars(sym) {
  const lines = fs.readFileSync(path.join(ROOT, 'data', sym + '.csv'), 'utf8').trim().split('\n');
  const head = lines[0].split(',');
  const ix = k => head.indexOf(k);
  return lines.slice(1).map(l => {
    const c = l.split(',');
    return { date: c[ix('date')], bar: [Date.parse(c[ix('date')] + 'T00:00:00Z') / 1000, +c[ix('open')], +c[ix('high')], +c[ix('low')], +c[ix('close')], +(c[ix('volume')] || 0)] };
  }).filter(x => x.date && isFinite(x.bar[4]) && x.bar[4] > 0).sort((a, b) => a.bar[0] - b.bar[0]);
}

const fmt = (p, tick) => (+p).toLocaleString('en-US', { maximumFractionDigits: tick < 1 ? 2 : 0, minimumFractionDigits: tick < 1 ? 2 : 0 });

function verdictLine(r, prev, tick) {
  const f = p => fmt(p, tick);
  const lean = r.scoreDown > r.scoreUp ? '🔴 하락 쪽 근거가 많음' : r.scoreUp > r.scoreDown ? '🟢 상승 쪽 근거가 많음' : '🟡 방향이 뚜렷하지 않음';
  let where;
  if (r.close > r.bullConfirm) where = '상승 확정선 ' + f(r.bullConfirm) + ' 위';
  else if (r.close < r.bearConfirm) where = '하락 확정선 ' + f(r.bearConfirm) + ' 아래';
  else {
    const toBull = (r.bullConfirm / r.close - 1) * 100, toBear = (1 - r.bearConfirm / r.close) * 100;
    where = f(r.bearConfirm) + ' – ' + f(r.bullConfirm) + ' 사이' + (toBear < toBull ? ', 하락 확정선까지 ' + toBear.toFixed(1) + '%' : ', 상승 확정선까지 ' + toBull.toFixed(1) + '%');
  }
  const ev = [];
  if (prev) {
    if (r.close > prev.bullConfirm && prev.close <= prev.bullConfirm) ev.push('전날 상승 확정선 ' + f(prev.bullConfirm) + ' 위로 마감');
    if (r.close < prev.bearConfirm && prev.close >= prev.bearConfirm) ev.push('전날 하락 확정선 ' + f(prev.bearConfirm) + ' 아래로 마감');
  }
  return [lean + ' (상승 ' + r.scoreUp + ' · 하락 ' + r.scoreDown + ' · 중립 ' + r.scoreNeutral + ')', where, ...ev].join(' · ');
}

function analyzeDay(cfg, bars) {
  const last = bars[bars.length - 1];
  const R = { symbol: cfg.sym, resolution: 'D', now: last[0] + 86400 * 7, bars, status: 'closed', isLog: false, studies: [],
    info: { tick: cfg.tick, type: cfg.type, desc: cfg.name, name: cfg.sym }, mine: [], shapes: 0, last: null, can: { success: true } };
  const F = analyze(R, null);
  const ma = p => { const l = F.movingAverages.lines.find(x => x.period === p); return l ? l.value : null; };
  const sb = F.suggested.bull, sr = F.suggested.bear, ic = F.ichimoku || {};
  const row = {
    date: F.chart.lastBar, open: last[1], high: last[2], low: last[3], close: F.chart.price,
    sma20: ma(20), sma60: ma(60), sma120: ma(120), sma200: ma(200), rsi14: F.momentum.rsi14,
    tenkan: ic.tenkan ?? null, kijun: ic.kijun ?? null, cloudTop: ic.cloudTop ?? null, cloudBottom: ic.cloudBottom ?? null,
    bullConfirm: F.confirm.bull.price, bullConfirmKind: F.confirm.bull.kind, bearConfirm: F.confirm.bear.price, bearConfirmKind: F.confirm.bear.kind,
    bullSignal: sb.signal, bearSignal: sr.signal,
    bullT1: sb.targets[0] ?? null, bullT2: sb.targets[1] ?? null, bullT3: sb.targets[2] ?? null,
    bearT1: sr.targets[0] ?? null, bearT2: sr.targets[1] ?? null, bearT3: sr.targets[2] ?? null,
    bullTargetsAre: sb.targetsAre.join(' / '), bearTargetsAre: sr.targetsAre.join(' / '),
    scoreUp: 0, scoreDown: 0, scoreNeutral: 0,
  };
  for (const [name, mark] of F.score.rows) { const k = KEYS[name]; if (k) row[k] = VAL[mark]; if (mark === '🟢') row.scoreUp++; else if (mark === '🔴') row.scoreDown++; else row.scoreNeutral++; }
  row.scoreNet = row.scoreUp - row.scoreDown;
  return row;
}

for (const cfg of SYMBOLS) {
  const file = path.join(ROOT, 'history', 'analysis_' + cfg.sym + '.json');
  let hist = [];
  if (!rebuild && fs.existsSync(file)) hist = JSON.parse(fs.readFileSync(file, 'utf8'));
  const have = new Set(hist.map(r => r.date));
  const all = loadBars(cfg.sym);
  let added = 0;
  for (let i = MIN_BARS - 1; i < all.length; i++) {
    if (have.has(all[i].date)) continue;
    const row = analyzeDay(cfg, all.slice(0, i + 1).map(x => x.bar));
    const prev = hist.filter(r => r.date < row.date).pop();
    row.verdict = verdictLine(row, prev, cfg.tick);
    row.recorded = rebuild || !fs.existsSync(file) ? 'backfill' : 'daily';
    row.engine = ENGINE;
    hist.push(row); hist.sort((a, b) => a.date < b.date ? -1 : 1); added++;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(hist, null, 0).replace(/\},\{/g, '},\n{') + '\n');
  // 대시보드에 올리는 파일: 같은 행 + 만든 코드 (out/dash_<종목>.json)
  const meta = [
    { label: '종목', value: cfg.sym + ' ' + cfg.name },
    { label: '입력', value: 'data/' + cfg.sym + '.csv (저장소 kmkk21/market-daily-data, 매일 07:30 KST 갱신)' },
    { label: '계산 규칙', value: ENGINE + ' 엔진의 계산 부분(scripts/engine/ca_core.mjs). ' + MIN_BARS + '봉이 쌓인 날부터, 그날까지의 봉만으로 계산. 옵션 데이터는 점수에서 뺌.' },
    { label: 'analyze.mjs', value: fs.readFileSync(import.meta.filename, 'utf8'), type: 'code', lang: 'javascript' },
  ];
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'out', 'dash_' + cfg.sym + '.json'), JSON.stringify({ rows: hist, meta }));
  console.log(cfg.sym, 'rows', hist.length, 'added', added, 'last', hist.at(-1)?.date);
}
