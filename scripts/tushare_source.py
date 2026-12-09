# -*- coding: utf-8 -*-
"""Tushare Pro（含自定义网关）ETF 份额/行情适配器。

- 默认从环境变量或 .env 读取 TUSHARE_TOKEN / TUSHARE_URL
- 只负责抓取并缓存，不做业务计算
- 任何失败都抛出异常，由 fetch_data.py 决定是否回退到交易所源
"""
import os
import time
from datetime import date, timedelta

import pandas as pd
import requests

import config

RAW = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "raw")
os.makedirs(RAW, exist_ok=True)
TODAY = date.today().isoformat()


def enabled():
    return bool(config.TUSHARE_TOKEN)


# 网关限流码：不限次数重试会加重封禁，改为指数退避
RATE_LIMIT_CODES = {429}
_RL_RETRIES = 4          # 429 最多重试次数
_RL_BASE = 6.0           # 首次等待秒数，之后 ×2


def _query(api_name, params, fields=""):
    if not enabled():
        raise RuntimeError("TUSHARE_TOKEN 未配置")
    payload = {"api_name": api_name, "token": config.TUSHARE_TOKEN, "params": params, "fields": fields}
    last = None
    for attempt in range(_RL_RETRIES + 1):
        # 网络层异常（读超时 / 连接重置）也要重试：网关偶发抽风会直接打断
        # 整条管线（fetch_deriv 全程 4~9 分钟，一次超时全部白跑）。
        try:
            r = requests.post(config.TUSHARE_URL, json=payload, timeout=30)
            j = r.json()
        except Exception as ex:
            last = f"{api_name}: 网络异常 {type(ex).__name__}"
            if attempt < _RL_RETRIES:
                wait = _RL_BASE * (2 ** attempt)
                print(f"   [TS {api_name}] {type(ex).__name__}，{wait:.0f}s 后重试 ({attempt + 1}/{_RL_RETRIES})")
                time.sleep(wait)
                continue
            raise RuntimeError(last)
        code = j.get("code")
        if code == 0:
            data = j.get("data") or {}
            cols = data.get("fields") or []
            items = data.get("items") or []
            return pd.DataFrame(items, columns=cols)
        last = f"{api_name}: {code} {j.get('msg')}"
        if code in RATE_LIMIT_CODES and attempt < _RL_RETRIES:
            wait = _RL_BASE * (2 ** attempt)
            print(f"   [TS {api_name}] 限流，{wait:.0f}s 后重试 ({attempt + 1}/{_RL_RETRIES})")
            time.sleep(wait)
            continue
        raise RuntimeError(last)
    raise RuntimeError(last)


def _read(path, cols):
    if os.path.exists(path):
        try:
            return pd.read_csv(path)
        except Exception:
            pass
    return pd.DataFrame(columns=cols)


def _write(path, df):
    df = df.drop_duplicates(subset=["date"]).sort_values("date")
    df.to_csv(path, index=False)
    return df


def _ts_code(code, ex):
    return code + (".SH" if ex == "SH" else ".SZ")


# 批量预取后标记：这些代码的缓存已经是本次最新，fetch_share/fetch_daily 直接读盘
_BATCHED = set()

SA_COLS = ["date", "shares_wan", "nav", "aum_wan"]
DL_COLS = ["date", "close", "amount"]


