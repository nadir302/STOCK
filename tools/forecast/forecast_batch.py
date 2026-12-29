"""
StockFlow 360 - Forecast batch (READ-ONLY / OFFLINE)
- Demand definition (audit): orderedQuantity by requestedDate, excluding DRAFT/CANCELLED orders.
- Baselines: moving-average 7 (MA7) and seasonal-naive 7 (SNAIVE7).
- Backtest: 4 rolling-origin windows of 7 days.
- LightGBM: optional; used only if WAPE improves by >=10% in >=3 of 4 windows.
- If history is insufficient, generates CLEARLY LABELLED SYNTHETIC data (demo only, not business truth).

No DB writes. No production access.
"""
from __future__ import annotations
import argparse, json, math, csv
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import List, Dict, Optional

def parse_date(s: str) -> datetime:
    return datetime.strptime(s[:10], "%Y-%m-%d")

def fmt_date(d: datetime) -> str:
    return d.strftime("%Y-%m-%d")

@dataclass
class Point:
    date: str
    qty: float

def load_series(path: str) -> Dict[str, List[Point]]:
    # CSV columns: product_id,warehouse_id,date,qty
    series: Dict[str, List[Point]] = {}
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            key = f"{row['product_id']}::{row['warehouse_id']}"
            series.setdefault(key, []).append(Point(row['date'][:10], float(row['qty'])))
    for k in series:
        series[k].sort(key=lambda p: p.date)
    return series

def synthetic_series(days: int = 120) -> List[Point]:
    # CLEARLY LABELLED SYNTHETIC DATA - DEMO ONLY
    start = datetime(2027, 1, 1)
    out = []
    for i in range(days):
        d = start + timedelta(days=i)
        seasonal = 10 + (3 if d.weekday() in (0,1,2) else -1)
        trend = i * 0.02
        out.append(Point(fmt_date(d), round(max(0.0, seasonal + trend), 6)))
    return out

def ma7(history: List[float], horizon: int = 7) -> List[float]:
    window = history[-7:]
    if len(window) < 7:
        raise ValueError("MA7 requires 7 days")
    mean = sum(window) / 7.0
    return [mean for _ in range(horizon)]

def snaive7(history: List[float], horizon: int = 7) -> List[float]:
    if len(history) < 7:
        raise ValueError("SNAIVE7 requires 7 days")
    return [history[-7 + (i % 7)] for i in range(horizon)]

def metrics(actual: List[float], pred: List[float]) -> Dict[str, float]:
    n = len(actual)
    abs_err = [abs(a-p) for a,p in zip(actual,pred)]
    mae = sum(abs_err)/n
    denom = sum(abs(a) for a in actual)
    wape = (sum(abs_err)/denom) if denom != 0 else (0.0 if sum(abs_err)==0 else float('inf'))
    bias = sum((p-a) for a,p in zip(actual,pred))/n
    return {"mae": mae, "wape": wape, "bias": bias}

def rolling_backtest(values: List[float], horizon: int = 7, windows: int = 4) -> Dict[str, object]:
    needed = 7 + horizon*windows
    if len(values) < needed:
        return {"status":"INSUFFICIENT_HISTORY", "needed": needed, "have": len(values), "windows":[]}
    results = {"MA7": [], "SNAIVE7": []}
    # windows end at the end of series, rolling back by horizon
    for w in range(windows):
        test_end = len(values) - w*horizon
        test_start = test_end - horizon
        train = values[:test_start]
        actual = values[test_start:test_end]
        results["MA7"].append(metrics(actual, ma7(train, horizon)))
        results["SNAIVE7"].append(metrics(actual, snaive7(train, horizon)))
    results["MA7"] = list(reversed(results["MA7"]))
    results["SNAIVE7"] = list(reversed(results["SNAIVE7"]))
    def avg(ms, k): return sum(m[k] for m in ms)/len(ms)
    summary = {m: {k: avg(results[m],k) for k in ("mae","wape","bias")} for m in results}
    # select baseline by avg WAPE then MAE
    best = min(summary.keys(), key=lambda m: (summary[m]["wape"], summary[m]["mae"]))
    return {"status":"OK", "windows": results, "summary": summary, "selected_baseline": best}

