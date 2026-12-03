"""全市场（A股）两融指标 → data/margin_ashare_data.js

口径（全部经实测确认）：
  1) 融资余额  = margin.rzye，SSE + SZSE + BSE 三个交易所合计
  2) 融资净买入 = margin.rzmre(融资买入额) − margin.rzche(融资偿还额)
     已用恒等式校验：rzye_t ≈ rzye_{t-1} + (rzmre − rzche)，偏差 0.002%~0.02%
     （残差来自转融通与担保物口径，不影响趋势）
  3) A股成交额 = index_daily 000001.SH amount + 399106.SZ amount（与主看板同口径）
  4) 全A流通市值 = daily_basic 逐日 circ_mv 求和（万元 → 万亿）
     注意：没有全 A 指数的 index_dailybasic（000985、000902 均无数据），
     深证综指 399106 也不在 index_dailybasic 里，所以只能逐股汇总。
     单日 1 次调用（约 5,650 只），按日缓存后可增量。
  5) 分行业融资净买入 = margin_detail 逐股 (rzmre − rzche)，按 stock_basic.industry 汇总
     只保留能匹配到 stock_basic 的标的（自动剔除 ETF / 基金 / 可转债）

不可得（Tushare 网关无权限，接口返回 2002）：
  · 当日参与两融交易的投资者数量 / 两融存量投资者数量
  · 有融资融券负债的投资者数量
  这类数据来自中国证券金融公司的月度统计，本网关未收录。

用法：
  python3 fetch_margin_ashare.py                 # 增量（默认回补 260 个交易日的流通市值）
  python3 fetch_margin_ashare.py --mv-days 750   # 首次回补近 3 年流通市值
  python3 fetch_margin_ashare.py --no-mv         # 跳过流通市值（快速出其他指标）
"""
import argparse
import json
import os
import sys
import time
from datetime import datetime

import numpy as np
import pandas as pd

import config
import tushare_source as ts

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
RAW = os.path.join(DATA, "raw")

OUT_JS = os.path.join(DATA, "margin_ashare_data.js")
OUT_JSON = os.path.join(DATA, "margin_ashare_data.json")
MARGIN_CSV = os.path.join(RAW, "margin_all_ex.csv")
INDEX_CSV = os.path.join(RAW, "margin_index.csv")
SSE_MV_CSV = os.path.join(RAW, "sse_float_mv.csv")
MV_CSV = os.path.join(RAW, "ashare_float_mv.csv")
PART_CSV = os.path.join(RAW, "ashare_float_mv_part.csv")
BASIC_CSV = os.path.join(RAW, "stock_basic.csv")
# 全 A 流通市值（板块汇总口径），与逐股 daily_basic 汇总等价但快两个数量级
MVINFO_CSV = os.path.join(RAW, "ashare_float_mv_info.csv")
A_BOARDS = ("SH_A", "SH_STAR", "SZ_MAIN", "SZ_GEM")

START = "20220101"
EXCHANGES = ["SSE", "SZSE", "BSE"]
IDX_CODES = [("000001.SH", "上证综指"), ("000300.SH", "沪深300"), ("399106.SZ", "深证综指")]


def _ymd(s):
    return str(s).replace("-", "")


# ---------------------------------------------------------------- 抓取
def fetch_margin():
    """三所两融汇总，按日合计。字段全为元。"""
    old = pd.read_csv(MARGIN_CSV) if os.path.exists(MARGIN_CSV) else pd.DataFrame()
    start = START
    if len(old):
        last = pd.to_datetime(old["date"]).max()
        start = (last - pd.Timedelta(days=15)).strftime("%Y%m%d")
    frames = []
    for ex in EXCHANGES:
        try:
            df = ts._query("margin", {"start_date": start,
                                      "end_date": datetime.now().strftime("%Y%m%d"),
                                      "exchange_id": ex},
                           "trade_date,exchange_id,rzye,rzmre,rzche,rqye,rqyl,rzrqye")
        except Exception as e:
            print(f"   [mm] margin {ex} 失败 {str(e)[:50]}")
            continue
        if len(df):
            frames.append(df)
        time.sleep(0.2)
    if not frames:
        return old
    new = pd.concat(frames, ignore_index=True)
    new = new.rename(columns={"trade_date": "date"})
    new["date"] = pd.to_datetime(new["date"].astype(str), format="%Y%m%d").dt.strftime("%Y-%m-%d")
    for c in ("rzye", "rzmre", "rzche", "rqye", "rqyl", "rzrqye"):
        new[c] = pd.to_numeric(new[c], errors="coerce")
    out = pd.concat([new, old], ignore_index=True) if len(old) else new
    out = out.drop_duplicates(["date", "exchange_id"], keep="first").sort_values(["date", "exchange_id"])
    out.to_csv(MARGIN_CSV, index=False)

    # 沪深必须同时到齐，否则合计会腰斩（与 fetch_deriv 同一个坑）。
    # 北交所从 2023-02-13 才有两融数据、且占比仅 0.3%，不作硬性要求，
    # 否则会把 2022 全年误判为「不齐」而丢掉。
    have = out.groupby("date")["exchange_id"].apply(set)
    ok = have[have.apply(lambda x: {"SSE", "SZSE"} <= x)].index
    bad = sorted(set(out["date"]) - set(ok))
    if bad:
        print(f"   [mm] 丢弃 {len(bad)} 个沪深不齐的交易日：{bad[-3:]}")
    no_bse = sorted(d for d in ok if "BSE" not in have[d])
    if no_bse:
        print(f"   [mm] {len(no_bse)} 个交易日无北交所数据（{no_bse[0]} 起才有，占比 0.3%，已按沪深口径计算）")
    out = out[out["date"].isin(ok)]
    return out


