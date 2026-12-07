#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""衍生品/两融数据管线 → data/deriv_data.json / .js / crowding.csv

两块内容：
1. 拥挤度：核心池 ETF 的融资/融券余额、全市场两融余额
2. 中信期货在 IF/IH/IC/IM 上的净空头（首页 KPI 用）

基差（IF/IH/IC/IM 年化基差、期限结构）已于 2026-12 下线：年化在临近到期时
放大 20~30 倍、主力换月造成跳变、分红未调整，信噪比不支撑每日抓取成本。

设计原则：本脚本失败不应影响主看板发布，因此 run_update.py 里做降级处理。
    python3 fetch_deriv.py            # 增量
    python3 fetch_deriv.py --force    # 全量重抓（首次或修数据时用）
"""
import argparse
import json
import os
import sys
import time
from datetime import date, datetime, timedelta

import pandas as pd

import config
import deriv_source as ds
import tushare_source as ts

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
MAIN_DATA = os.path.join(DATA, "dashboard_data.json")

START = getattr(config, "DERIV_START", "2023-01-01")


def _r(v, n=2):
    if v is None or (isinstance(v, float) and (pd.isna(v) or v in (float("inf"), float("-inf")))):
        return None
    return round(float(v), n)


def build_crowding(payload):
    """核心池 ETF 两融余额 + 期货持仓量。金额统一为亿元。"""
    core = [e for e in payload["etfs"] if e.get("tier") == 1]
    # 逐只查 20 次要 340s+，margin_detail 支持 ts_code 逗号列表，一次搞定
    ds.prefetch_margin(core, START)
    frames, meta = [], []
    for e in core:
        df = None
        for attempt in range(3):
            try:
                df = ds.fetch_margin(e["code"], e["ex"], START)
                if len(df):
                    break
            except Exception as ex:
                if attempt == 2:
                    print(f"   [crowd] {e['code']} 两融抓取失败 {str(ex)[:60]}")
            time.sleep(2 + 3 * attempt)
        if df is None or not len(df):
            print(f"   [crowd] {e['code']} 两融无数据，跳过")
            continue
        f = df[["date", "rzye", "rqye"]].copy()
        f["code"] = e["code"]
        frames.append(f)
        meta.append(e)

    if not frames:
        return None
    long = pd.concat(frames, ignore_index=True)
    long["rzye_yi"] = pd.to_numeric(long["rzye"], errors="coerce") / 1e8
    long["rqye_yi"] = pd.to_numeric(long["rqye"], errors="coerce") / 1e8

    # 覆盖率：某日有多少只 ETF 有数据。缺只时直接把余额相加会无声低估
    # （2026-12-02 就发布过只有 16/20 只的合计，比真实值少约 22 亿），
    # 所以不足阈值的日期一律置空，让图上留白而不是画出一个假的低点。
    expect = len(core)
    # 分母只算「当天已上市」的只数：563300 从 2023-10、159338/563360 从 2025-01
    # 才有两融数据，用固定 20 当分母会把它们上市前的历史整段误判为覆盖不足。
    started = long.groupby("code")["date"].min()
    per_date = long.groupby("date")["code"].nunique()
    eligible = pd.Series(
        [int((started <= d).sum()) for d in sorted(per_date.index)],
        index=sorted(per_date.index))
    agg = long.groupby("date", as_index=False)[["rzye_yi", "rqye_yi"]].sum().sort_values("date")
    agg["n_etf"] = agg["date"].map(per_date).fillna(0).astype(int)
    agg["n_elig"] = agg["date"].map(eligible).fillna(0).astype(int)
    bad = agg["n_etf"] < (agg["n_elig"] * 0.9).round().clip(lower=1)
    if bad.any():
        print(f"   [crowd] {int(bad.sum())} 个交易日覆盖不足（占当日已上市只数 <90%），已置空："
              f"{list(agg.loc[bad, 'date'])[-3:]}")
        agg.loc[bad, ["rzye_yi", "rqye_yi"]] = None

    # 对齐核心池规模（%）
    aum = pd.DataFrame({"date": payload["dates"], "aum": payload["total"]["aum"]}).dropna()
    agg = agg.merge(aum, on="date", how="left")
    agg["rz_pct"] = agg["rzye_yi"] / agg["aum"] * 100

    market = pd.DataFrame()
    try:
        market = ds.fetch_market_margin(START)
    except Exception as ex:
        print(f"   [crowd] 全市场两融失败 {str(ex)[:60]}")
    mkt_dates, mkt_vals = [], []
    if len(market):
        market = market.assign(mkt_rzye=pd.to_numeric(market["rzye"], errors="coerce") / 1e8)
        agg = agg.merge(market[["date", "mkt_rzye"]], on="date", how="left")
        # 交易所口径的市场两融比逐只 ETF 的 margin_detail 先入库；若跟着 agg 的
        # 日期走，最后一天会被截掉。单独留一条自己的日期轴。
        mkt_dates = [str(d) for d in market["date"]]
        mkt_vals = [None if pd.isna(v) else round(float(v), 2) for v in market["mkt_rzye"]]
    else:
        agg["mkt_rzye"] = None

    # 个股截面必须落在「同一天」，否则合计是把不同日期的余额相加。
    # 从最新日往回找第一个覆盖达标的日期（个别产品晚一天时不至于只剩几只）。
    # 截面合计要求「满覆盖」：单只缺失也可能是 50 亿量级（159915 融资余额 52 亿），
    # 90% 的宽容阈值只用于时序图（容忍 T+1 逐只到达的时间差）。
    full_days = [d for d in per_date.index if per_date[d] == eligible.get(d, 0)]
    ok_days = [d for d in per_date.index
               if per_date[d] >= max(1, round(eligible.get(d, 0) * 0.9))]
    last_day = max(full_days) if full_days else (max(ok_days) if ok_days else None)
    if last_day is None:
        print("   [crowd] 无任何交易日覆盖达标，跳过拥挤度")
        return None
    if not full_days:
        print("   [crowd] 无满覆盖交易日，截面退回最近的 ≥90% 日")
    snap = (long[long["date"] == last_day]
                .groupby("code", as_index=False)[["rzye_yi", "rqye_yi"]].sum())
    rows = []
    for e in meta:
        row = snap[snap["code"] == e["code"]]
        if not len(row):
            continue
        rz = _r(row["rzye_yi"].iloc[0], 2)
        rq = _r(row["rqye_yi"].iloc[0], 2)
        aum_last = e.get("aum_last")
        rows.append({
            "code": e["code"], "name": e["name"], "family": e["family"],
            "rz": rz, "rq": rq, "aum": aum_last,
            "rz_pct": _r(rz / aum_last * 100, 2) if rz is not None and aum_last else None,
            "f20pct": e.get("f20pct"),
        })
    rows.sort(key=lambda x: -(x["rz"] or 0))
    return {"series": agg, "etfs": rows, "asof": last_day,
            "n_etf": int(len(snap)),
            "expect": int(eligible.get(last_day, expect)),
            "mkt_dates": mkt_dates, "mkt_vals": mkt_vals}


def build_citic_net_short(days=40):
    """中信期货(代客) 在 IF/IH/IC/IM 上的净空头（空单−多单，手），及日变动。

    来源 Tushare fut_holding（中金所会员持仓排名）。只取股指四品种，
    过滤掉国债期货（T/TF/TL/TS）与期权（IO），否则口径会混。

    fut_holding 是盘后发布的日频表，所以：
      · 17:00 前不去查「今天」（必然为空，白等 429 退避）
      · 本次没抓到新日期时，回落到缓存里最后两天，而不是返回 None
        （否则首页 KPI 会显示「衍生品数据缺失」，哪怕库里有有效数据）
    """
    cache = os.path.join(DATA, "raw", "citic_net_short.csv")
    hist = pd.DataFrame()
    if os.path.exists(cache):
        hist = pd.read_csv(cache)
    last = hist["date"].max() if len(hist) else "2018-01-01"
    start = (pd.to_datetime(last) - pd.Timedelta(days=10)).strftime("%Y%m%d")
    # 这段时间已经入过库的日期不再重抓：原来每次固定回补 10 天，工作日每天一次
    # fut_holding 请求（单次 30s 上下），占了本脚本三分之一的耗时
    have = set(hist["date"]) if len(hist) else set()
    today = date.today()
    published = datetime.now().hour >= 17      # 中金所盘后发布
    rows = {}
    # 逐日抓（fut_holding 需要 trade_date + exchange，且 symbol 过滤不生效）
    d = today
    while d.strftime("%Y%m%d") >= start:
        ds = d.strftime("%Y-%m-%d")
        if d.weekday() < 5 and ds not in have and (published or d != today):
            try:
                df = ts._query("fut_holding",
                               {"trade_date": d.strftime("%Y%m%d"), "exchange": "CFFEX"},
                               "trade_date,symbol,broker,long_hld,short_hld")
                if len(df):
                    for c in ("long_hld", "short_hld"):
                        df[c] = pd.to_numeric(df[c], errors="coerce")
                    g = df[(df["broker"] == "中信期货(代客)")
                           & df["symbol"].str[:2].isin(["IF", "IH", "IC", "IM"])]
                    g = g.dropna(subset=["long_hld", "short_hld"])
                    if len(g):
                        rows[ds] = int((g["short_hld"] - g["long_hld"]).sum())
            except Exception as e:
                print(f"   [citic] {ds} 抓取失败：{str(e)[:60]}")
            time.sleep(0.35)
        d -= timedelta(days=1)
        if len(rows) >= days:
            break

    if rows:
        new = pd.DataFrame({"date": list(rows), "net_short": list(rows.values())})
        out = pd.concat([hist, new], ignore_index=True).drop_duplicates("date").sort_values("date")
        out = out.tail(500)
        os.makedirs(os.path.dirname(cache), exist_ok=True)
        out.to_csv(cache, index=False)
    else:
        out = hist
        if len(out):
            print(f"   无新增日期，沿用缓存（最新 {out['date'].iloc[-1]}）")
    if len(out) < 2:
        return None
    cur, prev = out.iloc[-1], out.iloc[-2]
    print(f"  中信期货净空头 {cur['date']} {int(cur['net_short']):+d} 手，"
          f"较 {prev['date']} {int(cur['net_short'] - prev['net_short']):+d} 手")
    return {
        "date": cur["date"], "net_short": int(cur["net_short"]),
        "prev_date": prev["date"], "chg": int(cur["net_short"] - prev["net_short"]),
        "series": {"dates": out["date"].tolist(), "values": out["net_short"].astype(int).tolist()},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="忽略缓存全量重抓")
    args = ap.parse_args()

    if not ts.enabled():
        print("TUSHARE_TOKEN 未配置，跳过衍生品数据")
        return 1
    if not os.path.exists(MAIN_DATA):
        print("缺少 data/dashboard_data.json，先跑 fetch_data.py")
        return 1

    t0 = time.time()
    print(f"=== 衍生品数据 {datetime.now():%Y-%m-%d %H:%M} ===")
    payload = json.load(open(MAIN_DATA, encoding="utf-8"))

    print("[1/2] 核心池两融与全市场持仓 …")
    crowd = build_crowding(payload)

    print("[2/2] 中信期货股指净空头 …")
    try:
        citic = build_citic_net_short()
    except Exception as e:
        citic = None
        print(f"  失败（不影响其它数据）：{str(e)[:80]}")

    doc = {
        "meta": {
            "generated_at": f"{datetime.now():%Y-%m-%d %H:%M}",
            "scope": "核心池两融 + 中信期货净空头（基差页已下线）",
        },
        "citic": citic,
    }

    if crowd is not None:
        agg = crowd["series"]
        cdates = list(agg["date"])
        doc["crowding"] = {
            "dates": cdates,
            "asof": crowd["asof"],
            "n_etf": crowd.get("n_etf"), "expect": crowd.get("expect"),
            "rz": [_r(v, 2) for v in agg["rzye_yi"]],
            "rq": [_r(v, 2) for v in agg["rqye_yi"]],
            "rz_pct": [_r(v, 3) for v in agg["rz_pct"]],
            "aum": [_r(v, 1) for v in agg["aum"]],
            "mkt_rz": [_r(v, 1) for v in agg["mkt_rzye"]],
            "mkt_dates": crowd.get("mkt_dates") or cdates,
            "mkt_only": crowd.get("mkt_vals") or [],
            "etfs": crowd["etfs"],
        }

    with open(os.path.join(DATA, "deriv_data.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    with open(os.path.join(DATA, "deriv_data.js"), "w", encoding="utf-8") as f:
        f.write("window.DERIV_DATA=")
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    if crowd is not None:
        pd.DataFrame(crowd["etfs"]).to_csv(os.path.join(DATA, "crowding.csv"),
                                           index=False, encoding="utf-8-sig")

    print(f"\n=== 完成 {time.time() - t0:.0f}s ===")
    if crowd is not None:
        e = crowd["series"].iloc[-1]
        print(f"  核心池融资余额 {e['rzye_yi']:,.1f} 亿（占规模 {e['rz_pct']:.2f}%），"
              f"融券 {e['rqye_yi']:,.1f} 亿")
    return 0


if __name__ == "__main__":
    sys.exit(main())
