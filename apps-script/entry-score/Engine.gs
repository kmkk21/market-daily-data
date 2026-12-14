// 자동 생성 파일: 직접 고치지 마세요.
// 원본: scripts/engine/ca_core.mjs (매일 분석 엔진). 다시 만들기: node apps-script/entry-score/build-engine.mjs
// 저장소에 매일 분석이 없는 종목도 아침 분석과 같은 규칙으로 확정선·근거 점수를 계산하려고 넣었다.
var CA_ENGINE = (function () {
// chart-analysis 엔진 v1.0.0(ca.mjs)의 계산 부분(계산 도구, analyze, 옵션 데이터)을 그대로 옮긴 것.
// TradingView 연결·작도 코드는 뺐다. 규칙이 TradingView에서 돌린 분석과 같아야 하므로 계산식은 고치지 않는다.
const fail = (error, message) => { throw Object.assign(new Error(message), { code: error }); };
const getJson = async (url, ms = 3000) => (await fetch(url, { signal: AbortSignal.timeout(ms) })).json();
// ───────── 계산 도구 ─────────
const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const last = a => a[a.length - 1];
function sma(a, n) { const o = Array(a.length).fill(null); let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) o[i] = s / n; } return o; }
function ema(a, n, k = 2 / (n + 1)) { const o = Array(a.length).fill(null); if (a.length < n) return o; let e = avg(a.slice(0, n)); o[n - 1] = e; for (let i = n; i < a.length; i++) { e = a[i] * k + e * (1 - k); o[i] = e; } return o; }
const rma = (a, n) => ema(a, n, 1 / n);
const atr = (B, n) => rma(B.map((b, i) => i ? Math.max(b.h - b.l, Math.abs(b.h - B[i - 1].c), Math.abs(b.l - B[i - 1].c)) : b.h - b.l), n);
function rsi(c, n = 14) { const up = [], dn = []; for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1]; up.push(Math.max(d, 0)); dn.push(Math.max(-d, 0)); } const u = rma(up, n), d = rma(dn, n); return c.map((_, i) => i < n || u[i - 1] == null ? null : d[i - 1] === 0 ? 100 : 100 - 100 / (1 + u[i - 1] / d[i - 1])); }
function macdHist(c) { const a = ema(c, 12), b = ema(c, 26), m = c.map((_, i) => b[i] == null ? null : a[i] - b[i]), st = m.findIndex(x => x != null); if (st < 0) return m; const sg = ema(m.slice(st), 9); return m.map((x, i) => x == null || sg[i - st] == null ? null : x - sg[i - st]); }
function swings(B, n) { // 앞뒤 n봉 중 최고·최저
  const out = [];
  for (let i = n; i < B.length - n; i++) { let hi = true, lo = true; for (let k = 1; k <= n; k++) { if (B[i].h <= B[i - k].h || B[i].h < B[i + k].h) hi = false; if (B[i].l >= B[i - k].l || B[i].l > B[i + k].l) lo = false; } if (hi) out.push({ i, t: B[i].t, p: B[i].h, k: 'H' }); if (lo) out.push({ i, t: B[i].t, p: B[i].l, k: 'L' }); }
  return out;
}
const tfSec = r => { const m = /^(\d*)([SDWM]?)$/.exec(r) || [0, '1', 'D']; return ({ '': 60, S: 1, D: 86400, W: 604800, M: 2629800 })[m[2]] * (+m[1] || 1); };
function resample(B, sec) { // 상위 시간봉으로 묶기
  const [name, key] = sec < 3600 ? ['1시간봉', t => Math.floor(t / 3600)] : sec < 14400 ? ['4시간봉', t => Math.floor(t / 14400)] : sec < 86400 ? ['일봉', t => Math.floor(t / 86400)] : sec < 604800 ? ['주봉', t => Math.floor((t / 86400 + 3) / 7)] : ['월봉', t => { const d = new Date(t * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); }];
  const out = []; let k = null;
  for (const b of B) { const kk = key(b.t); if (kk !== k) { out.push({ ...b }); k = kk; } else { const q = last(out); q.h = Math.max(q.h, b.h); q.l = Math.min(q.l, b.l); q.c = b.c; q.v += b.v; } }
  return { name, bars: out };
}
function maPlan(studies) { // 어떤 이동평균·일목 지표를 쓰고, 켜고, 추가할지 (5장 12번 규칙)
  const isMA = s => /^(moving average|simple moving average|moving average simple|sma|moving average exponential|exponential moving average|ema)$/i.test(s.name.trim()) && s.nums.length;
  const all = studies.filter(isMA).map(s => ({ id: s.id, type: /exponential|^ema$/i.test(s.name.trim()) ? 'EMA' : 'SMA', period: s.nums[0], visible: s.visible }));
  const uniq = l => { const seen = new Set(); return l.filter(m => !seen.has(m.type + m.period) && seen.add(m.type + m.period)).sort((a, b) => a.period - b.period); };
  const ich = studies.find(s => /^ichimoku cloud$/i.test(s.name.trim())), jobs = [];
  if (!ich) jobs.push({ study: 'Ichimoku Cloud', what: '일목균형표' }); else if (!ich.visible) jobs.push({ id: ich.id, what: '일목균형표' });
  const vis = all.filter(m => m.visible), COL = { 20: '#CE93D8', 60: '#BA68C8', 120: '#AB47BC', 200: '#8E24AA' };
  let use, source;
  if (vis.length) { use = uniq(vis); source = '차트에 보이는 지표'; }
  else if (all.length) { // 숨겨진 것 중 기간이 겹치지 않게 최대 4개. 20·60·120·200에 가까운 것부터, 한 종류로 맞춘다
    const pick = type => { const pool = uniq(all.filter(m => m.type === type)), got = []; for (const target of [60, 200, 20, 120]) { const c = pool.filter(m => !got.includes(m)).sort((a, b) => Math.abs(a.period - target) - Math.abs(b.period - target))[0]; if (c) got.push(c); } return got; };
    const e = pick('EMA'), s = pick('SMA'); use = e.length >= s.length ? e : s; source = '숨겨져 있던 지표를 켬';
    for (const m of use) jobs.push({ id: m.id, what: m.type + ' ' + m.period }); use = uniq(use);
  } else { use = [20, 60, 120, 200].map(p => ({ type: 'SMA', period: p })); source = '새로 추가';
    for (const p of [60, 200, 20, 120]) jobs.push({ study: 'Moving Average', period: p, color: COL[p], width: p === 200 ? 2 : 1, what: 'SMA ' + p }); }
  return { use, source, jobs, ichNums: ich ? ich.nums : [] };
}