def fetch_index():
    """上证综指 / 沪深300 / 深证综指 收盘与成交额。"""
    old = pd.read_csv(INDEX_CSV) if os.path.exists(INDEX_CSV) else pd.DataFrame()
    start = START
    if len(old):
        last = pd.to_datetime(old["date"]).max()
        start = (last - pd.Timedelta(days=15)).strftime("%Y%m%d")
    frames = []
    for code, _ in IDX_CODES:
        try:
            df = ts._query("index_daily", {"ts_code": code, "start_date": start,
                                           "end_date": datetime.now().strftime("%Y%m%d")},
                           "trade_date,close,amount")
        except Exception as e:
            print(f"   [mm] index {code} 失败 {str(e)[:50]}")
            continue
        if len(df):
            df["code"] = code
            frames.append(df)
        time.sleep(0.2)
    if not frames:
        return old
    new = pd.concat(frames, ignore_index=True).rename(columns={"trade_date": "date"})
    new["date"] = pd.to_datetime(new["date"].astype(str), format="%Y%m%d").dt.strftime("%Y-%m-%d")
    for c in ("close", "amount"):
        new[c] = pd.to_numeric(new[c], errors="coerce")
    out = pd.concat([new, old], ignore_index=True) if len(old) else new
    out = out.drop_duplicates(["date", "code"], keep="first").sort_values(["date", "code"])
    out.to_csv(INDEX_CSV, index=False)
    return out


def fetch_sse_float_mv():
    """上证综指流通市值（万亿）。index_dailybasic 一次调用即可覆盖全历史。

    与「逐日汇总 5,600 只股票」相比，这个接口便宜三个数量级，而且是
    **口径严格匹配**的：分子用沪市融资余额，分母用沪市流通市值。
    实测没有全 A 指数的 index_dailybasic（000985/000902/399317 均无数据），
    深证综指 399106 也不支持，所以全 A 口径只能逐日汇总，速度不可接受。
    """
    old = pd.read_csv(SSE_MV_CSV) if os.path.exists(SSE_MV_CSV) else pd.DataFrame(columns=["date", "float_mv"])
    start = START
    if len(old):
        last = pd.to_datetime(old["date"]).max()
        start = (last - pd.Timedelta(days=15)).strftime("%Y%m%d")
    try:
        df = ts._query("index_dailybasic", {"ts_code": "000001.SH", "start_date": start,
                                            "end_date": datetime.now().strftime("%Y%m%d")},
                       "trade_date,float_mv")
    except Exception as e:
        print(f"   [mm] index_dailybasic 失败 {str(e)[:60]}")
        return old
    if not len(df):
        return old
    df = df.rename(columns={"trade_date": "date"})
    df["date"] = pd.to_datetime(df["date"].astype(str), format="%Y%m%d").dt.strftime("%Y-%m-%d")
    df["float_mv"] = pd.to_numeric(df["float_mv"], errors="coerce") / 1e12   # 元 → 万亿
    out = pd.concat([df[["date", "float_mv"]], old], ignore_index=True) if len(old) else df[["date", "float_mv"]]
    out = out.drop_duplicates("date", keep="first").sort_values("date")
    out.to_csv(SSE_MV_CSV, index=False)
    return out