def prefetch_batch(etfs, force=False, with_share=True):
    """用 ts_code 逗号列表把「份额+日线」压成 2 次请求。

    Tushare 的 etf_share_size / fund_daily 支持一次查多只。逐只查询要
    2×N 次往返（核心池 40 次），是整条管线最慢的一段；批量后固定 2 次。
    仅在增量场景可用（单次返回行数有上限），首次/全量重建仍走逐只。

    `with_share=False`：交易所已拿到份额时跳过 etf_share_size，
    只补 fund_daily（日线价格/成交额仍是 Tushare 主力），本批请求从 2 次降到 1 次。
    返回 True 表示批量成功。
    """
    if force or not enabled() or not etfs:
        return False
    lasts = []
    for e in etfs:
        old = _read(os.path.join(RAW, f"ts_share_{e['code']}.csv"), SA_COLS)
        if not len(old):
            return False
        lasts.append(pd.to_datetime(old["date"].max()))
    start = min(lasts) - pd.Timedelta(days=20)
    if (pd.Timestamp(TODAY) - start).days > 400:
        return False                       # 断档太久，逐只更稳
    codes = ",".join(_ts_code(e["code"], e["ex"]) for e in etfs)
    win = {"ts_code": codes, "start_date": start.strftime("%Y%m%d"), "end_date": pd.to_datetime(TODAY).strftime("%Y%m%d")}
    try:
        sh = (_query("etf_share_size", win, "trade_date,ts_code,total_share,total_size,nav,close")
              if with_share else pd.DataFrame())
        dl = _query("fund_daily", win, "trade_date,ts_code,close,amount")
    except Exception as e:
        msg = str(e)
        print(f"   [batch] 批量预取失败：{msg[:60]}")
        if "429" in msg or "连接超限" in msg or "过多线程" in msg:
            # 配额已满。此时逐只回退要做 40 次请求、每次都耗尽退避，
            # 既拖长十几分钟又进一步挤压网关 —— 直接读本地缓存，等下一轮再补。
            _BATCHED.update(e_["code"] for e_ in etfs)
            return "ratelimit"
        return False
    if (sh.empty if with_share else True) and dl.empty:
        return False
    for e in etfs:
        tc = _ts_code(e["code"], e["ex"])
        s = sh[sh["ts_code"] == tc] if len(sh) else pd.DataFrame()
        if len(s):
            s = s.rename(columns={"trade_date": "date", "total_share": "shares_wan", "total_size": "aum_wan"})
            s["date"] = pd.to_datetime(s["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
            for c in ("shares_wan", "nav", "aum_wan"):
                s[c] = pd.to_numeric(s[c], errors="coerce")
            s = s.dropna(subset=["shares_wan", "nav"])[SA_COLS]
            path = os.path.join(RAW, f"ts_share_{e['code']}.csv")
            old = _read(path, SA_COLS)
            _write(path, pd.concat([old, s], ignore_index=True) if len(old) else s)
        d = dl[dl["ts_code"] == tc] if len(dl) else pd.DataFrame()
        if len(d):
            d = d.rename(columns={"trade_date": "date"})
            d["date"] = pd.to_datetime(d["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
            d["close"] = pd.to_numeric(d["close"], errors="coerce")
            d["amount"] = pd.to_numeric(d["amount"], errors="coerce") * 1000.0   # fund_daily 单位千元
            d = d.dropna(subset=["close"])[DL_COLS]
            path = os.path.join(RAW, f"ts_daily_{e['code']}.csv")
            old = _read(path, DL_COLS)
            _write(path, pd.concat([old, d], ignore_index=True) if len(old) else d)
        _BATCHED.add(e["code"])
    return True


def fetch_share(code, ex, force=False):
    """ETF 每日总份额（万份）+ 单位净值，2018 至今。"""
    path = os.path.join(RAW, f"ts_share_{code}.csv")
    cols = SA_COLS
    if not force and code in _BATCHED:
        return _read(path, cols)
    old = pd.DataFrame() if force else _read(path, cols)
    start = config.START_DATE
    if len(old):
        start = max(config.START_DATE, (pd.to_datetime(old["date"].max()) - pd.Timedelta(days=20)).strftime("%Y-%m-%d"))
    df = _query(
        "etf_share_size",
        {"ts_code": _ts_code(code, ex), "start_date": pd.to_datetime(start).strftime("%Y%m%d"), "end_date": pd.to_datetime(TODAY).strftime("%Y%m%d")},
        "trade_date,ts_code,etf_name,total_share,total_size,nav,close",
    )
    if df.empty:
        return old
    df = df.rename(columns={"trade_date": "date", "total_share": "shares_wan", "total_size": "aum_wan"})
    df["date"] = pd.to_datetime(df["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
    for c in ("shares_wan", "nav", "aum_wan"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df = df.dropna(subset=["shares_wan", "nav"])[["date", "shares_wan", "nav", "aum_wan"]]
    df = pd.concat([old, df], ignore_index=True) if len(old) else df
    if len(df):
        df = _write(path, df)
    time.sleep(0.12)
    return df


def fetch_daily(code, ex, force=False):
    """ETF 日线收盘价与成交额（元），2018 至今。"""
    path = os.path.join(RAW, f"ts_daily_{code}.csv")
    cols = DL_COLS
    if not force and code in _BATCHED:
        return _read(path, cols)
    old = pd.DataFrame() if force else _read(path, cols)
    start = config.START_DATE
    if len(old):
        start = max(config.START_DATE, (pd.to_datetime(old["date"].max()) - pd.Timedelta(days=20)).strftime("%Y-%m-%d"))
    df = _query(
        "fund_daily",
        {"ts_code": _ts_code(code, ex), "start_date": pd.to_datetime(start).strftime("%Y%m%d"), "end_date": pd.to_datetime(TODAY).strftime("%Y%m%d")},
        "trade_date,close,amount",
    )
    if df.empty:
        return old
    df = df.rename(columns={"trade_date": "date"})
    df["date"] = pd.to_datetime(df["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
    df["close"] = pd.to_numeric(df["close"], errors="coerce")
    # Tushare fund_daily amount 单位为千元
    df["amount"] = pd.to_numeric(df["amount"], errors="coerce") * 1000.0
    df = df.dropna(subset=["close"])[["date", "close", "amount"]]
    df = pd.concat([old, df], ignore_index=True) if len(old) else df
    if len(df):
        df = _write(path, df)
    time.sleep(0.12)
    return df


# 主看板/两融页用到的全部指数（index_daily 的 ts_code 不支持逗号列表，
# 只能按 trade_date 一次取回全市场再筛选）
TS_INDEX = {
    "000300": "000300.SH", "000905": "000905.SH", "000852": "000852.SH",
    "000016": "000016.SH", "000688": "000688.SH", "000001": "000001.SH",
    "000510": "000510.SH", "399006": "399006.SZ", "399673": "399673.SZ",
    "399106": "399106.SZ", "932000": "932000.CSI",
}

_IDX_BATCHED = set()


def prefetch_index(icodes, force=False, end=None):
    """按 trade_date 一次取回全部所需指数，替代逐只 11 次请求。

    只补缓存缺口的那几天（通常 1 天），单次可拿到全市场 9 千多个指数。
    `end` 是"数据已发布到哪天"的上界（由调用方按 ETF 份额缓存算出）；
    不给则退回今天。**必须传**，否则盘中会把当天这条不存在的 EOD 也请求一次。

    返回值：
      "ok"         已处理，逐只路径不必再查
      "ratelimit"  撞 429 —— 调用方不要再逐只重试（只会更挤），直接用缓存
      "skip"       不适用（force / 无缓存 / 缺口过大），走原有逐只路径
    """
    if force or not enabled() or not icodes:
        return "skip"
    lasts = []
    for ic in icodes:
        if ic not in TS_INDEX:
            return "skip"
        old = _read(os.path.join(RAW, f"ts_idx_{ic}.csv"), ["date", "close", "amount"])
        if not len(old):
            return "skip"
        lasts.append(pd.to_datetime(old["date"].max()))
    first = min(lasts)
    cap = pd.Timestamp(end or TODAY)
    if cap <= first:
        _IDX_BATCHED.update(icodes)     # 缓存已覆盖到上界，无事可做
        return "ok"
    if (cap - first).days > 40:
        return "skip"
    days = pd.bdate_range(first + pd.Timedelta(days=1), cap)
    if len(days) > 15:
        return "skip"
    frames = []
    for d in days:
        try:
            df = _query("index_daily", {"trade_date": d.strftime("%Y%m%d")},
                        "trade_date,ts_code,close,amount")
        except Exception as e:
            msg = str(e)
            print(f"   [idx batch] {d:%Y%m%d} 失败：{msg[:50]}")
            if "429" in msg or "连接超限" in msg or "过多线程" in msg:
                return "ratelimit"      # 配额已满，逐只重试只会更糟
            return "skip"
        if len(df):
            frames.append(df[df["ts_code"].isin(TS_INDEX.values())])
    if not frames:
        # 缺口那几天上游还没有数据（如盘中查当日 EOD），缓存已是最新，不必再逐只查
        _IDX_BATCHED.update(icodes)
        return "ok"
    new = pd.concat(frames, ignore_index=True)
    rev = {v: k for k, v in TS_INDEX.items()}
    for tc, g in new.groupby("ts_code"):
        ic = rev[tc]
        g = g.copy()
        g["date"] = pd.to_datetime(g["trade_date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
        g["close"] = pd.to_numeric(g["close"], errors="coerce")
        g["amount"] = pd.to_numeric(g["amount"], errors="coerce") * 1000.0
        g = g.dropna(subset=["close"])[["date", "close", "amount"]]
        path = os.path.join(RAW, f"ts_idx_{ic}.csv")
        old = _read(path, ["date", "close", "amount"])
        _write(path, pd.concat([old, g], ignore_index=True) if len(old) else g)
        _IDX_BATCHED.add(ic)
    return True


def fetch_index(icode, force=False):
    """指数日线（收盘/成交额，成交额转为元），2018+。"""
    path = os.path.join(RAW, f"ts_idx_{icode}.csv")
    cols = ["date", "close", "amount"]
    if not force and icode in _IDX_BATCHED:
        return _read(path, cols)
    old = pd.DataFrame() if force else _read(path, cols)
    start = config.START_DATE
    if len(old):
        start = max(config.START_DATE, (pd.to_datetime(old["date"].max()) - pd.Timedelta(days=20)).strftime("%Y-%m-%d"))
    df = _query(
        "index_daily",
        {"ts_code": TS_INDEX[icode], "start_date": pd.to_datetime(start).strftime("%Y%m%d"), "end_date": pd.to_datetime(TODAY).strftime("%Y%m%d")},
        "trade_date,close,amount",
    )
    if df.empty:
        return old
    df = df.rename(columns={"trade_date": "date"})
    df["date"] = pd.to_datetime(df["date"], format="%Y%m%d").dt.strftime("%Y-%m-%d")
    df["close"] = pd.to_numeric(df["close"], errors="coerce")
    df["amount"] = pd.to_numeric(df["amount"], errors="coerce") * 1000.0
    df = df.dropna(subset=["close"])[["date", "close", "amount"]]
    df = pd.concat([old, df], ignore_index=True) if len(old) else df
    if len(df):
        df = _write(path, df)
    time.sleep(0.08)
    return df
