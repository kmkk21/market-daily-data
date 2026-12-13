# market-daily-data

매일 07:30 KST에 GitHub Actions가 아래 종목의 일봉(OHLCV)을 받아 `data/`에 쌓고, 지표를 `out/`에 저장합니다.

- 418660 TIGER 미국나스닥100레버리지(합성): 네이버 금융 차트 → 실패 시 FinanceDataReader
- QQQ: Yahoo(yfinance) → Stooq → FinanceDataReader → Alpha Vantage(키가 있을 때만)
- NDX 나스닥100 지수: Yahoo → Stooq → FinanceDataReader (지수라 거래량 없음)

출력
- `data/<종목>.csv`: 일봉 원자료
- `out/indicators_<종목>.csv`: SMA 5/20/60/120/200, RSI14(Wilder), MACD 12/26/9, 일목 9/26/52, 거래량 20일 평균, 52주 고저
- `out/latest.json`, `out/latest.md`: 최신 요약 (주봉, 지지·저항 후보, 매물대 상위 5구간 포함)
- `out/status.json`: 실행 결과와 사용한 출처

수동 실행: Actions 탭 → daily-data → Run workflow.
선택 사항: 미국 종목 백업용 Alpha Vantage 무료 키를 Settings → Secrets and variables → Actions에 `ALPHAVANTAGE_KEY`로 저장.