// ───────── 분석 (3장의 항목과 기준값) ─────────
function analyze(R, optInfo) {
  const sec = tfSec(R.resolution), tick = R.info.tick || 0.01, dec = Math.max(0, Math.min(8, Math.round(-Math.log10(tick))));
  const P = x => x == null || !isFinite(x) ? null : +(+x).toFixed(dec), r2 = x => x == null || !isFinite(x) ? null : +x.toFixed(2);
  const D = t => new Date(t * 1000).toISOString().slice(0, sec < 86400 ? 16 : 10).replace('T', ' ');
  const raw = R.bars.map(b => ({ t: b[0], o: b[1], h: b[2], l: b[3], c: b[4], v: b[5] || 0 })), n0 = raw.length;
  if (n0 < 120) fail('few_bars', '차트에 로드된 봉이 ' + n0 + '개뿐입니다(120개 이상 필요). 차트를 왼쪽으로 끌어 과거 봉을 더 불러온 뒤 다시 요청해 달라고 안내하세요.');
  const lastT = raw[n0 - 1].t, price = raw[n0 - 1].c, lastOpen = R.now < lastT + sec && !/out|holiday|close/i.test(R.status || '');
  const mv = med(raw.slice(-50).map(b => b.v));
  const C = mv > 0 ? raw.filter((b, i) => i === n0 - 1 || b.v >= mv * 0.1) : raw; // 짧은 세션 봉 제거
  const n = C.length, nB = lastOpen ? n - 1 : n; // nB = 끝난 봉의 개수 (종가 판정은 끝난 봉만)
  const a14 = last(atr(C, 14)), a50 = last(atr(C, 50)), a100 = last(atr(C, 100)) || a50;
  const pct = p => r2((p / price - 1) * 100), inR = (p, k = 8) => Math.abs(p - price) <= k * a50, pt = s => ({ date: D(s.t), price: P(s.p), t: s.t });
  const F = { chart: { symbol: R.symbol, resolution: R.resolution, name: R.info.desc, price: P(price), lastBar: D(lastT), lastBarStillOpen: lastOpen, bars: n0, logScale: R.isLog, tick,
    volume: mv > 0 ? ((R.info.type === 'cfd' || R.info.volType === 'tick') ? '틱 거래량(실제 체결량 아님)' : '실제 거래량' + (R.info.volType === 'quote' ? '(금액 기준)' : '')) : '거래량 데이터 없음' },
    atr: { atr14: P(a14), atr50: P(a50), atr100: P(a100) } };

  // 1~3 시장 구조, CHoCH/BOS, 확정선
  const s3 = swings(C, 3), s5 = swings(C, 5); let pH = null, pL = null;
  for (const s of s3) { if (s.k === 'H') { s.label = pH == null ? 'H' : s.p > pH ? 'HH' : 'LH'; pH = s.p; } else { s.label = pL == null ? 'L' : s.p > pL ? 'HL' : 'LL'; pL = s.p; } }
  const ev = []; { let trend = 0, hi = null, lo = null, k = 0;
    for (let i = 0; i < nB; i++) { while (k < s3.length && s3[k].i + 3 <= i) { const s = s3[k++]; if (s.k === 'H') hi = { ...s }; else lo = { ...s }; }
      if (hi && !hi.x && C[i].c > hi.p) { ev.push({ type: trend < 0 ? 'CHoCH' : 'BOS', dir: '↑', date: D(C[i].t), level: P(hi.p), t: C[i].t, _lt: hi.t }); trend = 1; hi.x = 1; }
      if (lo && !lo.x && C[i].c < lo.p) { ev.push({ type: trend > 0 ? 'CHoCH' : 'BOS', dir: '↓', date: D(C[i].t), level: P(lo.p), t: C[i].t, _lt: lo.t }); trend = -1; lo.x = 1; } } }
  const lh = s3.filter(s => s.k === 'H').pop(), ll = s3.filter(s => s.k === 'L').pop();
  if (!lh || !ll) fail('few_bars', '스윙을 찾을 수 없습니다. 과거 봉을 더 불러온 뒤 다시 요청해 달라고 안내하세요.');
  const extreme = (from, up) => { let x = from; for (let i = from; i < n; i++) if (up ? C[i].h > C[x].h : C[i].l < C[x].l) x = i; return x; };
  let bull = { price: P(lh.p), date: D(lh.t), kind: '마지막 ' + lh.label, t: lh.t }, bear = { price: P(ll.p), date: D(ll.t), kind: '마지막 ' + ll.label, t: ll.t };
  if (price >= lh.p || C.slice(lh.i + 1, nB).some(b => b.c > lh.p)) { const x = extreme(lh.i, true); bull = { price: P(C[x].h), date: D(C[x].t), kind: '진행 중 고점(임시)', t: C[x].t }; }
  if (price <= ll.p || C.slice(ll.i + 1, nB).some(b => b.c < ll.p)) { const x = extreme(ll.i, false); bear = { price: P(C[x].l), date: D(C[x].t), kind: '진행 중 저점(임시)', t: C[x].t }; }
  bull.distPct = pct(bull.price); bear.distPct = pct(bear.price);
  F.structure = { lastHigh: lh.label, lastLow: ll.label, swings: s3.slice(-15).map(s => ({ date: D(s.t), price: P(s.p), label: s.label, t: s.t, _k: s.k })), events: ev.slice(-3) };
  F.confirm = { bull, bear };

  // 4 지지·저항 구간
  { const pts = s5.filter(s => s.i >= n - 300).sort((a, b) => a.p - b.p), cl = []; let c = null;
    for (const s of pts) { if (c && s.p - c.lo <= 0.6 * a50) { c.hi = s.p; c.m.push(s); } else cl.push(c = { lo: s.p, hi: s.p, m: [s] }); }
    const zs = cl.map(z => { const li = Math.max(...z.m.map(s => s.i)); let lo = z.lo, hi = z.hi; if (hi - lo < 0.15 * a50) { const mid = (hi + lo) / 2; lo = mid - 0.075 * a50; hi = mid + 0.075 * a50; } let side = 0, cross = 0; for (let i = li + 1; i < nB; i++) { const sd = C[i].c > hi ? 1 : C[i].c < lo ? -1 : 0; if (sd && side && sd !== side) cross++; if (sd) side = sd; } // 마지막으로 닿은 뒤 종가가 구간을 가로지른 횟수
      return { lo: P(lo), hi: P(hi), touches: z.m.length, lastTouch: D(C[li].t), closesThroughSince: cross, score: r2(z.m.length * 2 + 3 * li / n - cross), t: C[li].t }; }).filter(z => inR((z.lo + z.hi) / 2));
    const pick = l => { const m = l.filter(z => z.touches >= 2 && z.closesThroughSince < 3), m2 = l.filter(z => z.closesThroughSince < 3); return (m.length ? m : m2.length ? m2 : l).sort((a, b) => b.score - a.score).slice(0, 2); };
    F.zones = { above: pick(zs.filter(z => (z.lo + z.hi) / 2 > price)).sort((a, b) => a.lo - b.lo), below: pick(zs.filter(z => (z.lo + z.hi) / 2 <= price)).sort((a, b) => b.hi - a.hi) }; }

  // 5 추세선 (로그 눈금이면 로그 가격으로)
  { const f = R.isLog ? Math.log : x => x, g = R.isLog ? Math.exp : x => x, tol = R.isLog ? 0.35 * a50 / price : 0.35 * a50, cand = [];
    for (const kind of ['L', 'H']) { const S = s5.filter(s => s.k === kind && s.i >= n - 300);
      for (let a = 0; a < S.length; a++) for (let b = a + 1; b < S.length; b++) { const A = S[a], Z = S[b]; if (Z.i - A.i < 10) continue; const sl = (f(Z.p) - f(A.p)) / (Z.i - A.i), at = i => f(A.p) + sl * (i - A.i);
        let touches = 0, breaks = 0; for (const s of S) if (s.i >= A.i && Math.abs(f(s.p) - at(s.i)) <= tol) touches++;
        for (let i = A.i; i < nB; i++) { const d = f(C[i].c) - at(i); if (kind === 'L' ? d < -tol : d > tol) breaks++; }
        const now = g(at(n - 1)); if (touches < 3 || breaks > 3 || !inR(now)) continue;
        cand.push({ kind, up: sl > 0, span: n - 1 - A.i, touches, breaks, now: P(now), distPct: pct(now), from: pt(A), to: pt(Z), score: touches * 2 - breaks + (n - 1 - A.i) / 100, _in15: g(at(n - 1 + 15)) }); } }
    const best = l => l.sort((a, b) => b.score - a.score)[0] || null;
    const long = best(cand.filter(c => c.span >= 100)), short = best(cand.filter(c => c.span >= 15 && c.span < 100 && (!long || c.up !== long.up)));
    if (long) long.name = '장기 추세선'; if (short) short.name = '단기 ' + (short.up ? '상승 ' : '하락 ') + (short.kind === 'L' ? '지지선' : '저항선');
    const out = t => t && { name: t.name, role: t.kind === 'L' ? '저점을 이은 선(지지)' : '고점을 이은 선(저항)', direction: t.up ? '상승' : '하락', from: t.from, to: t.to, touches: t.touches, closesBeyond: t.breaks, valueNow: t.now, distPct: t.distPct, _in15: t._in15 };
    F.trendlines = { long: out(long), short: out(short) }; }

  // 기준 구간, 6 피보나치 되돌림, 7 확장
  let anc; { const from = Math.max(0, n - 250); let hi = from, lo = from; for (let i = from; i < n; i++) { if (C[i].h > C[hi].h) hi = i; if (C[i].l < C[lo].l) lo = i; }
    const a = Math.max(hi, lo), aHigh = hi > lo, mk = (i, high) => ({ date: D(C[i].t), price: P(high ? C[i].h : C[i].l), kind: high ? '고점' : '저점', t: C[i].t, i });
    if (a >= n - 10) { const f2 = Math.max(0, a - 250); let x = f2; for (let i = f2; i < a; i++) if (aHigh ? C[i].l < C[x].l : C[i].h > C[x].h) x = i; anc = { from: mk(x, !aHigh), to: mk(a, aHigh) }; }
    else { let b = a + 1; for (let i = a + 1; i < n; i++) if (aHigh ? C[i].l < C[b].l : C[i].h > C[b].h) b = i; anc = { from: mk(a, aHigh), to: mk(b, !aHigh) }; } }
  F.anchor = { from: anc.from, to: anc.to, fib: [0.382, 0.5, 0.618].map(r => ({ ratio: r, price: P(anc.to.price + (anc.from.price - anc.to.price) * r) })) };
  { const zz = []; for (const s of s3) { const q = last(zz); if (q && q.k === s.k) { if (s.k === 'H' ? s.p > q.p : s.p < q.p) zz[zz.length - 1] = s; } else zz.push(s); }
    const ext = up => { for (let j = zz.length - 1; j >= Math.max(2, zz.length - 6); j--) { const a = zz[j - 2], b = zz[j - 1], c = zz[j]; if (!(up ? c.k === 'L' && c.p > a.p : c.k === 'H' && c.p < a.p)) continue;
      const lv = [0.618, 1, 1.618].map(k => ({ ratio: k, price: P(c.p + (b.p - a.p) * k) })).filter(x => (up ? x.price > price : x.price < price) && !C.slice(c.i).some(q => up ? q.h >= x.price : q.l <= x.price));
      return lv.length ? { A: pt(a), B: pt(b), C: pt(c), levels: lv, t: c.t } : null; } return null; };
    F.extension = { up: ext(true), down: ext(false) }; }

  // 8 FVG (아직 다 메워지지 않은 것만. 남은 부분을 구간으로 쓴다)
  { const out = [];
    for (let i = Math.max(2, nB - 1500); i < nB; i++) { let lo, hi, up; if (C[i].l > C[i - 2].h) { lo = C[i - 2].h; hi = C[i].l; up = true; } else if (C[i].h < C[i - 2].l) { lo = C[i].h; hi = C[i - 2].l; up = false; } else continue;
      for (let j = i + 1; j < n && hi > lo; j++) { if (up) hi = Math.min(hi, Math.max(lo, C[j].l)); else lo = Math.max(lo, Math.min(hi, C[j].h)); if (up ? C[j].l <= lo : C[j].h >= hi) { hi = lo; } }
      if (hi - lo >= 0.25 * a50 && Math.min(Math.abs(lo - price), Math.abs(hi - price)) <= 4 * a50) out.push({ lo: P(lo), hi: P(hi), date: D(C[i - 1].t), side: lo > price ? '위(상승 목표 후보)' : hi < price ? '아래(하락 목표 후보)' : '현재가가 안에 있음', t: C[i - 2].t, _d: Math.min(Math.abs(lo - price), Math.abs(hi - price)) }); }
    F.fvg = out.sort((a, b) => a._d - b._d).slice(0, 6); }

  // 9 거래량 프로파일 (기준 구간 시작 → 현재)
  F.volumeProfile = null;
  { const seg = C.filter(b => b.t >= anc.from.t), tot = seg.reduce((s, b) => s + b.v, 0);
    if (tot > 0 && seg.length > 5) { const lo = Math.min(...seg.map(b => b.l)), hi = Math.max(...seg.map(b => b.h)), step = Math.max(0.15 * a50, (hi - lo) / 400), nb = Math.max(1, Math.ceil((hi - lo) / step)), bins = Array(nb).fill(0);
      for (const b of seg) { const i0 = Math.min(nb - 1, Math.floor((b.l - lo) / step)), i1 = Math.min(nb - 1, Math.floor((b.h - lo) / step)); for (let i = i0; i <= i1; i++) bins[i] += b.v / (i1 - i0 + 1); }
      const mx = Math.max(...bins), pi = bins.indexOf(mx); let a = pi, b = pi, acc = mx;
      while (acc < tot * 0.7 && (a > 0 || b < nb - 1)) { const dn = a > 0 ? bins[a - 1] : -1, up = b < nb - 1 ? bins[b + 1] : -1; if (up >= dn) acc += bins[++b]; else acc += bins[--a]; }
      const runs = ok => { const o = []; let s = -1; for (let i = 0; i <= nb; i++) { const y = i < nb && ok(bins[i]); if (y && s < 0) s = i; if (!y && s >= 0) { o.push([P(lo + s * step), P(lo + i * step)]); s = -1; } } return o.filter(x => inR((x[0] + x[1]) / 2, 4)).sort((x, y) => Math.abs((x[0] + x[1]) / 2 - price) - Math.abs((y[0] + y[1]) / 2 - price)).slice(0, 3); };
      F.volumeProfile = { poc: P(lo + (pi + 0.5) * step), val: P(lo + a * step), vah: P(lo + (b + 1) * step), hvn: runs(v => v >= mx * 0.5), lvn: runs(v => v <= mx * 0.2) }; } }

  // 10 유동성, 11 스윕 습관
  { const liq = k => { const out = [], S = s3.filter(s => s.k === k && s.i >= n - 300), after = (i, lv) => C.slice(i + 1).some(b => k === 'H' ? b.h > lv : b.l < lv);
      for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) { if (Math.abs(S[i].p - S[j].p) > 0.12 * a50) continue; const lv = k === 'H' ? Math.max(S[i].p, S[j].p) : Math.min(S[i].p, S[j].p); if (!after(S[j].i, lv)) out.push({ price: P(lv), date: D(S[j].t), kind: k === 'H' ? '동일 고점' : '동일 저점', t: S[i].t }); }
      for (const s of s5.filter(s => s.k === k && s.i >= n - 300)) if (!after(s.i, s.p)) out.push({ price: P(s.p), date: D(s.t), kind: k === 'H' ? '안 뚫린 고점' : '안 뚫린 저점', t: s.t });
      const res = []; for (const x of out.filter(x => (k === 'H' ? x.price > price : x.price < price) && inR(x.price)).sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))) if (!res.some(y => Math.abs(y.price - x.price) <= 0.3 * a50)) res.push({ ...x, distPct: pct(x.price) });
      return res.slice(0, 2); };
    F.liquidity = { bsl: liq('H'), ssl: liq('L') };
    let up = 0, dn = 0; for (let i = Math.max(20, nB - 100); i < nB; i++) { const w = C.slice(i - 20, i), mh = Math.max(...w.map(b => b.h)), ml = Math.min(...w.map(b => b.l)); if (C[i].h > mh && C[i].c < mh) up++; if (C[i].l < ml && C[i].c > ml) dn++; }
    F.sweeps = { last100bars: { highSweptThenClosedBack: up, lowSweptThenClosedBack: dn } }; }

  // 12 모멘텀
  const cc = C.map(b => b.c), R14 = rsi(cc), MH = macdHist(cc);
  { const at = k => s5.filter(s => s.k === k && s.i >= n - 120).slice(-2).map(s => ({ date: D(s.t), price: P(s.p), rsi: r2(R14[s.i]), i: s.i }));
    const lows = at('L'), highs = at('H'); let div = null;
    if (lows.length === 2 && lows[1].i >= n - 15 && lows[1].price < lows[0].price && lows[1].rsi > lows[0].rsi) div = '상승 다이버전스(가격 저점은 낮아졌는데 RSI 저점은 높아짐)';
    if (highs.length === 2 && highs[1].i >= n - 15 && highs[1].price > highs[0].price && highs[1].rsi < highs[0].rsi) div = '하락 다이버전스(가격 고점은 높아졌는데 RSI 고점은 낮아짐)';
    const rv = R14[n - 1]; F.momentum = { rsi14: r2(rv), rsiState: rv <= 30 ? '과매도' : rv >= 70 ? '과매수' : '보통', rsiLow20bars: r2(Math.min(...R14.slice(-20).filter(x => x != null))), rsiAtLastLows: lows, rsiAtLastHighs: highs, divergence: div, macdHist: P(MH[n - 1]), macdHist3BarsAgo: P(MH[n - 4]) }; }

  // 13 이동평균선 (차트의 지표와 같은 종류·기간, 봉을 빼지 않고 계산)
  const rc = raw.map(b => b.c), mp = maPlan(R.studies); let maS, maM, maL;
  { const lines = mp.use.map(m => { const a = (m.type === 'EMA' ? ema : sma)(rc, m.period), v = a[n0 - 1], v10 = a[n0 - 11]; if (v == null) return null; let touch = 0; for (let i = Math.max(0, n0 - 60); i < n0; i++) if (a[i] != null && raw[i].l <= a[i] && raw[i].h >= a[i]) touch++;
      return { name: m.type + ' ' + m.period, period: m.period, value: P(v), distPct: pct(v), slope10BarsPct: v10 ? r2((v / v10 - 1) * 100) : null, barsTouchedInLast60: touch, _a: a }; }).filter(Boolean).sort((a, b) => a.period - b.period);
    const near = t => [...lines].sort((a, b) => Math.abs(a.period - t) - Math.abs(b.period - t))[0];
    maS = lines[0]; maM = near(60); maL = near(200);
    const vals = lines.map(l => l.value), desc = vals.every((v, i) => !i || v < vals[i - 1]), asc = vals.every((v, i) => !i || v > vals[i - 1]);
    let cross = null; if (maS && maM && maS !== maM) for (let i = n0 - 1; i > Math.max(1, n0 - 250); i--) { const d1 = maS._a[i] - maM._a[i], d0 = maS._a[i - 1] - maM._a[i - 1]; if (maM._a[i - 1] == null) break; if (d1 > 0 !== d0 > 0) { cross = { type: d1 > 0 ? '골든크로스' : '데드크로스', lines: maS.name + ' × ' + maM.name, barsAgo: n0 - 1 - i, date: D(raw[i].t), price: P(raw[i].c) }; break; } }
    const ab = lines.filter(l => price > l.value).length;
    F.movingAverages = { source: mp.source, lines, shortLine: maS && maS.name, midLine: maM && maM.name, longLine: maL && maL.name, arrangement: lines.length < 2 ? '판단 불가' : desc ? '정배열' : asc ? '역배열' : '혼조', priceVsLines: !lines.length ? null : ab === lines.length ? '이평선들의 위' : ab === 0 ? '이평선들의 아래' : '이평선들 사이', lastCross: cross }; }

  // 상위 시간봉
  { const h = resample(raw, sec), hc = h.bars.map(b => b.c), e10 = last(ema(hc, 10)), e20 = last(ema(hc, 20)), hs = swings(h.bars, 2), lv = [];
    for (const s of hs) if (!h.bars.slice(s.i + 1).some(b => s.k === 'H' ? b.h > s.p : b.l < s.p) && inR(s.p) && (s.k === 'H' ? s.p > price : s.p < price)) lv.push({ name: h.name + (s.k === 'H' ? ' 고점' : ' 저점'), price: P(s.p), date: D(s.t), distPct: pct(s.p), t: s.t });
    F.higherTimeframe = { name: h.name, ema10: P(e10), ema20: P(e20), keyLevel: lv.sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))[0] || null }; }

  // 14 거래량, 15 변동성, 16 조정 통계
  { const w = C.slice(Math.max(0, nB - 20), nB), up = w.filter(b => b.c >= b.o).reduce((s, b) => s + b.v, 0), dn = w.filter(b => b.c < b.o).reduce((s, b) => s + b.v, 0), a50v = avg(C.slice(Math.max(0, nB - 50), nB).map(b => b.v));
    F.volume = mv > 0 ? { upVsDownLast20: dn ? r2(up / dn) : null, climaxBars: w.filter(b => b.v >= 1.8 * a50v).map(b => ({ date: D(b.t), timesAverage: r2(b.v / a50v), direction: b.c >= b.o ? '상승봉' : '하락봉' })) } : null;
    const m20 = sma(cc, 20), bw = cc.map((_, i) => { if (m20[i] == null) return null; const s = cc.slice(i - 19, i + 1), sd = Math.sqrt(avg(s.map(x => (x - m20[i]) ** 2))); return 4 * sd / m20[i] * 100; }), hist = bw.slice(-120).filter(x => x != null);
    F.volatility = { atr14VsAtr100: r2(a14 / a100), state: a14 > a100 * 1.15 ? '확대' : a14 < a100 * 0.85 ? '축소' : '보통', bollingerWidthPct: r2(last(bw)), bollingerWidthPercentileIn120Bars: Math.round(100 * hist.filter(x => x <= last(bw)).length / hist.length) };
    const deps = []; let peak = C[0].h, trough = null; for (const b of C) { if (b.h >= peak) { if (trough != null && 1 - trough / peak >= 0.07) deps.push(r2((1 - trough / peak) * 100)); peak = b.h; trough = null; } else trough = trough == null ? b.l : Math.min(trough, b.l); }
    const cur = trough != null ? (1 - trough / peak) * 100 : 0;
    F.corrections = { pastDropsOf7pctOrMore: deps.length, medianDepthPct: deps.length ? med(deps) : null, deepestPct: deps.length ? Math.max(...deps) : null, recentDepthsPct: deps.slice(-5), nowBelowLastPeakPct: r2((1 - price / peak) * 100), lowestPointOfThisDropPct: r2(cur) }; }

  // 17 패턴 (이중바닥·이중천장 후보)
  F.pattern = null;
  { for (const k of ['L', 'H']) { const S = s5.filter(s => s.k === k && s.i >= n - 120); for (let j = S.length - 1; j > 0 && !F.pattern; j--) for (let i = j - 1; i >= 0; i--) { if (S[j].i - S[i].i < 10 || Math.abs(S[j].p - S[i].p) > 0.5 * a50) continue; const mid = C.slice(S[i].i, S[j].i + 1), neck = k === 'L' ? Math.max(...mid.map(b => b.h)) : Math.min(...mid.map(b => b.l)), base = k === 'L' ? Math.min(S[i].p, S[j].p) : Math.max(S[i].p, S[j].p);
      if (k === 'L' ? price > base && price < neck : price < base && price > neck) { F.pattern = { type: k === 'L' ? '이중바닥 후보' : '이중천장 후보', points: [pt(S[i]), pt(S[j])], neckline: P(neck), measuredTarget: P(neck + (neck - base)), note: '넥라인을 종가로 넘어야 완성' }; break; } } } }

  // 20 일목균형표 (차트의 지표 설정, 봉을 빼지 않고 계산)
  { const [cv = 9, bs = 26, sb = 52, dp = 26] = mp.ichNums, mid = (i, k) => { if (i < k - 1) return null; let h = -Infinity, l = Infinity; for (let j = i - k + 1; j <= i; j++) { h = Math.max(h, raw[j].h); l = Math.min(l, raw[j].l); } return (h + l) / 2; };
    const e = n0 - 1, tk = mid(e, cv), kj = mid(e, bs), sA = i => (mid(i, cv) + mid(i, bs)) / 2, sB = i => mid(i, sb), ci = e - (dp - 1), A = sA(ci), B2 = sB(ci), top = Math.max(A, B2), bot = Math.min(A, B2);
    const pos = price > top ? '구름 위' : price < bot ? '구름 아래' : '구름 안'; let cross = null, twist = null;
    for (let i = e; i > e - 120 && i > bs; i--) if ((mid(i, cv) > mid(i, bs)) !== (mid(i - 1, cv) > mid(i - 1, bs))) { cross = e - i; break; }
    for (let k = 1; k < dp; k++) if ((sA(ci + k) > sB(ci + k)) !== (sA(ci + k - 1) > sB(ci + k - 1))) { twist = k; break; }
    const past = raw[e - (dp - 1)].c, b3 = pos === '구름 위' && tk > kj && price > past, s3x = pos === '구름 아래' && tk < kj && price < past;
    F.ichimoku = sB(ci) == null ? null : { settings: [cv, bs, sb, dp].join(' / '), tenkan: P(tk), kijun: P(kj), cloudTop: P(top), cloudBottom: P(bot), pricePosition: pos, cloudThicknessInAtr50: r2((top - bot) / a50), cloudColor: A >= B2 ? '양운' : '음운', tenkanVsKijun: tk > kj ? '전환선이 기준선 위' : tk < kj ? '전환선이 기준선 아래' : '같음', barsSinceTkCross: cross, laggingSpanVsPrice26BarsAgo: price > past ? '위' : '아래', cloudTwistInBars: twist, threeSignals: b3 ? '삼역호전' : s3x ? '삼역역전' : null }; }

  // 21 캔들 패턴, 22 예상 변동 폭, 23 세션 레벨
  { const e = lastOpen ? n0 - 1 : n0, key = [bull.price, bear.price, ...F.zones.above.flatMap(z => [z.lo, z.hi]), ...F.zones.below.flatMap(z => [z.lo, z.hi]), ...F.movingAverages.lines.map(l => l.value), ...(F.ichimoku ? [F.ichimoku.cloudTop, F.ichimoku.cloudBottom] : [])], out = [];
    for (let i = Math.max(1, e - 3); i < e; i++) { const b = raw[i], p = raw[i - 1], body = Math.abs(b.c - b.o), rg = b.h - b.l || tick, upW = b.h - Math.max(b.c, b.o), dnW = Math.min(b.c, b.o) - b.l, names = [];
      if (body <= rg * 0.1) names.push('도지'); else { if (dnW >= body * 2 && upW <= body) names.push('망치형'); if (upW >= body * 2 && dnW <= body) names.push('유성형'); }
      if (b.c > b.o && p.c < p.o && b.c >= p.o && b.o <= p.c) names.push('상승 장악형'); if (b.c < b.o && p.c > p.o && b.c <= p.o && b.o >= p.c) names.push('하락 장악형');
      const nearKey = key.some(k => b.l - 0.5 * a50 <= k && k <= b.h + 0.5 * a50); for (const nm of names) out.push({ date: D(b.t), name: nm, atKeyLevel: nearKey }); }
    F.candles = out.filter(x => x.atKeyLevel);
    F.expectedMove = { oneBar: P(a14), fiveBars: P(a14 * Math.sqrt(5)), rangeFiveBars: [P(price - a14 * Math.sqrt(5)), P(price + a14 * Math.sqrt(5))], barsToBullConfirm: r2((bull.price - price) / a14), barsToBearConfirm: r2((price - bear.price) / a14) };
    F.session = null;
    if (sec < 86400) { const day = t => Math.floor(t / 86400), today = day(lastT), prev = raw.filter(b => day(b.t) < today), pd = prev.length ? day(last(prev).t) : null, pb = prev.filter(b => day(b.t) === pd), wk = t => Math.floor((t / 86400 + 3) / 7), wb = raw.find(b => wk(b.t) === wk(lastT));
      if (pb.length) F.session = { prevDayHigh: P(Math.max(...pb.map(b => b.h))), prevDayLow: P(Math.min(...pb.map(b => b.l))), weekOpen: wb ? P(wb.o) : null, note: 'UTC 날짜 기준' }; } }

  // 18 옵션
  F.options = optInfo || null;

  // 근거 점수판 (규칙 고정)
  { const rows = [], J = (b, s) => b ? '🟢' : s ? '🔴' : '🟡', ht = F.higherTimeframe, ic = F.ichimoku, mo = F.momentum, vp = F.volumeProfile, f = fmtFn(tick);
    rows.push(['큰 흐름 (구조)', J(lh.label === 'HH' && ll.label === 'HL', lh.label === 'LH' && ll.label === 'LL'), '최근 스윙이 ' + lh.label + ' ' + f(lh.p) + ' · ' + ll.label + ' ' + f(ll.p)]);
    if (ht.ema20 != null) rows.push(['상위 시간봉', J(price > ht.ema20 && ht.ema10 > ht.ema20, price < ht.ema20 && ht.ema10 < ht.ema20), ht.name + ' EMA10 ' + f(ht.ema10) + ' / EMA20 ' + f(ht.ema20)]);
    if (maM && maL) rows.push(['이동평균선', J(price > maM.value && price > maL.value && maM.slope10BarsPct > 0, price < maM.value && price < maL.value && maM.slope10BarsPct < 0), maM.name + ' ' + f(maM.value) + ' · ' + maL.name + ' ' + f(maL.value) + ' · ' + maM.name + ' 기울기 ' + maM.slope10BarsPct + '%']);
    if (ic) rows.push(['일목균형표', J(ic.pricePosition === '구름 위' && ic.tenkan > ic.kijun, ic.pricePosition === '구름 아래' && ic.tenkan < ic.kijun), ic.pricePosition + ' · 전환선 ' + f(ic.tenkan) + ' / 기준선 ' + f(ic.kijun)]);
    if (mo.macdHist != null) rows.push(['힘 (모멘텀)', J(mo.rsi14 >= 55 && mo.macdHist > mo.macdHist3BarsAgo, mo.rsi14 <= 45 && mo.macdHist < mo.macdHist3BarsAgo), 'RSI ' + mo.rsi14 + (mo.rsiState !== '보통' ? '(' + mo.rsiState + ')' : '') + ' · MACD 히스토그램 ' + f(mo.macdHist) + ' (3봉 전 ' + f(mo.macdHist3BarsAgo) + ')']);
    if (F.volume && F.volume.upVsDownLast20 != null) rows.push(['거래량', J(F.volume.upVsDownLast20 >= 1.2, F.volume.upVsDownLast20 <= 0.8), '최근 20봉 상승봉÷하락봉 거래량 ' + F.volume.upVsDownLast20]);
    if (vp) rows.push(['가격 위치', J(price > vp.vah, price < vp.val), '거래가 몰린 구간 ' + f(vp.val) + ' – ' + f(vp.vah) + (price > vp.vah ? '의 위' : price < vp.val ? '의 아래' : '의 안')]);
    if (optInfo && optInfo.gammaFlip) rows.push(['옵션', J(price > optInfo.gammaFlip, price < optInfo.gammaFlip), '감마 플립 ' + f(optInfo.gammaFlip)]);
    const c = e => rows.filter(r => r[1] === e).length; F.score = { rows, total: '상승 ' + c('🟢') + ' · 하락 ' + c('🔴') + ' · 중립 ' + c('🟡'), note: '점수는 근거의 개수일 뿐 확률이 아니다' }; }

  // 가격 사다리 (위에서 아래로)
  { const L = [], add = (p, name) => { if (p != null && isFinite(p)) L.push({ price: P(p), name, distPct: pct(p), far: !inR(p) || undefined }); };
    add(bull.price, '▲ 상승 확정선 (' + bull.kind + ')'); add(bear.price, '▼ 하락 확정선 (' + bear.kind + ')');
    F.zones.above.forEach(z => { add(z.hi, '저항 구간 상단'); add(z.lo, '저항 구간 하단'); }); F.zones.below.forEach(z => { add(z.hi, '지지 구간 상단'); add(z.lo, '지지 구간 하단'); });
    F.fvg.forEach(x => { add(x.hi, 'FVG 상단'); add(x.lo, 'FVG 하단'); }); F.anchor.fib.forEach(x => add(x.price, '되돌림 ' + x.ratio));
    for (const d of ['up', 'down']) if (F.extension[d]) F.extension[d].levels.forEach(x => add(x.price, '확장 ' + x.ratio));
    F.liquidity.bsl.forEach(x => add(x.price, 'BSL (' + x.kind + ')')); F.liquidity.ssl.forEach(x => add(x.price, 'SSL (' + x.kind + ')'));
    if (F.volumeProfile) { add(F.volumeProfile.poc, 'POC'); add(F.volumeProfile.vah, 'VAH'); add(F.volumeProfile.val, 'VAL'); }
    F.movingAverages.lines.forEach(l => add(l.value, l.name)); if (F.ichimoku) { add(F.ichimoku.kijun, '기준선'); add(F.ichimoku.tenkan, '전환선'); add(F.ichimoku.cloudTop, '구름 상단'); add(F.ichimoku.cloudBottom, '구름 하단'); }
    for (const k of ['long', 'short']) if (F.trendlines[k]) add(F.trendlines[k].valueNow, F.trendlines[k].name);
    if (F.higherTimeframe.keyLevel) add(F.higherTimeframe.keyLevel.price, F.higherTimeframe.keyLevel.name);
    if (F.session) { add(F.session.prevDayHigh, '전일 고가'); add(F.session.prevDayLow, '전일 저가'); add(F.session.weekOpen, '이번 주 시가'); }
    if (optInfo) { add(optInfo.callWall, '콜월'); add(optInfo.putWall, '풋월'); add(optInfo.maxPain, '맥스페인'); add(optInfo.gammaFlip, '감마 플립'); }
    if (F.pattern) add(F.pattern.measuredTarget, F.pattern.type + ' 측정 목표');
    L.push({ price: P(price), name: '◀ 지금', distPct: 0 }); F.ladder = L.sort((a, b) => b.price - a.price); }

  // 시나리오 기본값: 신호와 목표를 정해진 규칙으로 고른다(같은 차트면 언제나 같은 가격)
  { const pick = names => F.ladder.filter(x => !x.far && names.some(nm => x.name.indexOf(nm) === 0)), f = fmtFn(tick);
    const SIG = ['저항 구간', '지지 구간', 'SMA', 'EMA', '기준선', '구름', 'VAH', 'VAL'], TGT = ['저항 구간', '지지 구간', 'FVG', 'BSL', 'SSL', '확장', 'VAH', 'VAL', 'POC', '콜월', '풋월', '되돌림', '구름', '기준선'];
    const mk = up => { const c = up ? bull.price : bear.price, d = up ? 1 : -1, past = (p, q, gap) => d * (p - q) >= gap, names = p => [...new Set(F.ladder.filter(x => Math.abs(x.price - p) <= 0.3 * a50 && x.name.indexOf('◀') < 0 && x.name.indexOf('확정선') < 0).map(x => x.name))].slice(0, 3).join(' · ');
      // 신호: 현재가에서 0.5×ATR14 이상 떨어져 있고 확정선보다 가까운 레벨 중 가장 가까운 것. 0.5×ATR50 안에 다른 레벨이 모여 있으면 그 묶음의 끝
      const cs = pick(SIG).filter(x => past(x.price, price, 0.5 * a14) && past(c, x.price, 0.25 * a50)).sort((a, b) => d * (a.price - b.price)); let sg = cs[0] || null;
      for (const x of cs) if (Math.abs(x.price - cs[0].price) <= 0.5 * a50) sg = x;
      const signal = sg ? sg.price : c, early = Math.abs(c - price) > 4 * a50, base = early ? signal : c, ts = [];
      // 목표: 확정선(멀면 신호) 너머의 레벨을 가까운 것부터, 서로 1×ATR50 이상 떨어지게 최대 3개
      for (const x of pick(TGT).filter(x => past(x.price, base, 0.5 * a50)).sort((a, b) => d * (a.price - b.price))) { if (ts.length && Math.abs(x.price - last(ts)) < a50) continue; ts.push(x.price); if (ts.length === 3) break; }
      const noLevel = !ts.length; if (noLevel) ts.push(P(c + d * 1.5 * a50), P(c + d * 3 * a50));
      return { signal, signalIs: sg ? names(sg.price) : '확정선과 같음(그 사이에 뚜렷한 레벨이 없음)', confirm: c, confirmIs: (up ? bull : bear).kind, targets: ts, targetsAre: noLevel ? ['남은 레벨이 없어 ATR50의 1.5배', 'ATR50의 3배'] : ts.map(names), targetsBeforeConfirm: early ? '확정선이 멀어 신호 다음의 레벨을 목표로 잡음(확정 전 목표)' : undefined }; };
    F.suggested = { bull: mk(true), bear: mk(false) }; }

  F.indicators = { willTurnOnOrAdd: mp.jobs.map(j => j.what), canAddMore: !(R.can && R.can.success === false), planLimit: R.can && R.can.limitValue || null };
  F.previousAnalysis = R.last || null;
  F.drawings = { mineOnThisChart: R.mine.length, userDrawings: Math.max(0, R.shapes - R.mine.length) };
  F._x = { t0: lastT, sec, a50, tick, pr: R.pr, pane: R.pane, at: R.now };
  return F;
}