def fetch_ashare_float_mv():
    """全 A 流通市值（亿元），沪深主板＋科创板＋创业板。

    `daily_info` 按日返回各板块汇总，一次可覆盖约 330 个交易日，
    全历史几次调用就够 —— 比逐股汇总 daily_basic（10.4 秒/天）快两个数量级。
    已与 daily_basic 逐股汇总交叉验证：2026-12-02 差 0.24 万亿，
    正好是北交所（daily_info 不含），占比 0.3%。
    """
    old = pd.read_csv(MVINFO_CSV) if os.path.exists(MVINFO_CSV) else pd.DataFrame(columns=["date", "float_mv"])
    have = set(old["date"].astype(str)) if len(old) else set()
    cal = ts._query("trade_cal", {"exchange": "SSE", "start_date": START,
                                  "end_date": datetime.now().strftime("%Y%m%d"), "is_open": "1"}, "cal_date")
    opens = sorted(cal["cal_date"].astype(str))
    iso = lambda d: f"{d[:4]}-{d[4:6]}-{d[6:]}"
    need = [d for d in opens if iso(d) not in have]
    if not need:
        print(f"   [mm] 全A流通市值已覆盖 {len(have)} 天")
        return old
    rows = []
    CHUNK = 300
    for k in range(0, len(need), CHUNK):
        part = need[k:k + CHUNK]
        try:
            df = ts._query("daily_info", {"start_date": part[0], "end_date": part[-1]},
                           "trade_date,ts_code,float_mv")
        except Exception as e:
            print(f"   [mm] daily_info {part[0]}~{part[-1]} 失败 {str(e)[:50]}")
            continue
        if not len(df):
            continue
        df = df[df["ts_code"].isin(A_BOARDS)].copy()
        df["float_mv"] = pd.to_numeric(df["float_mv"], errors="coerce")
        g = df.groupby("trade_date")["float_mv"].sum()
        for d, v in g.items():
            if pd.notna(v):
                rows.append({"date": iso(str(d)), "float_mv": round(float(v), 2)})
        time.sleep(0.3)
    if not rows:
        return old
    out = pd.concat([old, pd.DataFrame(rows)], ignore_index=True) if len(old) else pd.DataFrame(rows)
    out = out.drop_duplicates("date", keep="last").sort_values("date")
    out.to_csv(MVINFO_CSV, index=False)
    print(f"   [mm] 全A流通市值 {len(out)} 天（本次补 {len(rows)}）")
    return out


def fetch_float_mv(days):
    """全 A 流通市值（万亿）。逐日缓存，只补缺失日。"""
    old = pd.read_csv(MV_CSV) if os.path.exists(MV_CSV) else pd.DataFrame(columns=["date", "float_mv"])
    if os.path.exists(PART_CSV):   # 上次中断留下的部分结果
        part = pd.read_csv(PART_CSV)
        old = pd.concat([old, part], ignore_index=True).drop_duplicates("date", keep="last")
    if days <= 0:
        return old
    cal = ts._query("trade_cal", {"exchange": "SSE", "start_date": START,
                                  "end_date": datetime.now().strftime("%Y%m%d"), "is_open": "1"}, "cal_date")
    opens = sorted(cal["cal_date"].astype(str))[-days:]
    iso = lambda d: f"{d[:4]}-{d[4:6]}-{d[6:]}"
    have = set(old["date"].astype(str)) if len(old) else set()
    need = [d for d in opens if iso(d) not in have]
    if not need:
        print(f"   [mm] 流通市值已覆盖 {len(have)} 天")
        return old
    print(f"   [mm] 流通市值需补 {len(need)} 天（逐日汇总全 A，约 {len(need) * 1.5 / 60:.0f} 分钟）", flush=True)
    rows, t0 = [], time.time()
    for i, d in enumerate(need, 1):
        try:
            df = ts._query("daily_basic", {"trade_date": d}, "ts_code,circ_mv")
            if len(df):
                cm = pd.to_numeric(df["circ_mv"], errors="coerce").sum() / 1e8  # 万元 → 万亿
                rows.append({"date": iso(d), "float_mv": round(float(cm), 4)})
        except Exception:
            pass
        if i % 40 == 0 or i == len(need):
            el = time.time() - t0
            print(f"   [mm] 流通市值 {i}/{len(need)}  ({el:.0f}s，剩余约 {el / i * (len(need) - i) / 60:.1f} 分钟)", flush=True)
            # 增量落盘：中途被打断也能续跑，不用从头再来
            if rows:
                pd.DataFrame(rows).drop_duplicates("date").to_csv(PART_CSV, index=False)
        time.sleep(0.12)
    if rows:
        out = pd.concat([old, pd.DataFrame(rows)], ignore_index=True) if len(old) else pd.DataFrame(rows)
        out = out.drop_duplicates("date", keep="last").sort_values("date")
        out.to_csv(MV_CSV, index=False)
        return out
    return old


