"""期权隐含风险中性矩 → data/options_data.js

数据源与口径（全部实测确认，见 method.html）：
  1) Tushare opt_basic：合约元数据（行权价 / C-P / 到期日）。必须按 opt_code 过滤。
  2) Tushare opt_daily：价格。**Tushare 不提供任何 IV 字段**，须自己反算。
     - 单次硬上限 15000 行，SSE 约 700 行/日 → 按「月」分块，块内校验是否被截断。
     - 必须带 exchange，否则会混入其他交易所（实测含上期所锌期权）。
  3) Tushare shibor：无风险利率（取 3M，按日期排序后 as-of 取最近值）。
     **注意返回未按日期排序**，直接 iloc[-1] 会拿到最早一天。
  4) Tushare fund_daily：标的收盘价（校验用）。

隐含波动率反算：
  - 先用 ATM 附近 call-put 平价反推远期 F（自动吸收分红/借券成本）。
  - 再用 Black-76 二分法由结算价求 IV。用结算价而非收盘价：中金所结算是
    均价性质，比收盘价稳。

曲面截断（关键，实测必需）：
  - mnes <= 1.20 且 settle >= 0.002。
  - 原因：ETF 期权最小报价单位 0.0001，深度虚值合约结算价常只有 0.0006~0.002，
    价格动一个 tick 反算 IV 就跳 2~3 个点。不截断时 mfis 有 46% 的概率为正
    （股指期权应恒为负偏），截断后降到 12.5%。

指标选择（实测依据）：
  - 主指标 RR25 = IV(25Δ put) − IV(25Δ call)，单位 pp。正值＝左尾更贵（常态）。
    delta 口径天然免疫「每天可用曲面宽度不同」的问题：原始 mfis 在曲面上会
    因为右翼延伸更远而被拉正（11-26 宽度 0.204 → mfis +0.027；11-27 宽度
    0.312 → mfis +1.028，但两天真实 skew 差异没这么大）。
  - 30/60/90 天固定期限：对原始到期做线性插值，避免近月从 35 天缩到 22 天
    造成的伪跳变。
  - qmoms 的 mfis/mfik/rix 作为附加信息输出，qmoms 不可用时自动跳过，
    不影响主指标。

用法：
  python3 fetch_options.py              # 增量（回补最近 10 个交易日）
  python3 fetch_options.py --days 250   # 首次回补 250 个交易日
"""
import argparse
import json
import os
import sys
import time
from datetime import datetime
from math import exp, log, sqrt
from statistics import NormalDist

import numpy as np
import pandas as pd

import config
import tushare_source as ts

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
RAW = os.path.join(DATA, "raw")

OUT_JS = os.path.join(DATA, "options_data.js")
OUT_JSON = os.path.join(DATA, "options_data.json")
BASIC_CSV = os.path.join(RAW, "opt_basic.csv")
DAILY_CSV = os.path.join(RAW, "opt_daily.csv")
RATE_CSV = os.path.join(RAW, "shibor3m.csv")

# 标的：两者都在 SSE，一次 opt_daily 调用同时覆盖，边际成本为零
UNDERLYINGS = [
    dict(code="510300", name="沪深300ETF", opt_code="OP510300.SH", primary=True),
    dict(code="588000", name="科创50ETF", opt_code="OP588000.SH", primary=False),
]
EXCHANGE = "SSE"

MNES_MAX = 1.20          # 曲面右翼截断
MIN_SETTLE = 0.002       # 剔除只值几个 tick 的合约
TENOR_MIN, TENOR_MAX = 18, 140
# 不做「固定 30/60/90 天」插值：实测每日只有 2~3 个到期、最近月从 19 漂到 51 天，
# 强行插到固定期限会把覆盖率压到 45%（510300 30d 只有 112/249 天）。
# 改为按当日到期排序分档——近月/次月/季月，这正是交易员报价的口径，
# 覆盖率 246/249 = 99%。每档的实际天数一并输出，滚动跳变已知在 1pp 量级。
BUCKETS = [("near", 1), ("mid", 2), ("far", 3)]

ND = NormalDist()


# ---------------------------------------------------------------- 定价与反解
def _bs(F, K, T, r, v, call):
    if T <= 0 or v <= 0:
        return max((F - K) if call else (K - F), 0.0) * exp(-r * T)
    d1 = (log(F / K) + 0.5 * v * v * T) / (v * sqrt(T))
    d2 = d1 - v * sqrt(T)
    if call:
        return exp(-r * T) * (F * ND.cdf(d1) - K * ND.cdf(d2))
    return exp(-r * T) * (K * ND.cdf(-d2) - F * ND.cdf(-d1))


