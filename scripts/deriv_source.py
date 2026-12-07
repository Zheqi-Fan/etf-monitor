# -*- coding: utf-8 -*-
"""衍生品与两融数据适配器（Tushare）。

三个子域：
1. 股指期货日线 —— 用于年化基差与对冲成本（IF/IH/IC/IM）
2. ETF 融资融券明细 —— 用于杠杆/反向头寸拥挤度
3. 全市场两融余额 —— 作为风险偏好背景

各接口都带本地 CSV 缓存，日常增量只补最近窗口。
失败一律抛异常，由调用方决定是否降级（页面显示"未更新"而不是崩溃）。
"""
import os
from datetime import date, timedelta

import pandas as pd

import config
import tushare_source as ts

RAW = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "raw")
os.makedirs(RAW, exist_ok=True)

# 期货品种 → 对应现货指数（TS_INDEX 里已有）
FUT_PRODUCTS = {
    "IF": {"name": "沪深300", "index": "000300"},
    "IH": {"name": "上证50", "index": "000016"},
    "IC": {"name": "中证500", "index": "000905"},
    "IM": {"name": "中证1000", "index": "000852"},
}

TS_CODE = {
    "000300": "000300.SH", "000016": "000016.SH",
    "000905": "000905.SH", "000852": "000852.SH",
}


def _ymd(d):
    return pd.to_datetime(d).strftime("%Y%m%d")


def _read(path, cols):
    if os.path.exists(path):
        try:
            df = pd.read_csv(path)
            if len(df):
                return df
        except Exception:
            pass
    return pd.DataFrame(columns=cols)


def _merge_write(path, old, new, subset=("date",), sort="date"):
    """新数据优先：Tushare 的 T+1 表在盘后陆续入库，早跑会拿到「半边」数据。

    原来 old 在前、drop_duplicates 保留首条，导致不完整的一天被永久冻结
    （2026-11-27 只入了 SSE+BSE，合计少了一半，之后再也纠正不回来）。
    改成 new 在前，重叠区间以本次抓取为准。
    """
    df = pd.concat([new, old], ignore_index=True) if len(old) else new
    df = df.drop_duplicates(subset=list(subset), keep="first").sort_values(sort)
    df.to_csv(path, index=False)
    return df


# ------------------------------------------------------------ 批量预取
# Tushare 的 fut_daily / margin_detail 都支持 ts_code 逗号列表。逐只查要
# 16+20 次往返，单次 15s 上下，是 fetch_deriv 八九分钟的主要来源；批量后各 1 次。
_BATCHED_FUT = set()
_BATCHED_MG = set()


def _common_start(paths_cols, start, back_days):
    """各缓存里的最早最新日期往前推 back_days，且不早于 start。"""
    lasts = []
    for path, cols in paths_cols:
        old = _read(path, cols)
        if not len(old):
            return None
        lasts.append(pd.to_datetime(old["date"].max()))
    s = min(lasts) - pd.Timedelta(days=back_days)
    return max(pd.Timestamp(start), s)