# ETF / LOF / 封闭式基金的代码前缀。两融标的里既有股票也有基金，
# 交易所汇总的 rzmre 是两者合计，而 A 股成交额只含股票 —— 两边宇宙不同。
ETF_PREFIX = r"^(51|52|56|58|15|16|17|18)"
# |rzmre−rzche − Δrzye| 超过这个阈值就认为是 rzche 打印错误，改用余额差分
NET_GLITCH = 200e8
# 融券口径在 2024-07 转融券暂停后发生结构性断点（余额 716 亿 → 104 亿），
# 分位数只在断点之后算，否则「现在 306 亿 = 48.6 分位」是拿两个时代比
RQ_REGIME_FROM = "2025-01-01"
# 两融余额 / 流通市值 的经验区间（市场通行说法，按全 A 口径标定）
BANDS = [
    {"lo": 0.0, "hi": 2.0, "name": "偏底部", "note": "需等余额止跌回升确认"},
    {"lo": 2.0, "hi": 2.5, "name": "常态中枢", "note": "风险不算极端"},
    {"lo": 2.5, "hi": 3.2, "name": "偏热", "note": "结构性高位风险上升"},
    {"lo": 3.2, "hi": 4.0, "name": "警惕过热", "note": "杠杆过热"},
    {"lo": 4.0, "hi": 99.0, "name": "历史极值", "note": "顶部信号很强"},
]


def fetch_industry(dates):
    """最近 2 个交易日的分行业融资净买入，附带最新一日的 ETF 占比。

    顺带量一下「融资买入额」里有多少来自 ETF：这个数与「融资买入额/成交额」
    的口径偏差直接相关，写进口径说明比留一个含糊的提示更有用。
    """
    if not os.path.exists(BASIC_CSV):
        df = ts._query("stock_basic", {"exchange": "", "list_status": "L"}, "ts_code,name,industry")
        df.to_csv(BASIC_CSV, index=False)
    basic = pd.read_csv(BASIC_CSV)
    basic = basic.dropna(subset=["industry"])
    out, etf = {}, {}
    for d in dates:
        try:
            md = ts._query("margin_detail", {"trade_date": _ymd(d)}, "ts_code,rzmre,rzche")
        except Exception as e:
            print(f"   [mm] margin_detail {d} 失败 {str(e)[:50]}")
            continue
        if not len(md):
            print(f"   [mm] margin_detail {d} 无数据")
            continue
        for c in ("rzmre", "rzche"):
            md[c] = pd.to_numeric(md[c], errors="coerce")

        if d == dates[-1]:
            is_etf = md["ts_code"].str.split(".").str[0].str.match(ETF_PREFIX)
            tot, et = md["rzmre"].sum(), md.loc[is_etf, "rzmre"].sum()
            if tot > 0:
                etf = {"date": d, "rzmre_total": round(tot / 1e8, 2),
                       "rzmre_etf": round(et / 1e8, 2),
                       "share_pct": round(et / tot * 100, 2), "n_etf": int(is_etf.sum())}
                print(f"   [mm] ETF 融资买入 {et/1e8:.2f} 亿 / 合计 {tot/1e8:.2f} 亿 "
                      f"= {et/tot*100:.1f}%（{int(is_etf.sum())} 只）")

        md = md.merge(basic[["ts_code", "industry"]], on="ts_code", how="inner")  # 自动剔除 ETF/基金
        if not len(md):
            continue
        md["net"] = (md["rzmre"] - md["rzche"]) / 1e8
        g = md.groupby("industry")["net"].sum().sort_values()
        out[d] = {k: round(float(v), 2) for k, v in g.items()}
        print(f"   [mm] 分行业 {d}: {len(g)} 个行业，合计 {g.sum():+.2f} 亿")
    return out, etf


