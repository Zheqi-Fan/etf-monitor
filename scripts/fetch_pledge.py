#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全市场股权质押：质押股数与质押市值 → data/pledge_data.js

口径：
  质押股数 = Σ(无限售股质押数 + 限售股质押数)          单位：亿股
  质押市值 = Σ(质押股数_i × 当日收盘价_i)              单位：亿元
  质押比例 = 质押股数 / 全市场总股本（分母取 daily_basic 全部个股的 total_share，
             不是只取"有质押的股票"，否则分母会随质押家数减少而缩小，比例失真）

数据源：Tushare pledge_stat（每周五发布的全市场股权质押统计，2014-03 起）
        + daily_basic（当日收盘价，用于把股数换成市值）

粒度：每月取该月最后一个可用的统计日。质押余额是慢变量，月度足够，
      也把 API 调用压到 ~100 次量级。

用法：
  python3 fetch_pledge.py            # 增量
  python3 fetch_pledge.py --full     # 全量重建
"""
import argparse
import json
import os
import sys
import time
from datetime import date, datetime, timedelta

import pandas as pd

import tushare_source as ts

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
RAW = os.path.join(DATA, "raw")
OUT_JSON = os.path.join(DATA, "pledge_data.json")
OUT_JS = os.path.join(DATA, "pledge_data.js")
CACHE = os.path.join(RAW, "pledge_monthly.csv")

START_YEAR = 2018


def last_friday(y, m):
    d = date(y + (m == 12), 1 if m == 12 else m + 1, 1) - timedelta(days=1)
    return d - timedelta(days=(d.weekday() - 4) % 7)


def month_ends(start_year, today):
    out = []
    y, m = start_year, 1
    while (y, m) <= (today.year, today.month):
        out.append(last_friday(y, m))
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


def one_day(ds):
    """ds 为 YYYYMMDD。返回该统计日的市场汇总；无数据返回 None。"""
    ps = ts._query("pledge_stat", {"end_date": ds},
                   "ts_code,unrest_pledge,rest_pledge,total_share")
    if not len(ps) or "unrest_pledge" not in ps.columns:
        return None
    for c in ("unrest_pledge", "rest_pledge", "total_share"):
        ps[c] = pd.to_numeric(ps[c], errors="coerce").fillna(0)
    ps["pledged"] = ps["unrest_pledge"] + ps["rest_pledge"]
    px = ts._query("daily_basic", {"trade_date": ds}, "ts_code,close,total_share")
    if len(px):
        px["close"] = pd.to_numeric(px["close"], errors="coerce")
        px["total_share"] = pd.to_numeric(px["total_share"], errors="coerce")
        m = ps.merge(px[["ts_code", "close"]], on="ts_code", how="left")
    else:
        m = ps.assign(close=None)
    priced = m["close"].notna().sum()
    mv = (m["pledged"] * m["close"]).sum() / 1e4     # 万股 × 元 = 万元 → 亿元
    total = px["total_share"].sum() if len(px) else None   # 全市场总股本（万股）
    return {
        "date": f"{ds[:4]}-{ds[4:6]}-{ds[6:]}",
        "shares": round(ps["pledged"].sum() / 1e4, 2),          # 亿股
        "mv": round(float(mv), 0),                               # 亿元
        "ratio": round(ps["pledged"].sum() / total * 100, 2) if total else None,
        "mkt_total": round(float(total) / 1e4, 1) if total else None,   # 全市场总股本 亿股
        "n_stock": int(len(ps)),
        "n_priced": int(priced),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true", help="忽略缓存全量重建")
    args = ap.parse_args()

    os.makedirs(RAW, exist_ok=True)
    old = pd.read_csv(CACHE) if (os.path.exists(CACHE) and not args.full) else pd.DataFrame()
    # 按「年月」判断是否已覆盖：某月最后那个周五若没有统计日，会回退到同月更早的周五，
    # 用精确日期去重会导致这些月份每次都被重抓
    have = set(old["date"].astype(str).str.slice(0, 7)) if len(old) else set()
    cur_ym = date.today().strftime("%Y-%m")

    rows = old.to_dict("records") if len(old) else []
    todo = [d for d in month_ends(START_YEAR, date.today())
            if d <= date.today() and (d.strftime("%Y-%m") not in have or d.strftime("%Y-%m") == cur_ym)]
    print(f"=== 股权质押 {datetime.now():%Y-%m-%d %H:%M} === 待抓 {len(todo)} 个月")

    for k, d in enumerate(todo, 1):
        got = None
        for back in range(0, 4):                     # 该月末无数据就往前找一周
            ds = (d - timedelta(days=7 * back)).strftime("%Y%m%d")
            try:
                got = one_day(ds)
            except Exception as e:
                print(f"   [pl] {ds} 失败 {str(e)[:60]}")
                got = None
            if got:
                break
            time.sleep(0.3)
        if not got:
            print(f"   [pl] {d} 往前 3 周都没有统计日，跳过")
            continue
        rows.append(got)
        print(f"   [{k}/{len(todo)}] {got['date']}  质押 {got['shares']:8.1f} 亿股  "
              f"市值 {got['mv']:9.0f} 亿  占比 {got['ratio']}%")
        # 每月落一次盘：首次全量要跑 ~20 分钟，中途被打断也不用从头再来
        pd.DataFrame(rows).drop_duplicates("date").sort_values("date").to_csv(CACHE, index=False)
        time.sleep(0.3)

    df = pd.DataFrame(rows).drop_duplicates("date").sort_values("date")
    df.to_csv(CACHE, index=False)

    dates = df["date"].tolist()
    doc = {
        "meta": {
            "generated_at": f"{datetime.now():%Y-%m-%d %H:%M}",
            "asof": dates[-1] if dates else None,
            "from": dates[0] if dates else None,
            "n": len(dates),
            "sources": {"pledge": "Tushare pledge_stat（全市场股权质押统计，每周五）",
                        "price": "Tushare daily_basic close"},
            "caliber": [
                "质押股数＝Σ(无限售股质押数＋限售股质押数)，单位亿股",
                "质押市值＝Σ(质押股数 × 当日收盘价)，单位亿元；缺收盘价的个股（停牌/退市）不计入市值，"
                "但计入股数，边界差异见 n_priced / n_stock",
                "质押比例＝质押股数 ÷ 全市场总股本（分母是当日全部个股的 total_share 之和，"
                "约 8.9 万亿股；若只除以「有质押的股票」的股本会得到 5%+ 的偏大值）",
                "粒度＝每月最后一个可用统计日（Tushare 按周五发布，该日无数据则往前一周）",
                "2024 年起《减持新规》与大股东质押监管趋严，质押规模持续压降，"
                "跨年比较应看质押比例而不只是绝对市值（总股本也在变）",
            ],
        },
        "dates": dates,
        "shares": df["shares"].tolist(),      # 亿股
        "mv": df["mv"].tolist(),              # 亿元
        "ratio": df["ratio"].tolist(),        # %
        "n_stock": df["n_stock"].tolist(),
        "n_priced": df["n_priced"].tolist(),
        "mkt_total": df["mkt_total"].tolist() if "mkt_total" in df.columns else [],
    }
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    with open(OUT_JS, "w", encoding="utf-8") as f:
        f.write("window.PLEDGE_DATA=")
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    if dates:
        print(f"\n=== 完成 === {len(dates)} 个月（{dates[0]} ~ {dates[-1]}）")
        print(f"   最新 {doc['dates'][-1]}: 质押 {doc['shares'][-1]:,.1f} 亿股 · "
              f"市值 {doc['mv'][-1]:,.0f} 亿 · 占比 {doc['ratio'][-1]}%")
    return 0


if __name__ == "__main__":
    sys.exit(main())