def try_lightgbm(train_rows: List[Dict], test_rows: List[Dict]) -> Optional[List[float]]:
    try:
        import lightgbm as lgb  # type: ignore
        import numpy as np  # type: ignore
    except Exception:
        return None
    # Minimal, safe feature set: lag1..lag7, dayofweek. No leakage.
    def feats(rows):
        X, y = [], []
        vals = [r["qty"] for r in rows]
        for i in range(7, len(rows)):
            dow = parse_date(rows[i]["date"]).weekday()
            X.append([vals[i-7],vals[i-6],vals[i-5],vals[i-4],vals[i-3],vals[i-2],vals[i-1],dow])
            y.append(vals[i])
        return np.array(X), np.array(y)
    Xtr, ytr = feats(train_rows)
    if len(ytr) < 14:
        return None
    model = lgb.LGBMRegressor(objective='regression', n_estimators=100, random_state=42, verbose=-1)
    model.fit(Xtr, ytr)
    # recursive forecast 7 days
    history = [r["qty"] for r in train_rows]
    preds = []
    last_date = parse_date(train_rows[-1]["date"])
    for step in range(len(test_rows)):
        dow = (last_date + timedelta(days=step+1)).weekday()
        feat = [history[-7],history[-6],history[-5],history[-4],history[-3],history[-2],history[-1],dow]
        p = float(model.predict([feat])[0])
        p = max(0.0, p)
        preds.append(p)
        history.append(p)
    return preds

def evaluate_lightgbm(values: List[Point], horizon: int = 7, windows: int = 4) -> Dict[str, object]:
    needed = 7 + horizon*windows
    if len(values) < needed:
        return {"status":"INSUFFICIENT_HISTORY"}
    rows = [{"date": p.date, "qty": p.qty} for p in values]
    lgb_metrics = []
    baseline_metrics = []
    for w in range(windows):
        test_end = len(rows) - w*horizon
        test_start = test_end - horizon
        train = rows[:test_start]
        test = rows[test_start:test_end]
        actual = [r["qty"] for r in test]
        pred = try_lightgbm(train, test)
        if pred is None:
            return {"status":"LIGHTGBM_UNAVAILABLE_OR_INSUFFICIENT_DATA"}
        lgb_metrics.append(metrics(actual, pred))
        baseline_metrics.append(metrics(actual, snaive7([r["qty"] for r in train], horizon)))
    lgb_metrics = list(reversed(lgb_metrics))
    baseline_metrics = list(reversed(baseline_metrics))
    wins = 0
    for l,b in zip(lgb_metrics, baseline_metrics):
        if b["wape"] == 0:
            improved = l["wape"] == 0
        else:
            improved = ((b["wape"] - l["wape"]) / b["wape"]) >= 0.10
        if improved: wins += 1
    avg = lambda ms,k: sum(m[k] for m in ms)/len(ms)
    return {"status":"EVALUATED", "windows": lgb_metrics, "avg_wape": avg(lgb_metrics,'wape'), "baseline_avg_wape": avg(baseline_metrics,'wape'), "windows_improved_by_10pct": wins, "use_lightgbm": wins >= 3}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', help='CSV with product_id,warehouse_id,date,qty')
    ap.add_argument('--synthetic', action='store_true', help='Use CLEARLY LABELLED synthetic demo data')
    ap.add_argument('--horizon', type=int, default=7)
    ap.add_argument('--windows', type=int, default=4)
    args = ap.parse_args()

    if args.synthetic or not args.input:
        series = {"SYNTHETIC_PRODUCT::SYNTHETIC_WAREHOUSE": synthetic_series()}
        label = "SYNTHETIC_DEMO_DATA"
    else:
        series = load_series(args.input)
        label = "INPUT_DATA"

    report = {"label": label, "horizon_days": args.horizon, "windows": args.windows, "series": []}
    for key, points in series.items():
        vals = [p.qty for p in points]
        backtest = rolling_backtest(vals, args.horizon, args.windows)
        item = {"series": key, "points": len(points), "backtest": backtest}
        if backtest.get("status") == "OK":
            item["lightgbm"] = evaluate_lightgbm(points, args.horizon, args.windows)
            # 7-day forecast from best baseline
            best = backtest["selected_baseline"]
            preds = ma7(vals, args.horizon) if best == 'MA7' else snaive7(vals, args.horizon)
            last = parse_date(points[-1].date)
            item["forecast_7d"] = [{"date": fmt_date(last+timedelta(days=i+1)), "qty": round(v,6), "method": best} for i,v in enumerate(preds)]
        else:
            item["lightgbm"] = {"status":"SKIPPED_INSUFFICIENT_HISTORY"}
            item["forecast_7d"] = {"status":"INSUFFICIENT_HISTORY"}
        report["series"].append(item)
    print(json.dumps(report, indent=2))

if __name__ == '__main__':
    main()