def _iv(px, F, K, T, r, call):
    """Black-76 隐含波动率，二分法。不依赖初值，price 单调，120 次足够收敛。"""
    lo, hi = 1e-4, 4.0
    for _ in range(120):
        mid = 0.5 * (lo + hi)
        if _bs(F, K, T, r, mid, call) < px:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def _delta(F, K, T, v, call):
    if T <= 0 or v <= 0:
        return 0.0
    d1 = (log(F / K) + 0.5 * v * v * T) / (v * sqrt(T))
    return ND.cdf(d1) if call else ND.cdf(d1) - 1.0


# ---------------------------------------------------------------- 抓取
def fetch_rate():
    """SHIBOR 3M → 连续复利年化利率（小数）。返回按日期升序的 DataFrame。"""
    old = pd.DataFrame()
    if os.path.exists(RATE_CSV):
        old = pd.read_csv(RATE_CSV)
    start = "20170101"
    if len(old):
        last = pd.to_datetime(old["date"]).max()
        start = (last - pd.Timedelta(days=15)).strftime("%Y%m%d")
    try:
        df = ts._query("shibor", {"start_date": start,
                                  "end_date": datetime.now().strftime("%Y%m%d")}, "date,3m")
    except Exception as ex:
        print(f"   [opt] shibor 失败：{str(ex)[:60]}")
        df = pd.DataFrame()
    if len(df):
        df = df.rename(columns={"3m": "rate_pct"})
        df["date"] = pd.to_datetime(df["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
        df["rate_pct"] = pd.to_numeric(df["rate_pct"], errors="coerce")
        df = df.dropna()
        df = pd.concat([old, df], ignore_index=True) if len(old) else df
        df = df.drop_duplicates("date").sort_values("date")   # 必须排序，接口未保证
        df.to_csv(RATE_CSV, index=False)
    if not len(old) and not len(df):
        return pd.DataFrame(columns=["date", "rate_pct"])
    out = pd.read_csv(RATE_CSV) if not len(df) else df
    return out.sort_values("date").reset_index(drop=True)


def fetch_basic():
    """所有标的的合约元数据，一次抓全再本地按 opt_code 切。"""
    frames = []
    for u in UNDERLYINGS:
        try:
            df = ts._query("opt_basic", {"opt_code": u["opt_code"]},
                           "ts_code,call_put,exercise_price,maturity_date,list_date,delist_date")
        except Exception as ex:
            print(f"   [opt] opt_basic {u['code']} 失败：{str(ex)[:60]}")
            continue
        if not len(df):
            continue
        df["underlying"] = u["code"]
        df["exercise_price"] = pd.to_numeric(df["exercise_price"], errors="coerce")
        frames.append(df)
    if not frames:
        return pd.DataFrame()
    out = pd.concat(frames, ignore_index=True).dropna(subset=["exercise_price"])
    out.to_csv(BASIC_CSV, index=False)
    return out


def _months(from_ym, to_ym):
    y, m = int(from_ym[:4]), int(from_ym[4:])
    out = []
    while f"{y:04d}{m:02d}" <= to_ym:
        out.append(f"{y:04d}{m:02d}")
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return out


def fetch_daily(days):
    """按月分块抓 opt_daily。返回累积后的 DataFrame（date 为 YYYY-MM-DD）。"""
    old = pd.DataFrame()
    if os.path.exists(DAILY_CSV):
        old = pd.read_csv(DAILY_CSV)
        old["date"] = old["date"].astype(str)
    have = set(old["date"].unique()) if len(old) else set()

    cal = ts._query("trade_cal", {"exchange": EXCHANGE, "start_date": "20200101",
                                  "end_date": datetime.now().strftime("%Y%m%d"), "is_open": "1"},
                    "cal_date")
    opens = sorted(cal["cal_date"].astype(str))
    want = opens[-days:] if days else opens[-10:]
    need = [d for d in want if f"{d[:4]}-{d[4:6]}-{d[6:]}" not in have]

    if not need:
        print(f"   [opt] opt_daily 已覆盖 {len(have)} 天，无需抓取")
        return old

    iso = lambda d: f"{d[:4]}-{d[4:6]}-{d[6:]}"
    # 块大小：实测 SSE 约 700 行/日，15000 上限 ≈ 21 个交易日，取 4 周保守
    chunks, cur = [], [need[0]]
    for d in need[1:]:
        same_month = d[:6] == cur[-1][:6]
        if same_month and len(cur) < 15:
            cur.append(d)
        else:
            chunks.append(cur)
            cur = [d]
    chunks.append(cur)

    frames = [old] if len(old) else []
    for ci, ch in enumerate(chunks, 1):
        a, b = ch[0], ch[-1]
        try:
            df = ts._query("opt_daily", {"start_date": a, "end_date": b, "exchange": EXCHANGE},
                           "ts_code,trade_date,settle,close,vol,oi")
        except Exception as ex:
            print(f"   [opt] 块 {a}~{b} 失败：{str(ex)[:60]}")
            continue
        if not len(df):
            continue
        got = sorted(df["trade_date"].astype(str).unique())
        missing = [d for d in ch if d not in got]
        if len(df) >= 15000 or missing:
            # 触上限或有缺日：退回逐日抓，保证不漏
            print(f"   [opt] 块 {a}~{b} 不完整（{len(df)} 行，缺 {len(missing)} 天），逐日补")
            for d in missing or ch:
                try:
                    one = ts._query("opt_daily", {"trade_date": d, "exchange": EXCHANGE},
                                    "ts_code,trade_date,settle,close,vol,oi")
                    if len(one):
                        df = pd.concat([df[df["trade_date"].astype(str) != d], one],
                                       ignore_index=True)
                except Exception:
                    pass
                time.sleep(0.2)
        df["date"] = pd.to_datetime(df["trade_date"].astype(str), format="%Y%m%d").dt.strftime("%Y-%m-%d")
        for c in ("settle", "close", "vol", "oi"):
            if c in df.columns:
                df[c] = pd.to_numeric(df[c], errors="coerce")
        frames.append(df.drop(columns=["trade_date"]))
        print(f"   [opt] 块 {ci}/{len(chunks)} {a}~{b}: {len(df)} 行, {df['date'].nunique()} 天")
        time.sleep(0.3)

    out = pd.concat(frames, ignore_index=True)
    out = out.drop_duplicates(["ts_code", "date"]).sort_values("date")
    out.to_csv(DAILY_CSV, index=False)
    return out


# ---------------------------------------------------------------- 曲面
def build_surfaces(basic, daily, rate):
    """逐 (标的, 日期, 到期) 反算 IV 曲面，返回长表。"""
    rate = rate.sort_values("date").reset_index(drop=True)
    recs = []
    for u in UNDERLYINGS:
        b = basic[basic["underlying"] == u["code"]]
        if not len(b):
            continue
        m = b.merge(daily, on="ts_code", how="inner").dropna(subset=["settle"])
        if not len(m):
            continue
        for date, gd in m.groupby("date"):
            r_row = rate[rate["date"] <= date]
            r = float(r_row["rate_pct"].iloc[-1]) / 100 if len(r_row) else 0.02
            tr = pd.Timestamp(date)
            for mat, g in gd.groupby("maturity_date"):
                T = (pd.Timestamp(f"{mat[:4]}-{mat[4:6]}-{mat[6:]}") - tr).days / 365
                if not (TENOR_MIN / 365 < T < TENOR_MAX / 365):
                    continue
                piv = g.pivot_table(index="exercise_price", columns="call_put",
                                    values="settle").dropna()
                if len(piv) < 5:
                    continue
                kATM = (piv["C"] - piv["P"]).abs().idxmin()
                F = kATM + exp(r * T) * (piv.loc[kATM, "C"] - piv.loc[kATM, "P"])
                if not (F > 0):
                    continue
                for _, x in g.iterrows():
                    K = x["exercise_price"]
                    call = x["call_put"] == "C"
                    px = x["settle"]
                    if not (px and px > 0):
                        continue
                    intrin = max((F - K) if call else (K - F), 0.0) * exp(-r * T)
                    if px <= intrin * 1.02:
                        continue
                    v = _iv(px, F, K, T, r, call)
                    if not (0.01 < v < 3):
                        continue
                    mn = K / F
                    if (call and mn < 1) or ((not call) and mn >= 1):
                        continue
                    recs.append(dict(
                        underlying=u["code"], date=date, days=round(T * 365),
                        mnes=round(mn, 6), iv=round(v, 6),
                        settle=float(px), oi=float(x["oi"]) if pd.notna(x["oi"]) else None,
                        F=round(F, 6), rate=r,
                        delta=round(_delta(F, K, T, v, call), 6),
                    ))
    return pd.DataFrame(recs)


def _iv_at_delta(seg, target):
    """在 delta 轴上线性插值取 IV；超出可用范围返回 None（不做外推）。

    不外推是刻意的：外推会把「曲面延伸到哪」变成信号，而那取决于当天
    有多少合约有有效报价，不是市场信息。
    """
    if len(seg) < 3:
        return None
    lo, hi = float(seg["delta"].min()), float(seg["delta"].max())
    if target < lo or target > hi:
        return None
    return float(np.interp(target, seg["delta"].values, seg["iv"].values))


def moments_per_surface(surf):
    """单张曲面 → 指标 dict。截断后计算，delta 口径为主。"""
    s = surf[(surf["mnes"] <= MNES_MAX) & (surf["settle"] >= MIN_SETTLE)]
    if len(s) < 8:
        return None
    P = s[s["delta"] < 0].sort_values("delta")
    C = s[s["delta"] > 0].sort_values("delta")

    def get(t, side):
        seg = P if side < 0 else C
        return _iv_at_delta(seg, t)

    p25, c25 = get(-0.25, -1), get(0.25, 1)
    p10, c10 = get(-0.10, -1), get(0.10, 1)
    p40, c40 = get(-0.40, -1), get(0.40, 1)
    # ATM：在 mnes=1 处线性插值。不能用固定 delta 点——实测 put delta 最大只到
    # -0.02 左右，取 -0.02 会常落在可用范围外，导致 ATM 恒为空。
    atm = None
    pts = s.sort_values("mnes")
    if len(pts) >= 2:
        below = pts[pts["mnes"] <= 1.0]
        above = pts[pts["mnes"] >= 1.0]
        if len(below) and len(above):
            a, b = below.iloc[-1], above.iloc[0]
            span = b["mnes"] - a["mnes"]
            w = 0.0 if span <= 0 else (1.0 - a["mnes"]) / span
            atm = float(a["iv"]) * (1 - w) + float(b["iv"]) * w
        else:
            atm = float(pts.iloc[(pts["mnes"] - 1.0).abs().argmin()]["iv"])

    out = dict(n=int(len(s)),
               fwd=round(float(s["F"].iloc[0]), 4),
               atm_iv=None if atm is None else round(atm * 100, 2),
               rr25=None if (p25 is None or c25 is None) else round((p25 - c25) * 100, 2),
               rr10=None if (p10 is None or c10 is None) else round((p10 - c10) * 100, 2),
               rr40=None if (p40 is None or c40 is None) else round((p40 - c40) * 100, 2),
               mnes_lo=round(float(s["mnes"].min()), 3),
               mnes_hi=round(float(s["mnes"].max()), 3),
               width=round(float(s["mnes"].max() - s["mnes"].min()), 3))
    return out


def qmoms_moments(s):
    """qmoms 附加指标。未安装/失败则返回空 dict，不影响主指标。"""
    try:
        from qmoms import default_params, qmoms_compute
    except Exception:
        return {}
    try:
        o = qmoms_compute(mnes=s["mnes"].values, vol=s["iv"].values,
                          days=int(s["days"].median()), rate=float(s["rate"].iloc[0]),
                          params=default_params)
        d = dict(o)
        keep = {}
        for k in ("mfiv_bkm", "mfis", "mfik", "rix", "slopedn", "slopeup", "cvix_mnes20"):
            if k in d and d[k] is not None:
                try:
                    # rix 量级约 1e-3，4 位小数会被抹成 0，单独给 6 位
                    keep[k] = round(float(d[k]), 6 if k == "rix" else 4)
                except Exception:
                    pass
        return keep
    except Exception:
        return {}


def compute(surf, use_qmoms):
    """曲面长表 → 逐 (标的, 日期, 到期) 指标，再按当日排序分近月/次月/季月。"""
    rows = []
    for (u, date, days), g in surf.groupby(["underlying", "date", "days"]):
        m = moments_per_surface(g)
        if not m:
            continue
        m.update(underlying=u, date=date, days=int(days))
        if use_qmoms:
            s_ = g[(g["mnes"] <= MNES_MAX) & (g["settle"] >= MIN_SETTLE)]
            m.update(qmoms_moments(s_))
        rows.append(m)
    raw = pd.DataFrame(rows)
    if not len(raw):
        return raw, raw

    ranked = []
    for (u, date), g in raw.groupby(["underlying", "date"]):
        g = g.sort_values("days")
        for name, rank in BUCKETS:
            if len(g) < rank:
                continue
            r = g.iloc[rank - 1].to_dict()
            r["bucket"] = name
            ranked.append(r)
    return raw, pd.DataFrame(ranked)


# ---------------------------------------------------------------- 输出
def _series(fixed, u, bucket, col):
    if col not in fixed.columns:
        return []
    g = fixed[(fixed["underlying"] == u) & (fixed["bucket"] == bucket)].sort_values("date")
    if not len(g):
        return []
    return [None if pd.isna(v) else float(v) for v in g[col]]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=10, help="回补最近 N 个交易日")
    ap.add_argument("--no-qmoms", action="store_true", help="跳过 qmoms 附加指标")
    args = ap.parse_args()

    if not ts.enabled():
        print("TUSHARE_TOKEN 未配置，跳过期权数据")
        return 1
    t0 = time.time()
    print(f"=== 期权隐含矩 {datetime.now():%Y-%m-%d %H:%M} ===")

    rate = fetch_rate()
    print(f"   [opt] shibor {len(rate)} 条，最新 {rate.iloc[-1]['date']} {rate.iloc[-1]['rate_pct']:.2f}%"
          if len(rate) else "   [opt] shibor 缺失")
    basic = fetch_basic()
    print(f"   [opt] opt_basic {len(basic)} 个合约")
    daily = fetch_daily(args.days)
    print(f"   [opt] opt_daily {len(daily)} 行，{daily['date'].nunique() if len(daily) else 0} 天")

    surf = build_surfaces(basic, daily, rate)
    if not len(surf):
        print("   曲面为空，退出")
        return 1
    surf.to_csv(os.path.join(RAW, "opt_surface.csv"), index=False)
    print(f"   [opt] 曲面 {len(surf)} 点，{surf['date'].nunique()} 天，标的 {sorted(surf['underlying'].unique())}")

    use_q = not args.no_qmoms
    raw, fixed = compute(surf, use_q)
    if not len(fixed):
        print("   指标为空，退出")
        return 1
    dates = sorted(fixed["date"].unique())
    print(f"   [opt] 分档指标 {len(fixed)} 条，{len(dates)} 天（{dates[0]} ~ {dates[-1]}）")

    def pack(u):
        d = {"code": u["code"], "name": u["name"], "primary": u["primary"]}
        for name, _ in BUCKETS:
            d[name] = {c: _series(fixed, u["code"], name, c)
                       for c in ("days", "fwd", "atm_iv", "rr25", "rr10", "rr40",
                                 "mfis", "mfik", "rix", "n", "width")}
        return d

    doc = {
        "meta": {
            "generated_at": f"{datetime.now():%Y-%m-%d %H:%M}",
            "asof": dates[-1],
            "from": dates[0],
            "days": len(dates),
            "sources": {
                "prices": "Tushare opt_daily（交易所结算价，SSE）",
                "contracts": "Tushare opt_basic",
                "rate": "Tushare shibor 3M（as-of，转连续复利）",
            },
            "params": {"mnes_max": MNES_MAX, "min_settle": MIN_SETTLE,
                       "tenor_range": [TENOR_MIN, TENOR_MAX],
                       "buckets": [b[0] for b in BUCKETS]},
            "qmoms": bool(use_q and "mfis" in fixed.columns and fixed["mfis"].notna().any()),
            "note": ("IV 由结算价反算（Black-76，ATM 平价推远期 F）。曲面截断 "
                     f"mnes≤{MNES_MAX} 且 settle≥{MIN_SETTLE}：深度虚值合约价格只值几个 "
                     "tick，不截断会让偏度符号系统性翻转。主指标为 delta 口径的 RR25。"),
        },
        "dates": dates,
        "underlyings": [pack(u) for u in UNDERLYINGS],
    }
    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    with open(OUT_JS, "w", encoding="utf-8") as f:
        f.write("window.OPTIONS_DATA=")
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    # 摘要
    for u in UNDERLYINGS:
        for name, _ in BUCKETS:
            rr = _series(fixed, u["code"], name, "rr25")
            iv = _series(fixed, u["code"], name, "atm_iv")
            dy = _series(fixed, u["code"], name, "days")
            v_rr = [x for x in rr if x is not None]
            v_iv = [x for x in iv if x is not None]
            v_dy = [x for x in dy if x is not None]
            if v_rr or v_iv:
                print(f"   {u['code']} {name:4s}: {v_dy[-1] if v_dy else '—':>3}d  "
                      f"ATM {v_iv[-1] if v_iv else '—'}%  RR25 {v_rr[-1] if v_rr else '—'}pp  "
                      f"(有效 {len(v_rr)}/{len(rr)} 天)")
    print(f"=== 完成 {time.time() - t0:.0f}s → {OUT_JS} ===")
    return 0


if __name__ == "__main__":
    sys.exit(main())
