"""일회용: HWM(Howmet Aerospace) 일봉을 받아 scratch/hwm/HWM.csv 로 저장. 정기 종목 목록은 건드리지 않음."""
import json, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import update as U

out = Path(__file__).resolve().parent
log = []
for name, fn in [("yahoo", lambda: U.yahoo("HWM")), ("stooq", lambda: U.stooq("hwm.us")), ("fdr", lambda: U.fdr_source("HWM"))]:
    try:
        df = fn()
        if len(df) < 250:
            raise RuntimeError(f"too few rows {len(df)}")
        df.to_csv(out / "HWM.csv", date_format="%Y-%m-%d")
        log.append(f"{name}: ok {len(df)} rows, last {df.index[-1].date()}")
        break
    except Exception as e:
        log.append(f"{name}: {type(e).__name__}: {e}")
(out / "status.json").write_text(json.dumps({"log": log}, ensure_ascii=False, indent=1))
print("\n".join(log))
