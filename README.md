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

## 매일 분석 기록과 대시보드

07:30 데이터 작업이 끝나면 같은 워크플로가 `node scripts/analyze.mjs`를 실행해, 아직 기록이 없는 거래일마다 한 줄씩 분석을 더합니다.

- 계산: `scripts/engine/ca_core.mjs` (차트 분석 엔진 v1.0.0의 계산 부분을 고치지 않고 복사). 그날까지의 일봉만 쓰므로 같은 날짜는 언제 계산해도 같은 값이 나옵니다. 옵션 데이터는 과거 값을 다시 만들 수 없어 넣지 않습니다.
- 기록: `history/analysis_418660.json`, `history/analysis_NDX.json` (한 줄 = 한 거래일). 종가, 20/60/120/200일선, RSI14, 일목 전환·기준선과 구름, 상승·하락 확정선과 그 근거, 신호, 목표 1–3, 근거 점수(상승·하락·중립과 항목별 판정), 한 줄 판정.
- 대시보드용 파일: `out/dash_418660.json`, `out/dash_NDX.json` (`{rows, meta}`).
- 처음 기록(12/11까지)은 `recorded: "backfill"`, 그 뒤는 `"daily"`입니다. 전부 다시 계산하려면 `node scripts/analyze.mjs --rebuild`.

대시보드는 Claude 아티팩트(slug `086a7919-7f7b-413d-9cc8-7c146f34fe8f`)입니다. 매일 아침 갱신 순서:

1. Actions가 끝났는지 `out/status.json`과 `history/analysis_<종목>.json`의 마지막 날짜로 확인합니다. 실패했으면 저장소를 받아 `python scripts/update.py` 후 `node scripts/analyze.mjs`를 직접 실행합니다.
2. main의 `out/dash_418660.json`, `out/dash_NDX.json`을 받습니다 (`gh api repos/kmkk21/market-daily-data/contents/out/dash_418660.json -H "Accept: application/vnd.github.raw"`).
3. 두 파일을 아티팩트에 upload_asset으로 올립니다.
4. `datasets/h418660`, `datasets/hNDX`를 db_get으로 읽어 version을 확인하고, db_write `update`로 `source.url`을 새 `/_blob/<id>`로, `updated.at`을 지금 시각으로 바꿉니다 (ifVersion 필수).
5. 예전 파일은 delete_asset으로 지워도 됩니다.
6. 각 기록의 마지막 줄 `verdict`를 아침 메시지에 씁니다. 참고용 분석이며 매매 추천이 아닙니다.

## 장중 진입 점수 알림 (Google Apps Script)

`apps-script/entry-score/`: 장 시간에 5분마다 한국투자증권 Open API 현재가로 0~100점 진입 점수를 계산해, 점수나 확정선을 넘나들 때만 Gmail로 알려 주는 Apps Script입니다. 위 매일 분석의 확정선·이동평균·RSI·근거 점수를 그대로 기준으로 씁니다. 설정 방법은 그 폴더의 README에 있습니다. 같은 스크립트를 웹 앱으로 배포하면 휴대폰 홈 화면에서 점수를 보고 종목을 넣고 뺄 수 있습니다. 저장소에 매일 분석이 없는 종목은 한국투자증권 일봉으로 같은 엔진(`apps-script/entry-score/Engine.gs`, `node apps-script/entry-score/build-engine.mjs`로 만듦)을 돌려 계산합니다. 시험: `node apps-script/entry-score/test/run-test.mjs`. 참고용 분석이며 매매 추천이 아닙니다.