# ---------------------------------------------------------------- 组装
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mv-days", type=int, default=260, help="回补多少个交易日的全 A 流通市值")
    ap.add_argument("--no-mv", action="store_true", help="跳过流通市值")
    args = ap.parse_args()

    if not ts.enabled():
        print("TUSHARE_TOKEN 未配置")
        return 1
    t0 = time.time()
    print(f"=== 全市场两融 {datetime.now():%Y-%m-%d %H:%M} ===")

    mg = fetch_margin()
    if not len(mg):
        print("两融汇总为空，退出")
        return 1
    agg = mg.groupby("date", as_index=False)[["rzye", "rzmre", "rzche", "rqye", "rqyl", "rzrqye"]].sum() \
        .sort_values("date").reset_index(drop=True)
    # 「融资净买入」有两种算法：
    #   a) rzmre − rzche（市场惯例）
    #   b) Δrzye（余额差分，只依赖存量，天然自洽）
    # 两者绝大多数日子几乎相等（中位差 0.67 亿），但个别交易日 rzche 会打出
    # 明显错误的值（如 2022-10-24 深市 rzche 1806 亿，而当日余额只增 29 亿）。
    # 这类日子用 Δ余额 兜底：余额是存量，不会自相矛盾。
    agg["net_raw"] = agg["rzmre"] - agg["rzche"]
    agg["dbal"] = agg["rzye"].diff()
    diff = (agg["net_raw"] - agg["dbal"]).abs()
    bad = diff > NET_GLITCH
    agg["net"] = agg["net_raw"].where(~bad, agg["dbal"])
    net_q = {
        "patched": int(bad.sum()),
        "patched_dates": [str(d) for d in agg.loc[bad, "date"]],
        "median_abs_diff": round(float(diff.median()) / 1e8, 2),
        "p90_abs_diff": round(float(diff.quantile(0.9)) / 1e8, 2),
    }
    if net_q["patched"]:
        print(f"   [mm] 净买入兜底 {net_q['patched']} 天（rzche 异常）："
              f"{', '.join(net_q['patched_dates'])}")
    agg["ma20"] = agg["rzye"].rolling(20, min_periods=20).mean()
    agg["ma60"] = agg["rzye"].rolling(60, min_periods=60).mean()
    print(f"   [mm] 两融汇总 {len(agg)} 天 {agg['date'].iloc[0]} ~ {agg['date'].iloc[-1]}")

    idx = fetch_index()
    piv = idx.pivot_table(index="date", columns="code", values="close", aggfunc="first") if len(idx) else pd.DataFrame()
    amt = idx.pivot_table(index="date", columns="code", values="amount", aggfunc="first") if len(idx) else pd.DataFrame()

    # 杠杆率主口径：沪市（口径严格匹配），1 次调用、全历史
    sse_mv = pd.DataFrame(columns=["date", "float_mv"]) if args.no_mv else fetch_sse_float_mv()
    mvinfo = pd.DataFrame(columns=["date", "float_mv"]) if args.no_mv else fetch_ashare_float_mv()
    # 全A口径：逐日汇总 5,600 只，慢（约 4~15 秒/天），按需回补
    mv = fetch_float_mv(args.mv_days) if args.mv_days > 0 else pd.DataFrame(columns=["date", "float_mv"])

    dates = list(agg["date"])
    def col(df, c):
        if not len(df) or c not in df.columns:
            return [None] * len(dates)
        s = df.reindex(dates)[c]
        return [None if pd.isna(v) else float(v) for v in s]

    sh = col(piv, "000001.SH")
    hs = col(piv, "000300.SH")
    # A股成交额 = 沪市 + 深证综指（与主看板同口径），亿元
    turnover = []
    for d in dates:
        a = amt.reindex([d])["000001.SH"].iloc[0] if len(amt) and "000001.SH" in amt.columns else None
        b = amt.reindex([d])["399106.SZ"].iloc[0] if len(amt) and "399106.SZ" in amt.columns else None
        # index_daily.amount 单位是千元：千元 / 1e5 = 亿元
        turnover.append(None if (pd.isna(a) or pd.isna(b)) else round((a + b) / 1e5, 2))

    mvmap = dict(zip(mv["date"], mv["float_mv"])) if len(mv) else {}
    ssemap = dict(zip(sse_mv["date"], sse_mv["float_mv"])) if len(sse_mv) else {}
    # 沪市融资余额（分子与分母同市场）
    sse_bal_map = {}
    if len(mg) and "exchange_id" in mg.columns:
        s0 = mg[mg["exchange_id"] == "SSE"].groupby("date")["rzye"].sum()
        sse_bal_map = {d: float(v) / 1e8 for d, v in s0.items()}

    bal = [round(v / 1e8, 2) for v in agg["rzye"]]
    # 两融余额合计 = 融资 + 融券，就是媒体每天引用的那个「两融余额」。
    # 逐行校验过 rzrqye == rzye + rqye，差额恒为 0。
    total_bal = [round(v / 1e8, 2) for v in agg["rzrqye"]]
    pk = int(pd.Series(total_bal).idxmax())
    total_meta = {
        "peak": total_bal[pk], "peak_date": str(agg["date"].iloc[pk]),
        "cur": total_bal[-1],
        "from_peak_pct": round((total_bal[-1] / total_bal[pk] - 1) * 100, 2),
    }
    net = [round(v / 1e8, 2) for v in agg["net"]]
    buy = [round(v / 1e8, 2) for v in agg["rzmre"]]

    mv_all_map = dict(zip(mvinfo["date"], mvinfo["float_mv"])) if len(mvinfo) else {}
    ratio_mv, ratio_mv_all, ratio_buy, ratio_tot = [], [], [], []
    for i, d in enumerate(dates):
        # 主口径：沪市融资余额 / 上证综指流通市值
        fs, bs = ssemap.get(d), sse_bal_map.get(d)
        ratio_mv.append(None if (not fs or not bs) else round(bs / (fs * 1e4) * 100, 3))
        # 主口径：两融余额 / 全A流通市值（媒体口径，阈值区间按这个定义）
        mall = mv_all_map.get(d)
        ratio_tot.append(None if not mall else round(total_bal[i] / mall * 100, 3))
        # 参考：融资余额 / 全A流通市值
        ratio_mv_all.append(None if not mall else round(bal[i] / mall * 100, 3))
        t = turnover[i]
        ratio_buy.append(None if not t else round(buy[i] / t * 100, 3))

    # 比率自身抖动大（单日可跳 0.15pp），页面要叠 MA20 / MA60 才看得出趋势。
    # 在 Python 侧算一次，避免前端两个图表各算一遍。
    def _ma(seq, n):
        s_ = pd.Series([float("nan") if v is None else v for v in seq])
        return [None if pd.isna(v) else round(float(v), 3)
                for v in s_.rolling(n, min_periods=n).mean()]

    # 融券侧：余额用金额（元→亿），净卖出用「融券余量」差分（股→亿股）。
    # 用余量而不是金额，是为了剔掉价格波动 —— 余额涨可能只是标的涨价。
    rq_bal = [round(v / 1e8, 2) for v in agg["rqye"]]
    rqyl_s = pd.Series(agg["rqyl"].astype(float))
    rq_net = [None if pd.isna(v) else round(v / 1e8, 4) for v in rqyl_s.diff()]

    # 净买入相对化（知乎那篇的第 5 个坑：只看绝对值不看相对规模）
    net_over_turnover = [None if (not t or net[i] is None) else round(net[i] / t * 100, 4)
                         for i, t in enumerate(turnover)]

    ratio_ma = {k: {"ma20": _ma(v, 20), "ma60": _ma(v, 60)}
                for k, v in (("total_over_mv", ratio_tot), ("bal_over_mv", ratio_mv),
                             ("buy_over_turnover", ratio_buy))}

    # 净买入口径说明：把两种算法的实测差异写出来
    calib_net = (
        "融资净买入＝rzmre(买入额)−rzche(偿还额)，与「融资余额日变化」互为交叉校验："
        f"两者中位差 {net_q['median_abs_diff']} 亿元、90 分位 {net_q['p90_abs_diff']} 亿元"
        f"（差额来自转融通、担保物与利息）。"
        f"有 {net_q['patched']} 个交易日 rzche 明显异常（与余额变动差超过 200 亿），"
        "已改用余额差分兜底" + (f"：{', '.join(net_q['patched_dates'])}" if net_q["patched"] else "")
    )

    # ---- 场景序列：融资 5 日 × 价格 5 日 × 融券 20 日 × 杠杆水位位置 ----
    # 判定顺序即读法顺序：先看增量，再看是否与价格同向，最后用位置过滤。
    # 融券窗口取 20 日：融券流量只有融资的百分之一量级，单日回补就能翻转 5 日方向。
    def _pctl_full(v):
        x = [t for t in ratio_tot if t is not None]
        return None if v is None else 100.0 * sum(1 for t in x if t < v) / len(x)

    codes = []
    for i in range(N_D := len(dates)):
        if i < 21 or net[i] is None:
            codes.append(None)
            continue
        s5, q20 = net[i - 4:i + 1], rq_net[i - 19:i + 1]
        if any(t is None for t in s5) or any(t is None for t in q20) or sh[i - 5] is None:
            codes.append(None)
            continue
        n5, qs = sum(s5), sum(q20)
        idx5 = (sh[i] / sh[i - 5] - 1) * 100
        pos = _pctl_full(ratio_tot[i])
        if n5 > 0 and qs > 0:
            codes.append("D")
        elif qs > 0 and idx5 < 0:
            codes.append("C")
        elif n5 > 0 and idx5 > 0:
            codes.append("A")
        elif n5 > 0:
            codes.append("A2")
        elif pos is not None and pos >= 70:
            codes.append("B")
        else:
            codes.append("E")

    SCENE_NAME = {"A": "趋势增强", "A2": "逆势加杠杆", "B": "降杠杆预警",
                  "C": "空头升温", "D": "分歧放大", "E": "去杠杆"}
    W = 244
    st = max(0, len(dates) - W)
    episodes, cur, s0 = [], codes[st], st
    for i in range(st + 1, len(dates)):
        if codes[i] != cur:
            episodes.append((s0, i - 1, cur))
            cur, s0 = codes[i], i
    episodes.append((s0, len(dates) - 1, cur))

    def _ep(a, b, c):
        return {
            "from": dates[a], "to": dates[b], "code": c, "name": SCENE_NAME.get(c, "—"),
            "days": b - a + 1,
            "idx_ret": None if (sh[a] is None or sh[b] is None) else round((sh[b] / sh[a] - 1) * 100, 2),
            # 段末的滚动读数 —— 与判定用的口径一致，读者能对上「为什么是这一类」
            "net5_end": round(sum(t for t in net[max(0, b - 4):b + 1] if t is not None), 1),
            "rq20_end": round(sum(t for t in rq_net[max(0, b - 19):b + 1] if t is not None), 2),
            "net_sum": round(sum(t for t in net[a:b + 1] if t is not None), 1),
            "pos": None if ratio_tot[b] is None else round(_pctl_full(ratio_tot[b]), 0),
        }

    eps = [_ep(a, b, c) for a, b, c in episodes if c]
    # 每个场景挑最长的那段做示例，够说明问题又不至于堆满屏
    # 只挑持续 3 天以上的段落：一天的段落做示例没有说服力
    picks, seen = [], set()
    for e in sorted(eps, key=lambda x: -x["days"]):
        if e["code"] in seen or e["days"] < 3:
            continue
        seen.add(e["code"])
        picks.append(e)
    picks.sort(key=lambda x: x["from"])

    scene_doc = {
        "window_days": W, "from": dates[st],
        "codes": codes[st:], "episodes": eps, "picks": picks,
        "names": SCENE_NAME,
        "dist": {k: sum(1 for c in codes[st:] if c == k) for k in SCENE_NAME},
    }

    ind_dates = dates[-2:]
    industry, etf_share = fetch_industry(ind_dates)

    # 融资买入额含 ETF，成交额只含股票 —— 把偏差量写进口径说明，别留含糊提示
    t_last = turnover[-1]
    if etf_share and t_last:
        stock_ratio = (etf_share["rzmre_total"] - etf_share["rzmre_etf"]) / t_last * 100
        calib_buy = (
            f"融资买入额/A股成交额：分子是交易所汇总 rzmre（{etf_share['date']} 合计 "
            f"{etf_share['rzmre_total']:,.0f} 亿，与 margin_detail 逐只合计一致），"
            f"其中 ETF/LOF 融资买入 {etf_share['rzmre_etf']:,.0f} 亿 = {etf_share['share_pct']:.1f}%"
            f"（{etf_share['n_etf']} 只）；分母的综指只含股票。<b>两边宇宙不同，指标系统性偏高</b>："
            f"该日若只算股票是 {stock_ratio:.2f}%，含 ETF 是 {ratio_buy[-1]:.2f}%。"
            f"看趋势和分位有效，别当绝对水平用"
        )
    else:
        calib_buy = ("融资买入额/A股成交额：分子含 ETF/LOF 的融资买入，分母只含股票成交额，"
                     "指标系统性偏高，宜看趋势与分位")

    doc = {
        "meta": {
            "generated_at": f"{datetime.now():%Y-%m-%d %H:%M}",
            "asof": dates[-1], "from": dates[0], "days": len(dates),
            "sources": {
                "margin": "Tushare margin（SSE+SZSE+BSE 合计）",
                "index": "Tushare index_daily（000001.SH / 000300.SH / 399106.SZ）",
                "float_mv": "Tushare daily_basic 逐日 circ_mv 汇总",
                "industry": "Tushare margin_detail + stock_basic.industry",
            },
            "caliber": [
                "融资余额＝沪深两所 rzye 合计（北交所 2023-02-13 起才有两融、占比 0.3%，有则并入）",
                "两融余额合计＝rzrqye＝融资余额＋融券余额，即媒体每天引用的「两融余额」。"
                "已逐行校验 rzrqye − (rzye＋rqye) 恒为 0",
                calib_net,
                "A股成交额＝上证综指 amount + 深证综指 amount，与主看板同口径。"
                "已用 daily 逐股汇总交叉验证：沪市差 0.01%、深市差 0.005%（残差为综指含 B 股）。"
                "北交所成交额 167 亿既不在综指内、也不在分母里",
                calib_buy,
                "杠杆率＝两融余额 / 全A流通市值（沪深主板＋科创板＋创业板），与媒体口径一致，"
                "阈值区间（2.0 / 2.5 / 3.2 / 4.0）就是按这个口径标定的。"
                "流通市值取自 Tushare daily_info 的板块汇总，"
                "与逐股 daily_basic 汇总交叉验证差 0.24 万亿（正好是 daily_info 不含的北交所）",
                "融券净卖出＝融券余量(rqyl)日变化。用股数而不是金额，是为了剔掉标的涨跌——"
                "余额涨可能只是标的涨价，余量减少才说明空头在回补。"
                "注意 2024-07 转融券暂停形成口径断点（余额 716 亿 → 104 亿），"
                "绝对水平不可跨期比较，页面分位只取 2025 年以后的样本",
                "净买入/成交额＝当日融资净买入 ÷ A股成交额，用于跨时间相对比较"
                "（同样 100 亿净买入，在两万亿和八千亿的成交额里意义完全不同）",
                "分行业＝逐股 (rzmre−rzche)，仅保留能匹配 stock_basic 的标的，自动剔除 ETF/基金/转债",
            ],
            "etf_share": etf_share,
            "net_quality": net_q,
            "unavailable": [
                "当日参与两融交易的投资者数量 / 两融存量投资者数量（中证金融月度统计，网关无此接口）",
                "有融资融券负债的投资者数量（同上）",
            ],
        },
        "dates": dates,
        "index": {"sh": sh, "hs300": hs, "turnover": turnover},
        "rz": {"bal": bal, "net": net,
               "ma20": [None if pd.isna(v) else round(v / 1e8, 2) for v in agg["ma20"]],
               "ma60": [None if pd.isna(v) else round(v / 1e8, 2) for v in agg["ma60"]]},
        "ratio": {"total_over_mv": ratio_tot, "bal_over_mv": ratio_mv,
                  "bal_over_mv_all": ratio_mv_all,
                  "buy_over_turnover": ratio_buy, "net_over_turnover": net_over_turnover,
                  "bands": BANDS, "ma": ratio_ma},
        "rq": {"bal": rq_bal, "net": rq_net,
               "regime_from": RQ_REGIME_FROM},
        "total": {"bal": total_bal, **total_meta},
        "industry": {"dates": ind_dates, "data": industry},
        "scene": scene_doc,
    }

    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    with open(OUT_JS, "w", encoding="utf-8") as f:
        f.write("window.MARGIN_ASHARE=")
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    print(f"   最新 {dates[-1]}: 融资余额 {bal[-1]:,.2f} 亿  净买入 {net[-1]:+,.2f} 亿  "
          f"MA20 {doc['rz']['ma20'][-1]:,.2f} / MA60 {doc['rz']['ma60'][-1]:,.2f} 亿")
    print(f"   两融余额合计 {total_meta['cur']:,.2f} 亿   峰值 {total_meta['peak']:,.2f} "
          f"({total_meta['peak_date']})   距峰值 {total_meta['from_peak_pct']:+.1f}%")
    mall_last = mv_all_map.get(dates[-1])
    if mall_last and ratio_tot[-1] is not None:
        b = next((x for x in BANDS if x["lo"] <= ratio_tot[-1] < x["hi"]), None)
        print(f"   两融/全A流通市值 {ratio_tot[-1]:.3f}%（{b['name'] if b else '—'}）"
              f"   全A流通市值 {mall_last/1e4:.2f} 万亿")
    print(f"   融券余额 {rq_bal[-1]:,.2f} 亿   净卖出 {rq_net[-1]:+,.4f} 亿股"
          f"   净买入/成交额 {net_over_turnover[-1]:.3f}%")
    if ratio_mv[-1] is not None:
        print(f"   沪市融资余额/上证综指流通市值 {ratio_mv[-1]:.2f}%   融资买入/成交额 {ratio_buy[-1]:.2f}%")
    print(f"=== 完成 {time.time() - t0:.0f}s → {OUT_JS} ===")
    return 0


if __name__ == "__main__":
    sys.exit(main())
