#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""衍生品/两融数据管线 → data/deriv_data.json / .js / basis.csv / crowding.csv

两块内容：
1. 基差：IF/IH/IC/IM 主力合约的年化基差（含期限结构、IM−IF 价差）
2. 拥挤度：核心池 ETF 的融资/融券余额、期货持仓量、全市场两融余额

设计原则：本脚本失败不应影响主看板发布，因此 run_update.py 里做降级处理。
    python3 fetch_deriv.py            # 增量
    python3 fetch_deriv.py --force    # 全量重抓（首次或修数据时用）
"""
import argparse
import json
import os
import sys
import time
from datetime import datetime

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


def build_basis(force=False):
    """主力合约年化基差。主力 = 当日持仓量最大的合约。"""
    out = {}
    all_dates = set()

    # 预扫：先把四个品种的合约表拿到，再一次性批量拉所有在交易合约的日线。
    # 原来逐合约请求 16 次，单次 15s 上下，占了本脚本四分之一的时间。
    plans, live_all = {}, []
    for prod, meta in ds.FUT_PRODUCTS.items():
        spot = ds.index_close(meta["index"]).rename(columns={"close": "spot"})
        if not len(spot):
            print(f"   [basis] {prod} 缺少现货序列，跳过")
            continue
        contracts = ds.fetch_contracts(prod, START)
        if not len(contracts):
            continue
        # 已摘牌超过 5 天的合约不会再有新数据：只读缓存，完全不发请求
        cutoff = (pd.Timestamp.today() - pd.Timedelta(days=5)).strftime("%Y-%m-%d")
        # delist_date 是 YYYYMMDD，必须先格式化再比较，否则会误判为全部“未到期”
        delist = pd.to_datetime(contracts["delist_date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
        live = set(contracts.loc[delist >= cutoff, "ts_code"])
        plans[prod] = dict(spot=spot, contracts=contracts, live=live,
                           expiry=dict(zip(contracts["ts_code"], contracts["delist_date"])))
        live_all.extend(sorted(live))
    if live_all:
        ds.prefetch_fut_daily(live_all, START, force)

    for prod, plan in plans.items():
        spot, contracts, live = plan["spot"], plan["contracts"], plan["live"]
        expiry = plan["expiry"]
        frames = []
        calls = 0
        for i, code in enumerate(contracts["ts_code"]):
            cache = os.path.join(ds.RAW, f"fut_{code.replace('.', '_')}.csv")
            try:
                if not force and code not in live and os.path.exists(cache):
                    df = pd.read_csv(cache)
                else:
                    df = ds.fetch_fut_daily(code, START, force=force)
                    if code not in ds._BATCHED_FUT:
                        calls += 1
            except Exception as e:
                print(f"   [basis] {code} 抓取失败 {str(e)[:60]}")
                continue
            if len(df):
                df = df.copy()
                df["code"] = code
                df["delist"] = expiry.get(code)
                frames.append(df[["date", "code", "close", "settle", "oi", "delist"]])
            if i % 20 == 19:
                print(f"   [basis] {prod} {i + 1}/{len(contracts)}")
        if not frames:
            continue
        long = pd.concat(frames, ignore_index=True)
        long = long.merge(spot, on="date", how="inner")
        if long.empty:
            continue
        long["dte"] = (pd.to_datetime(long["delist"]) - pd.to_datetime(long["date"])).dt.days
        long = long[(long["dte"] > 0) & long["spot"].gt(0)]
        long["basis_pct"] = (long["close"] - long["spot"]) / long["spot"] * 100
        long["basis_ann"] = long["basis_pct"] * 365 / long["dte"]

        # 每日按持仓量取主力 + 次主力
        rows = []
        for d, g in long.groupby("date"):
            g = g.sort_values("oi", ascending=False)
            if not len(g):
                continue
            top = g.iloc[0]
            nxt = g.iloc[1] if len(g) > 1 else None
            rows.append({
                "date": d,
                "basis_ann": _r(top["basis_ann"]),
                "basis_pct": _r(top["basis_pct"]),
                "dte": int(top["dte"]),
                "oi": _r(top["oi"], 0),
                "code": top["code"],
                "next_ann": _r(nxt["basis_ann"]) if nxt is not None else None,
                "next_code": nxt["code"] if nxt is not None else None,
            })
        s = pd.DataFrame(rows).sort_values("date").reset_index(drop=True)
        out[prod] = s
        all_dates |= set(s["date"])
        print(f"   [basis] {prod} {len(s)} 个交易日，年化基差 {s['basis_ann'].iloc[-1]:+.2f}%（API {calls} 次，其余读缓存）")

    return out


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
    """
    import pandas as pd
    cache = os.path.join(DATA, "raw", "citic_net_short.csv")
    hist = pd.DataFrame()
    if os.path.exists(cache):
        hist = pd.read_csv(cache)
    last = hist["date"].max() if len(hist) else "2018-01-01"
    start = (pd.to_datetime(last) - pd.Timedelta(days=10)).strftime("%Y%m%d")
    # 这段时间已经入过库的日期不再重抓：原来每次固定回补 10 天，工作日每天一次
    # fut_holding 请求（单次 30s 上下），占了本脚本三分之一的耗时
    have = set(hist["date"]) if len(hist) else set()
    rows = {}
    # 逐日抓（fut_holding 需要 trade_date + exchange，且 symbol 过滤不生效）
    from datetime import date as _d, timedelta as _td
    d = _d.today()
    while d.strftime("%Y%m%d") >= start:
        if d.weekday() < 5 and d.strftime("%Y-%m-%d") not in have:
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
                        rows[d.strftime("%Y-%m-%d")] = int((g["short_hld"] - g["long_hld"]).sum())
            except Exception:
                pass
            time.sleep(0.35)
        d -= _td(days=1)
        if len(rows) >= days:
            break
    if not rows:
        return None
    new = pd.DataFrame({"date": list(rows), "net_short": list(rows.values())})
    out = pd.concat([hist, new], ignore_index=True).drop_duplicates("date").sort_values("date")
    out = out.tail(500)
    os.makedirs(os.path.dirname(cache), exist_ok=True)
    out.to_csv(cache, index=False)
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

    print("[1/2] 股指期货基差 …")
    basis = build_basis(force=args.force)

    print("[2/2] 两融与持仓 …")
    crowd = build_crowding(payload)

    print("[额外] 中信期货股指净空头 …")
    try:
        citic = build_citic_net_short()
    except Exception as e:
        citic = None
        print(f"  失败（不影响其它数据）：{str(e)[:80]}")

    dates = sorted({d for s in basis.values() for d in s["date"]}) if basis else []
    doc = {
        "meta": {
            "generated_at": f"{datetime.now():%Y-%m-%d %H:%M}",
            "start": dates[0] if dates else None,
            "end": dates[-1] if dates else None,
            "products": list(basis.keys()),
            "note": "期权持仓量因 Tushare opt_daily 单次返回上限 15000 行且标的过滤失效，未纳入",
        },
        "dates": dates,
        "basis": {p: {
            "ann": [s.set_index("date")["basis_ann"].get(d) for d in dates],
            "pct": [s.set_index("date")["basis_pct"].get(d) for d in dates],
            "oi": [s.set_index("date")["oi"].get(d) for d in dates],
            "next": [s.set_index("date")["next_ann"].get(d) for d in dates],
        } for p, s in basis.items()},
        "latest_basis": {p: s.iloc[-1].to_dict() for p, s in basis.items()},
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

    # IM − IF 年化基差价差（小盘相对大盘的对冲成本）
    if "IM" in doc["basis"] and "IF" in doc["basis"]:
        im, iff = doc["basis"]["IM"]["ann"], doc["basis"]["IF"]["ann"]
        doc["spread_im_if"] = [None if a is None or b is None else round(a - b, 2) for a, b in zip(im, iff)]

    with open(os.path.join(DATA, "deriv_data.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    with open(os.path.join(DATA, "deriv_data.js"), "w", encoding="utf-8") as f:
        f.write("window.DERIV_DATA=")
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    if basis:
        bdf = pd.DataFrame({"日期": dates})
        for p, s in basis.items():
            m = s.set_index("date")
            bdf[f"{p}年化基差(%)"] = [m["basis_ann"].get(d) for d in dates]
            bdf[f"{p}持仓量(手)"] = [m["oi"].get(d) for d in dates]
        bdf.to_csv(os.path.join(DATA, "basis.csv"), index=False, encoding="utf-8-sig")
    if crowd is not None:
        pd.DataFrame(crowd["etfs"]).to_csv(os.path.join(DATA, "crowding.csv"), index=False, encoding="utf-8-sig")

    print(f"\n=== 完成 {time.time() - t0:.0f}s ===")
    print(f"基差区间 {doc['meta']['start']} ~ {doc['meta']['end']}，品种 {list(basis.keys())}")
    if basis:
        for p, s in basis.items():
            r = s.iloc[-1]
            print(f"  {p}: {r['code']} 年化 {r['basis_ann']:+.2f}%  剩 {r['dte']} 天  OI {r['oi']:,.0f}")
    if crowd is not None:
        e = crowd["series"].iloc[-1]
        print(f"  核心池融资余额 {e['rzye_yi']:,.1f} 亿（占规模 {e['rz_pct']:.2f}%），融券 {e['rqye_yi']:,.1f} 亿")
    return 0


if __name__ == "__main__":
    sys.exit(main())
