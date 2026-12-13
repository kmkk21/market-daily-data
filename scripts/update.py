"""Fetch daily OHLCV for 418660 (KRX), QQQ and ^NDX, store CSVs and compute indicators.

Indicators follow TradingView conventions (RSI with Wilder's RMA, EMA seeded with SMA,
Ichimoku 9/26/52 with 26-bar displacement) so results can be compared with the chart.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import traceback
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd
import requests

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "out"
KST = timezone(timedelta(hours=9))
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) market-daily-data"}
HISTORY_DAYS = 600  # calendar days pulled on each run (enough for SMA200 + Ichimoku)
COLS = ["open", "high", "low", "close", "volume"]

SYMBOLS = {
    "418660": {"name": "TIGER 미국나스닥100레버리지(합성)", "market": "KRX", "currency": "KRW"},
    "QQQ": {"name": "Invesco QQQ Trust", "market": "US", "currency": "USD"},
    "NDX": {"name": "나스닥100 지수", "market": "US_INDEX", "currency": "USD"},
}


# ----------------------------------------------------------------------------- sources
def _clean(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    df.index = pd.to_datetime(df.index).tz_localize(None).normalize()
    df.index.name = "date"
    df = df[COLS].apply(pd.to_numeric, errors="coerce")
    df = df.dropna(subset=["open", "high", "low", "close"])
    df = df[df["close"] > 0]
    return df[~df.index.duplicated(keep="last")].sort_index()


def krx_naver(code: str) -> pd.DataFrame:
    url = "https://fchart.stock.naver.com/sise.nhn"
    params = {"symbol": code, "timeframe": "day", "count": 450, "requestType": 0}
    r = requests.get(url, params=params, headers=UA, timeout=20)
    r.raise_for_status()
    text = r.content.decode("euc-kr", errors="ignore")
    text = re.sub(r"^\s*<\?xml[^>]*\?>", "", text)
    root = ET.fromstring(text)
    rows = []
    for item in root.iter("item"):
        d, o, h, l, c, v = item.attrib["data"].split("|")
        rows.append((pd.Timestamp(d), float(o), float(h), float(l), float(c), float(v)))
    if not rows:
        raise RuntimeError("naver: empty response")
    return _clean(pd.DataFrame(rows, columns=["date"] + COLS).set_index("date"))


def fdr_source(symbol: str) -> pd.DataFrame:
    import FinanceDataReader as fdr

    start = (datetime.now(KST) - timedelta(days=HISTORY_DAYS)).strftime("%Y-%m-%d")
    df = fdr.DataReader(symbol, start)
    df = df.rename(columns=str.lower)
    if df.empty:
        raise RuntimeError(f"fdr: empty for {symbol}")
    return _clean(df)


def yahoo(ticker: str) -> pd.DataFrame:
    import yfinance as yf

    df = yf.Ticker(ticker).history(period="2y", interval="1d", auto_adjust=False, actions=False)
    if df.empty:
        raise RuntimeError(f"yfinance: empty for {ticker}")
    return _clean(df.rename(columns=str.lower))


def stooq(symbol: str) -> pd.DataFrame:
    r = requests.get("https://stooq.com/q/d/l/", params={"s": symbol, "i": "d"}, headers=UA, timeout=20)
    r.raise_for_status()
    from io import StringIO

    df = pd.read_csv(StringIO(r.text))
    if "Date" not in df.columns:
        raise RuntimeError("stooq: unexpected response")
    df = df.rename(columns=str.lower).set_index("date")
    if "volume" not in df.columns:
        df["volume"] = 0
    return _clean(df.tail(450))


def alphavantage(symbol: str) -> pd.DataFrame:
    key = os.environ.get("ALPHAVANTAGE_KEY", "").strip()
    if not key:
        raise RuntimeError("alphavantage: no key set")
    r = requests.get(
        "https://www.alphavantage.co/query",
        params={"function": "TIME_SERIES_DAILY", "symbol": symbol, "outputsize": "compact", "apikey": key},
        timeout=20,
    )
    r.raise_for_status()
    series = r.json().get("Time Series (Daily)")
    if not series:
        raise RuntimeError("alphavantage: no series (limit or error)")
    df = pd.DataFrame(series).T.rename(columns=lambda c: c.split(". ")[1])
    return _clean(df)


SOURCES = {
    "418660": [("naver", lambda: krx_naver("418660")), ("fdr", lambda: fdr_source("418660"))],
    "QQQ": [
        ("yahoo", lambda: yahoo("QQQ")),
        ("stooq", lambda: stooq("qqq.us")),
        ("fdr", lambda: fdr_source("QQQ")),
        ("alphavantage", lambda: alphavantage("QQQ")),
    ],
    "NDX": [("yahoo", lambda: yahoo("^NDX")), ("stooq", lambda: stooq("^ndx")), ("fdr", lambda: fdr_source("NDX"))],
}


def fetch(symbol: str) -> tuple[pd.DataFrame, str, list[str]]:
    errors = []
    for name, fn in SOURCES[symbol]:
        for attempt in range(2):
            try:
                df = fn()
                if len(df) >= 5:
                    return df, name, errors
                raise RuntimeError(f"{name}: only {len(df)} rows")
            except Exception as e:  # noqa: BLE001
                errors.append(f"{name}#{attempt + 1}: {type(e).__name__}: {str(e)[:200]}")
                time.sleep(3)
    raise RuntimeError("; ".join(errors))


def merge(symbol: str, new: pd.DataFrame) -> pd.DataFrame:
    path = DATA / f"{symbol}.csv"
    if path.exists():
        old = pd.read_csv(path, parse_dates=["date"], index_col="date")
        # 최근 구간은 새 데이터로 덮어써서 정정값을 반영하고, 과거는 보존한다.
        old = old[old.index < new.index.min()]
        df = pd.concat([old[COLS], new[COLS]])
    else:
        df = new
    df = df[~df.index.duplicated(keep="last")].sort_index()
    df.to_csv(path, float_format="%.4f")
    return df


# -------------------------------------------------------------------------- indicators
def rma(s: pd.Series, n: int) -> pd.Series:
    out = pd.Series(index=s.index, dtype=float)
    vals = s.to_numpy(dtype=float)
    acc = None
    count = 0
    first = []
    for i, x in enumerate(vals):
        if pd.isna(x):
            continue
        if acc is None:
            first.append(x)
            count += 1
            if count == n:
                acc = sum(first) / n
                out.iloc[i] = acc
        else:
            acc = (acc * (n - 1) + x) / n
            out.iloc[i] = acc
    return out


def ema(s: pd.Series, n: int) -> pd.Series:
    out = pd.Series(index=s.index, dtype=float)
    vals = s.to_numpy(dtype=float)
    alpha = 2 / (n + 1)
    acc = None
    buf = []
    for i, x in enumerate(vals):
        if pd.isna(x):
            continue
        if acc is None:
            buf.append(x)
            if len(buf) == n:
                acc = sum(buf) / n
                out.iloc[i] = acc
        else:
            acc = alpha * x + (1 - alpha) * acc
            out.iloc[i] = acc
    return out


def rsi(close: pd.Series, n: int = 14) -> pd.Series:
    d = close.diff()
    up = rma(d.clip(lower=0), n)
    dn = rma((-d).clip(lower=0), n)
    rs = up / dn
    return 100 - 100 / (1 + rs)


def donchian_mid(df: pd.DataFrame, n: int) -> pd.Series:
    return (df["high"].rolling(n).max() + df["low"].rolling(n).min()) / 2


def compute(df: pd.DataFrame) -> pd.DataFrame:
    x = df.copy()
    c = x["close"]
    for n in (5, 20, 60, 120, 200):
        x[f"sma{n}"] = c.rolling(n).mean()
    x["rsi14"] = rsi(c, 14)
    x["macd"] = ema(c, 12) - ema(c, 26)
    x["macd_signal"] = ema(x["macd"], 9)
    x["macd_hist"] = x["macd"] - x["macd_signal"]
    x["ichi_conv"] = donchian_mid(x, 9)
    x["ichi_base"] = donchian_mid(x, 26)
    span_a = (x["ichi_conv"] + x["ichi_base"]) / 2
    span_b = donchian_mid(x, 52)
    # TradingView 기본: 선행스팬은 26봉 앞(offset 25)에 그려짐 → 오늘 위치의 구름 = 25봉 전 계산값
    x["ichi_span_a_now"] = span_a.shift(25)
    x["ichi_span_b_now"] = span_b.shift(25)
    x["ichi_span_a_future"] = span_a  # 오늘 계산되어 26봉 뒤에 그려질 값
    x["ichi_span_b_future"] = span_b
    x["vol_sma20"] = x["volume"].rolling(20).mean()
    x["high_52w"] = x["high"].rolling(252, min_periods=1).max()
    x["low_52w"] = x["low"].rolling(252, min_periods=1).min()
    return x


def pivots(df: pd.DataFrame, left: int = 5, right: int = 5, lookback: int = 250) -> dict:
    d = df.tail(lookback)
    highs, lows = [], []
    h, l = d["high"].to_numpy(), d["low"].to_numpy()
    for i in range(left, len(d) - right):
        if h[i] == max(h[i - left : i + right + 1]):
            highs.append((d.index[i].strftime("%Y-%m-%d"), float(h[i])))
        if l[i] == min(l[i - left : i + right + 1]):
            lows.append((d.index[i].strftime("%Y-%m-%d"), float(l[i])))
    return {"swing_highs": highs[-6:], "swing_lows": lows[-6:]}


def volume_profile(df: pd.DataFrame, lookback: int = 120, bins: int = 24) -> list[dict]:
    d = df.tail(lookback)
    if d["volume"].sum() <= 0:
        return []
    lo, hi = float(d["low"].min()), float(d["high"].max())
    if hi <= lo:
        return []
    step = (hi - lo) / bins
    acc = [0.0] * bins
    for _, r in d.iterrows():
        a = int((r["low"] - lo) / step)
        b = min(int((r["high"] - lo) / step), bins - 1)
        span = max(b - a + 1, 1)
        for k in range(max(a, 0), b + 1):
            acc[k] += r["volume"] / span
    total = sum(acc)
    rows = [
        {"from": round(lo + k * step, 4), "to": round(lo + (k + 1) * step, 4), "share": round(acc[k] / total, 4)}
        for k in range(bins)
    ]
    return sorted(rows, key=lambda r: r["share"], reverse=True)[:5]


def weekly(df: pd.DataFrame) -> dict:
    w = df.resample("W-FRI").agg({"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"}).dropna()
    w["sma10"] = w["close"].rolling(10).mean()
    w["sma20"] = w["close"].rolling(20).mean()
    w["rsi14"] = rsi(w["close"], 14)
    last = w.iloc[-1]
    return {
        "week_end": w.index[-1].strftime("%Y-%m-%d"),
        "close": float(last["close"]),
        "sma10": _f(last["sma10"]),
        "sma20": _f(last["sma20"]),
        "rsi14": _f(last["rsi14"]),
        "last_closes": [round(float(v), 4) for v in w["close"].tail(6)],
    }


def _f(v):
    return None if pd.isna(v) else round(float(v), 4)


def snapshot(symbol: str, x: pd.DataFrame) -> dict:
    last = x.iloc[-1]
    prev = x.iloc[-2] if len(x) > 1 else last
    keys = [c for c in x.columns if c not in COLS]
    snap = {
        "symbol": symbol,
        **SYMBOLS[symbol],
        "date": x.index[-1].strftime("%Y-%m-%d"),
        "rows": int(len(x)),
        "first_date": x.index[0].strftime("%Y-%m-%d"),
        "ohlcv": {k: _f(last[k]) for k in COLS},
        "change_pct": _f((last["close"] / prev["close"] - 1) * 100),
        "indicators": {k: _f(last[k]) for k in keys},
        "weekly": weekly(x[COLS]),
        "volume_profile_120d_top5": volume_profile(x),
        **pivots(x),
    }
    return snap


# ------------------------------------------------------------------------------- report
def fmt(v, cur):
    if v is None:
        return "-"
    return f"{v:,.0f}" if cur == "KRW" else f"{v:,.2f}"


def markdown(snaps: dict, status: dict) -> str:
    lines = [f"# 일봉 지표 요약 (갱신 {status['run_at_kst']} KST)", ""]
    for sym, s in snaps.items():
        cur, i = s["currency"], s["indicators"]
        lines += [
            f"## {s['name']} ({sym}) · {s['date']} 종가 {fmt(s['ohlcv']['close'], cur)} ({(s['change_pct'] or 0):+.2f}%)",
            "",
            "| 항목 | 값 |",
            "|---|---|",
            f"| SMA 20 / 60 / 120 / 200 | {fmt(i['sma20'], cur)} / {fmt(i['sma60'], cur)} / {fmt(i['sma120'], cur)} / {fmt(i['sma200'], cur)} |",
            f"| RSI(14) | {i['rsi14']:.1f} |" if i["rsi14"] is not None else "| RSI(14) | - |",
            f"| MACD / 시그널 / 히스토그램 | {fmt(i['macd'], 'USD')} / {fmt(i['macd_signal'], 'USD')} / {fmt(i['macd_hist'], 'USD')} |",
            f"| 일목 전환선 / 기준선 | {fmt(i['ichi_conv'], cur)} / {fmt(i['ichi_base'], cur)} |",
            f"| 현재 구름 (선행A / 선행B) | {fmt(i['ichi_span_a_now'], cur)} / {fmt(i['ichi_span_b_now'], cur)} |",
            f"| 거래량 / 20일 평균 | {fmt(s['ohlcv']['volume'], 'KRW')} / {fmt(i['vol_sma20'], 'KRW')} |",
            f"| 52주 고가 / 저가 | {fmt(i['high_52w'], cur)} / {fmt(i['low_52w'], cur)} |",
            f"| 데이터 | {s['first_date']} ~ {s['date']}, {s['rows']}일, 출처 {status['symbols'][sym].get('source')} |",
            "",
        ]
    return "\n".join(lines)


def main() -> int:
    DATA.mkdir(exist_ok=True)
    OUT.mkdir(exist_ok=True)
    status = {"run_at_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M"), "symbols": {}}
    snaps = {}
    failed = []
    for sym in SYMBOLS:
        try:
            new, source, errs = fetch(sym)
            df = merge(sym, new)
            x = compute(df)
            x.to_csv(OUT / f"indicators_{sym}.csv", float_format="%.4f")
            snaps[sym] = snapshot(sym, x)
            status["symbols"][sym] = {"ok": True, "source": source, "last_date": snaps[sym]["date"], "fallback_errors": errs}
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            failed.append(sym)
            status["symbols"][sym] = {"ok": False, "error": str(e)[:1000]}
    (OUT / "status.json").write_text(json.dumps(status, ensure_ascii=False, indent=2))
    if snaps:
        (OUT / "latest.json").write_text(json.dumps(snaps, ensure_ascii=False, indent=2))
        (OUT / "latest.md").write_text(markdown(snaps, status))
    print(json.dumps(status, ensure_ascii=False, indent=2))
    # 핵심 두 종목(418660, QQQ)이 모두 실패하면 실패로 표시해 GitHub가 알림을 보내게 한다.
    return 1 if {"418660", "QQQ"} <= set(failed) else 0


if __name__ == "__main__":
    sys.exit(main())