// 18 옵션: CBOE 공개 지연 데이터
function optionRoot(R, arg) {
  if (arg === false) return null; if (typeof arg === 'string') return arg.toUpperCase();
  const nm = (R.info.name || R.symbol.split(':').pop() || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^(NASDAQ|NASDAQ100|US100|USTEC|USTECH|NAS100|NDX|NQ\d*|MNQ\d*)$/.test(nm)) return '_NDX';
  if (/^(SPX|SPX500|SP500|US500|USA500|ES\d*|MES\d*)$/.test(nm)) return '_SPX';
  if (/^(RUT|US2000|RUSSELL|RUSSELL2000|RTY\d*)$/.test(nm)) return '_RUT';
  if (/^(stock|fund|dr)$/.test(R.info.type || '') && /NASDAQ|NYSE|AMEX|ARCA|BATS|CBOE/i.test(R.info.exchange || '')) return nm;
  return null;
}
async function optionFacts(root, price) {
  try {
    const j = await getJson('https://cdn.cboe.com/api/global/delayed_quotes/options/' + root + '.json', 25000), d = j.data, S = d.current_price, now = Date.now(), rows = [];
    for (const o of d.options) { const m = /^([A-Z]+)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(o.option); if (!m) continue; const exp = Date.UTC(2000 + +m[2], +m[3] - 1, +m[4], 21), dte = (exp - now) / 864e5; if (dte < -0.5) continue; rows.push({ exp, dte: Math.max(dte, 0.02), cp: m[5], k: +m[6] / 1000, oi: o.open_interest || 0, iv: o.iv || 0 }); }
    if (!rows.length) return null;
    const sum = (sel, cp) => { const o = new Map(); for (const r of sel) if (r.cp === cp) o.set(r.k, (o.get(r.k) || 0) + r.oi); return o; }, top = (m, ok) => [...m].filter(([k]) => ok(k)).sort((a, b) => b[1] - a[1])[0];
    const near = rows.filter(r => r.dte <= 45), c = sum(near, 'C'), p = sum(near, 'P'), cw = top(c, k => k > S), pw = top(p, k => k < S), tc = [...c.values()].reduce((a, b) => a + b, 0), tp = [...p.values()].reduce((a, b) => a + b, 0);
    const exps = [...new Set(rows.map(r => r.exp))].sort((a, b) => a - b), third = e => { const dt = new Date(e); return dt.getUTCDay() === 5 && dt.getUTCDate() >= 15 && dt.getUTCDate() <= 21; }, mexp = exps.find(third) || exps[0];
    const mrows = rows.filter(r => r.exp === mexp), mc = sum(mrows, 'C'), mpu = sum(mrows, 'P'), ks = [...new Set([...mc.keys(), ...mpu.keys()])];
    const pain = ks.reduce((best, x) => { const v = [...mc].reduce((s, [k, oi]) => s + oi * Math.max(0, x - k), 0) + [...mpu].reduce((s, [k, oi]) => s + oi * Math.max(0, k - x), 0); return v < best[1] ? [x, v] : best; }, [null, Infinity])[0];
    const sel = rows.filter(r => r.dte <= 90 && r.oi > 0 && r.iv > 0), gam = (s, r) => { const T = r.dte / 365, d1 = (Math.log(s / r.k) + 0.5 * r.iv * r.iv * T) / (r.iv * Math.sqrt(T)); return Math.exp(-0.5 * d1 * d1) / Math.sqrt(2 * Math.PI) / (s * r.iv * Math.sqrt(T)); };
    const gex = s => sel.reduce((a, r) => a + (r.cp === 'C' ? 1 : -1) * gam(s, r) * r.oi * s * s, 0); let flip = null, pv = null;
    for (let x = -120; x <= 120; x += 5) { const s = S * (1 + x / 1000), g = gex(s); if (pv && (pv[1] < 0) !== (g < 0)) { const z = pv[0] + (s - pv[0]) * (-pv[1]) / (g - pv[1]); if (flip == null || Math.abs(z - S) < Math.abs(flip - S)) flip = z; } pv = [s, g]; }
    const atm = mrows.filter(r => Math.abs(r.k / S - 1) <= 0.01 && r.iv > 0), iv = atm.length ? avg(atm.map(r => r.iv)) : null, T = mrows[0].dte / 365, em = iv ? S * iv * Math.sqrt(T) : null, r0 = x => x == null ? null : Math.round(x * 100) / 100;
    return { source: 'CBOE 지연 데이터 ' + root.replace('_', ''), asOf: d.last_trade_time || j.timestamp || null, underlyingPrice: r0(S), basisPct: r0((price / S - 1) * 100), callWall: cw ? cw[0] : null, putWall: pw ? pw[0] : null, putCallOiRatio: tc ? r0(tp / tc) : null,
      monthlyExpiry: new Date(mexp).toISOString().slice(0, 10), maxPain: pain, gammaFlip: r0(flip), atmIvPct: iv ? r0(iv * 100) : null, oneSigmaRangeUntilExpiry: em ? [r0(S - em), r0(S + em)] : null, _exp: mexp / 1000 };
  } catch { return null; }
}

const fmtFn = tick => { const d = Math.max(0, Math.round(-Math.log10(tick || 0.01))); return p => { const a = Math.abs(p), k = a >= 10000 ? 0 : a >= 1000 ? Math.min(d, 1) : a >= 100 ? Math.min(d, 2) : a >= 1 ? Math.min(d, 4) : d; return (+p).toLocaleString('en-US', { minimumFractionDigits: k, maximumFractionDigits: k }); }; };
return { analyze: analyze, fmtFn: fmtFn };
})();