def prefetch_fut_daily(codes, start, force=False):
    """一次请求取回多个期货合约的日线。返回 True 表示批量成功。"""
    if force or not codes or not ts.enabled():
        return False
    pc = [(os.path.join(RAW, f"fut_{c.replace('.', '_')}.csv"), ["date"]) for c in codes]
    s = _common_start(pc, start, 10)
    if s is None or (pd.Timestamp.today().normalize() - s).days > 400:
        return False
    try:
        df = ts._query("fut_daily",
                       {"ts_code": ",".join(codes), "start_date": _ymd(s), "end_date": _ymd(date.today())},
                       "trade_date,ts_code,close,settle,oi,vol")
    except Exception as e:
        print(f"   [batch] 期货日线批量失败，回退逐只：{str(e)[:50]}")
        return False
    if df.empty:
        _BATCHED_FUT.update(codes)
        return True
    df = df.rename(columns={"trade_date": "date"})
    df["date"] = pd.to_datetime(df["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
    for c in ("close", "settle", "oi", "vol"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    cols = ["date", "close", "settle", "oi", "vol"]
    for code, g in df.groupby("ts_code"):
        g = g.dropna(subset=["close"])[cols]
        path = os.path.join(RAW, f"fut_{code.replace('.', '_')}.csv")
        _merge_write(path, _read(path, cols), g)
        _BATCHED_FUT.add(code)
    return True


def prefetch_margin(etfs, start, force=False):
    """一次请求取回全部 ETF 的两融明细。返回 True 表示批量成功。"""
    if force or not etfs or not ts.enabled():
        return False
    cols = ["date", "rzye", "rqye", "rzmre", "rzrqye"]
    pc = [(os.path.join(RAW, f"margin_{e['code']}.csv"), ["date"]) for e in etfs]
    s = _common_start(pc, start, 10)
    if s is None or (pd.Timestamp.today().normalize() - s).days > 400:
        return False
    codes = [e["code"] + (".SH" if e["ex"] == "SH" else ".SZ") for e in etfs]
    try:
        df = ts._query("margin_detail",
                       {"ts_code": ",".join(codes), "start_date": _ymd(s), "end_date": _ymd(date.today())},
                       "trade_date,ts_code,rzye,rqye,rzmre,rzrqye")
    except Exception as e:
        print(f"   [batch] 两融明细批量失败，回退逐只：{str(e)[:50]}")
        return False
    if df.empty:
        _BATCHED_MG.update(e["code"] for e in etfs)
        return True
    df = df.rename(columns={"trade_date": "date"})
    df["date"] = pd.to_datetime(df["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
    for c in cols[1:]:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    ex_of = {e["code"] + (".SH" if e["ex"] == "SH" else ".SZ"): e["code"] for e in etfs}
    for tc, g in df.groupby("ts_code"):
        code = ex_of[tc]
        path = os.path.join(RAW, f"margin_{code}.csv")
        _merge_write(path, _read(path, cols), g[cols])
        _BATCHED_MG.add(code)
    return True


# ---------------------------------------------------------------- 期货合约
def fetch_contracts(prefix, window_start):
    """某品种在 window_start 之后仍有交易的合约清单（按月，约 3-4 个/月）。"""
    path = os.path.join(RAW, f"fut_basic_{prefix}.csv")
    old = _read(path, ["ts_code", "symbol", "name", "list_date", "delist_date"])
    df = ts._query(
        "fut_basic",
        {"exchange": "CFFEX", "fut_type": "1"},
        "ts_code,symbol,name,list_date,delist_date",
    )
    df = df[df["ts_code"].str.startswith(prefix)].copy()
    df = df[df["delist_date"] >= _ymd(window_start)]
    df = df.sort_values("delist_date").reset_index(drop=True)
    if len(df):
        df.drop_duplicates(subset=["ts_code"]).sort_values("delist_date").to_csv(path, index=False)
    return df


def fetch_fut_daily(ts_code_, start, end=None, force=False):
    """单合约日线（收盘/结算/持仓量）。"""
    path = os.path.join(RAW, f"fut_{ts_code_.replace('.', '_')}.csv")
    cols = ["date", "close", "settle", "oi", "vol"]
    if not force and ts_code_ in _BATCHED_FUT:
        return _read(path, cols)
    old = pd.DataFrame() if force else _read(path, cols)
    start_ = start
    if len(old):
        start_ = min(max(start, (pd.to_datetime(old["date"].max()) - pd.Timedelta(days=10)).strftime("%Y-%m-%d")),
                     start)
    df = ts._query(
        "fut_daily",
        {"ts_code": ts_code_, "start_date": _ymd(start_), "end_date": _ymd(end or date.today())},
        "trade_date,close,settle,oi,vol",
    )
    if df.empty:
        return old
    df = df.rename(columns={"trade_date": "date"})
    df["date"] = pd.to_datetime(df["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
    for c in ("close", "settle", "oi", "vol"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df = df.dropna(subset=["close"])[cols]
    return _merge_write(path, old, df)


# ---------------------------------------------------------------- ETF 两融
def fetch_margin(code, ex, start):
    """单只 ETF 的融资融券明细。金额单位统一为元。"""
    path = os.path.join(RAW, f"margin_{code}.csv")
    cols = ["date", "rzye", "rqye", "rzmre", "rzrqye"]
    if code in _BATCHED_MG:
        return _read(path, cols)
    old = _read(path, cols)
    start_ = start
    if len(old):
        start_ = min(max(start, (pd.to_datetime(old["date"].max()) - pd.Timedelta(days=10)).strftime("%Y-%m-%d")),
                     start)
    df = ts._query(
        "margin_detail",
        {"ts_code": code + (".SH" if ex == "SH" else ".SZ"),
         "start_date": _ymd(start_), "end_date": _ymd(date.today())},
        "trade_date,rzye,rqye,rzmre,rzrqye",
    )
    if df.empty:
        return old
    df = df.rename(columns={"trade_date": "date"})
    df["date"] = pd.to_datetime(df["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
    for c in cols[1:]:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    return _merge_write(path, old, df[cols])


# ------------------------------------------------------------ 全市场两融
def fetch_market_margin(start):
    """交易所层面的两融余额汇总（沪深两市合计）。"""
    path = os.path.join(RAW, "margin_market.csv")
    cols = ["date", "rzye", "rqye"]
    old = _read(path, cols)
    start_ = start
    if len(old):
        start_ = min(max(start, (pd.to_datetime(old["date"].max()) - pd.Timedelta(days=10)).strftime("%Y-%m-%d")),
                     start)
    df = ts._query(
        "margin",
        {"start_date": _ymd(start_), "end_date": _ymd(date.today())},
        "trade_date,exchange_id,rzye,rqye",
    )
    if df.empty:
        return old
    df = df.rename(columns={"trade_date": "date"})
    df["date"] = pd.to_datetime(df["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
    for c in ("rzye", "rqye"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    # 沪深两市必须同时到齐：只到一边时合计会腰斩，且会被误读成「单日流出近万亿」
    if "exchange_id" in df.columns:
        have = df.groupby("date")["exchange_id"].apply(lambda x: {"SSE", "SZSE"} <= set(x))
        drop = sorted(have[~have].index)
        if drop:
            print(f"   [margin] 丢弃 {len(drop)} 个沪深不齐的交易日：{drop[-3:]}")
            df = df[df["date"].isin(have[have].index)]
    df = df.groupby("date", as_index=False)[["rzye", "rqye"]].sum()
    return _merge_write(path, old, df[cols])


def index_close(icode):
    """现货收盘价，复用 ts_idx_*.csv 缓存（fetch_index 已经写好）。"""
    path = os.path.join(RAW, f"ts_idx_{icode}.csv")
    df = _read(path, ["date", "close", "amount"])
    if not len(df):
        return pd.DataFrame(columns=["date", "close"])
    return df[["date", "close"]].dropna()
