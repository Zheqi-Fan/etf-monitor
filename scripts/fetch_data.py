# -*- coding: utf-8 -*-
"""
ETF 资金流监测 —— 数据抓取与指标计算
数据源（份额一律**交易所优先**，交易所不可用才回退 Tushare）：
  1) 上交所 query.sse.com.cn ETF 规模：沪市 ETF 份额主源（一个交易日 1 次请求返回当日全部 ETF）
  2) 深交所 ShowReport 基金规模：深市 ETF 份额主源
  3) Tushare Pro: etf_share_size / fund_daily —— 份额回退源；历史份额同时作为本地底稿缓存
  4) 新浪财经：ETF 单位净值（与 Tushare fund_nav 完全一致）+ 7x24 快讯 → data/news.json
  5) 东财 kline / Tushare index_daily：指数日线
用法：
  python3 fetch_data.py            # 增量更新
  python3 fetch_data.py --full     # 全量重建
  python3 fetch_data.py --no-verify --no-news --no-intraday   # 只算数据，跳过校验/新闻/日内走势
"""
import argparse
import json
import math
import os
import random
import time
import warnings
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta

import pandas as pd
import requests

import config
import news_source
import tushare_source as ts_src

warnings.filterwarnings("ignore")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
DATA = os.path.join(ROOT, "data")
os.makedirs(RAW, exist_ok=True)

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/122.0 Safari/537.36")
TODAY = date.today().isoformat()

def get(url, headers=None, retries=4, timeout=35):
    """每次使用独立连接：requests.Session 不是线程安全的。"""
    last = None
    h = {"User-Agent": UA}
    if headers:
        h.update(headers)
    for i in range(retries):
        try:
            r = requests.get(url, headers=h, timeout=timeout)
            if r.status_code == 200 and len(r.content) > 0:
                return r
            # 4xx 不重试：被封禁时重试只会加重封禁（上交所 WAF 会升级为 IP 级拦截）
            if r.status_code in (400, 401, 403, 404):
                raise RuntimeError(f"HTTP {r.status_code}")
            last = RuntimeError(f"HTTP {r.status_code}")
        except Exception as e:  # noqa
            if isinstance(e, RuntimeError) and str(e).startswith("HTTP 4"):
                raise
            last = e
        time.sleep(0.5 * (i + 1) + random.random() * 0.4)
    raise last


def read_cache(code, cols):
    p = os.path.join(RAW, f"{code}.csv")
    if os.path.exists(p):
        df = pd.read_csv(p)
        if len(df):
            return df
    return pd.DataFrame(columns=cols)


def write_cache(code, df):
    df = df.drop_duplicates(subset=["date"]).sort_values("date")
    df.to_csv(os.path.join(RAW, f"{code}.csv"), index=False)
    return df


def mark_source(code, source):
    """记录本次实际使用的数据源，避免 Tushare 失败后仍读旧 TS 缓存。"""
    with open(os.path.join(RAW, f"source_{code}.txt"), "w", encoding="utf-8") as f:
        f.write(source)


def read_source(code):
    p = os.path.join(RAW, f"source_{code}.txt")
    if os.path.exists(p):
        return open(p, encoding="utf-8").read().strip()
    return None


# ----------------------------------------------------------------------------- 深交所
def fetch_szse_shares(code, start, end, force=False):
    """深交所基金规模，current_size 单位：万份。6 个月窗口 + 翻页。"""
    cid = f"szse_{code}"
    old = pd.DataFrame() if force else read_cache(cid, ["date", "shares_wan"])
    if len(old):
        start = max(config.START_DATE, (pd.to_datetime(old["date"].max()) - pd.Timedelta(days=20)).strftime("%Y-%m-%d"))
    rows = []
    cur = pd.to_datetime(start).date()
    end_d = pd.to_datetime(end).date()
    headers = {"Referer": "https://www.szse.cn/market/fund/volume/etf/", "User-Agent": UA}
    while cur <= end_d:
        chunk_end = min(cur + timedelta(days=150), end_d)
        page = 1
        while True:
            url = (
                "https://www.szse.cn/api/report/ShowReport/data?SHOWTYPE=JSON"
                "&CATALOGID=scsj_fund_jjgm&TABKEY=tab1"
                f"&txtStart={cur}&txtEnd={chunk_end}&jjlb=ETF&txtDm={code}"
                f"&random={random.random()}&tab1PAGENO={page}"
            )
            try:
                j = get(url, headers=headers).json()
                block = j[0]
                for it in (block.get("data") or []):
                    rows.append({"date": it["size_date"], "shares_wan": float(it["current_size"].replace(",", ""))})
                pc = int(block["metadata"].get("pagecount") or 1)
                if page >= pc:
                    break
                page += 1
                time.sleep(0.12)
            except Exception as e:
                print(f"  [SZSE {code}] {cur}~{chunk_end} p{page} 失败: {str(e)[:60]}")
                break
        cur = chunk_end + timedelta(days=1)
        time.sleep(0.15)
    new = pd.DataFrame(rows)
    df = pd.concat([old, new], ignore_index=True) if len(old) else new
    if len(df):
        df = write_cache(cid, df)
    return df


# ----------------------------------------------------------------------------- 上交所
SSE_SHARES_SQL = "COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L"


def _sse_shares_day(day):
    """上交所 ETF 规模：一个交易日一次请求即返回当日**全部** ETF（约 900 行）。"""
    url = ("http://query.sse.com.cn/commonQuery.do"
           f"?sqlId={SSE_SHARES_SQL}&pageHelp.pageSize=4000&pageHelp.pageNo=1"
           f"&STAT_DATE={day}")
    j = get(url, headers={"Referer": "http://www.sse.com.cn/"}, retries=2, timeout=25).json()
    rows = []
    for it in (j.get("result") or []):
        try:
            rows.append({"code": it["SEC_CODE"], "date": it["STAT_DATE"],
                         "shares_wan": float(str(it["TOT_VOL"]).replace(",", ""))})
        except (KeyError, TypeError, ValueError):
            continue
    return rows


def fetch_sse_shares(etfs, start, end, force=False):
    """沪市 ETF 份额（交易所优先）。只请求「缓存里还缺」的交易日，通常 1~3 次请求。

    返回 {code: DataFrame(date, shares_wan)}。一次都没成功时返回 {}，调用方回退 Tushare。
    首次运行（无 sse_ 缓存）会从 START_DATE 逐日补齐，约 2000 次请求，只在初始化时发生。
    """
    want = {e["code"] for e in etfs if e["ex"] == "SH"}
    if not want:
        return {}
    need = set()
    for code in want:
        old = pd.DataFrame() if force else _read_sse_cache(code)
        # 起点 = 已有数据（交易所缓存 / 本地 Tushare 底稿）的最后一天往前 20 天。
        # 历史由 load_series 用 Tushare 底稿补齐，不必为了补历史逐日重打交易所接口。
        known = [str(old["date"].max())] if len(old) else []
        tsc = read_cache(f"ts_share_{code}", ["date", "shares_wan", "nav", "aum_wan"])
        if len(tsc):
            known.append(str(tsc["date"].max()))
        lo = (pd.Timestamp(max(known)) - pd.Timedelta(days=20)).strftime("%Y-%m-%d") if known else str(start)
        lo = max(str(start), lo)
        d, end_d = pd.Timestamp(lo), pd.Timestamp(end)
        while d <= end_d:
            if d.weekday() < 5:
                need.add(d.strftime("%Y-%m-%d"))
            d += pd.Timedelta(days=1)
    if not need:
        return {}

    ok_days = 0
    fails = 0
    for day in sorted(need):
        try:
            rows = _sse_shares_day(day)
            fails = 0
        except Exception as e:
            print(f"  [SSE] {day} 失败: {str(e)[:50]}")
            fails += 1
            if ok_days == 0 or fails >= 3:
                return {} if ok_days == 0 else {code: _read_sse_cache(code) for code in want}
            continue
        if not rows:
            continue               # 非交易日
        ok_days += 1
        by_code = {}
        for r in rows:
            if r["code"] in want:
                by_code.setdefault(r["code"], []).append({"date": r["date"], "shares_wan": r["shares_wan"]})
        for code, rs in by_code.items():
            old = _read_sse_cache(code)
            df = pd.concat([old, pd.DataFrame(rs)], ignore_index=True) if len(old) else pd.DataFrame(rs)
            write_cache(f"sse_{code}", df)
        time.sleep(0.12)
    if not ok_days:
        return {}
    return {code: _read_sse_cache(code) for code in want}


def _read_sse_cache(code):
    """读 sse_{code} 缓存，只保留**份额**。历史遗留的 `scale` 列是亿元规模、不是份额，
    用 scale/nav 反推份额误差可达 0.1%~3%，不能进流量计算，一律丢弃。"""
    df = read_cache(f"sse_{code}", ["date", "shares_wan"])
    if "shares_wan" not in df.columns:
        return pd.DataFrame(columns=["date", "shares_wan"])
    df = df.copy()
    df["shares_wan"] = pd.to_numeric(df["shares_wan"], errors="coerce")
    return df.dropna(subset=["shares_wan"])[["date", "shares_wan"]]


# ----------------------------------------------------------------------------- 净值 / 行情
def fetch_nav(code, force=False):
    cid = f"nav_{code}"
    old = pd.DataFrame() if force else read_cache(cid, ["date", "nav"])
    headers = {"Referer": "https://finance.sina.com.cn/", "User-Agent": UA}
    url = ("https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/"
           f"CaihuiFundInfoService.getNav?symbol={code}&num=5000")
    try:
        j = get(url, headers=headers).json()
        rows = [{"date": x["fbrq"][:10], "nav": float(x["jjjz"])}
                for x in j["result"]["data"]["data"] if x.get("jjjz")]
        new = pd.DataFrame(rows)
    except Exception as e:
        print(f"  [NAV {code}] 失败: {str(e)[:60]}")
        new = pd.DataFrame()
    df = pd.concat([old, new], ignore_index=True) if len(old) else new
    if len(df):
        df = write_cache(cid, df)
    return df


SINA_KLINE = "https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData"


def fetch_intraday(code, ex, target, datalen=200):
    """指定日期的 5 分钟收盘价序列（新浪，免登录）。失败返回 None。

    只存收盘价，够画迷你走势；另带开高低，用于提示框。
    """
    sym = ("sh" if ex == "SH" else "sz") + code
    url = f"{SINA_KLINE}?symbol={sym}&scale=5&ma=no&datalen={datalen}"
    try:
        j = get(url, headers={"Referer": "https://finance.sina.com.cn/"}, retries=2, timeout=25).json()
    except Exception as e:
        print(f"  [INTRADAY {code}] 失败: {str(e)[:50]}")
        return None
    rows = [r for r in (j if isinstance(j, list) else []) if str(r.get("day", "")).startswith(target)]
    if len(rows) < 10:
        return None
    try:
        closes = [round(float(r["close"]), 3) for r in rows]
        return {
            "date": target,
            "c": closes,
            "o": round(float(rows[0]["open"]), 3),
            "h": round(max(float(r["high"]) for r in rows), 3),
            "l": round(min(float(r["low"]) for r in rows), 3),
        }
    except (TypeError, ValueError, KeyError):
        return None


def attach_intraday(payload):
    """为每只 ETF 附加最新数据日的 5 分钟走势。"""
    target = payload["meta"]["end"]
    print(f"⑥ 抓取 {target} 的日内走势（5 分钟）…")
    with ThreadPoolExecutor(max_workers=4) as pool:
        res = list(pool.map(lambda e: fetch_intraday(e["code"], e["ex"], target), payload["etfs"]))
    ok = 0
    for e, d in zip(payload["etfs"], res):
        if d:
            e["intraday"] = d
            ok += 1
    print(f"   {ok}/{len(payload['etfs'])} 只有日内数据")


def fetch_kline(secid, cid, beg=None, force=False):
    beg = beg or config.START_DATE.replace("-", "")
    old = pd.DataFrame() if force else read_cache(cid, ["date", "close", "amount", "pct"])
    headers = {"Referer": "https://quote.eastmoney.com/", "User-Agent": UA}
    url = (
        "https://push2his.eastmoney.com/api/qt/stock/kline/get"
        f"?secid={secid}&klt=101&fqt=0&beg={beg}&end=20500101"
        "&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61"
    )
    try:
        j = get(url, headers=headers).json()
        rows = []
        for k in (j.get("data") or {}).get("klines", []):
            p = k.split(",")
            rows.append({"date": p[0], "close": float(p[2]), "amount": float(p[6]), "pct": float(p[8])})
        # 东财 kline 在盘中会带上当日未收盘的 bar（成交额只有半天的量），收盘前不落盘
        if datetime.now() < datetime.strptime(TODAY + " 15:10", "%Y-%m-%d %H:%M"):
            rows = [x for x in rows if x["date"] != TODAY]
        new = pd.DataFrame(rows)
    except Exception as e:
        print(f"  [KLINE {cid}] 失败: {str(e)[:60]}")
        new = pd.DataFrame()
    df = pd.concat([old, new], ignore_index=True) if len(old) else new
    if len(df):
        df = write_cache(cid, df)
    return df


def _verify_one(e, since, warn, fail):
    """单只 ETF 的交叉校验：**主源（交易所份额/新浪净值）vs 本地 Tushare 底稿**。

    全程读本地缓存、不发请求 —— 主源已经是交易所，再打交易所接口只会自己比自己。
    返回 None 表示无可比对的重叠区间。
    """
    code, ex = e["code"], e["ex"]
    ts = read_cache(f"ts_share_{code}", ["date", "shares_wan", "nav", "aum_wan"])
    if len(ts) < 100:
        return None
    ts = ts.copy()
    ts["date"] = ts["date"].astype(str)
    for c in ("shares_wan", "nav"):
        ts[c] = pd.to_numeric(ts[c], errors="coerce")
    ts["shares_yi"] = ts["shares_wan"] / 1e4

    ex_share = (_read_sse_cache(code) if ex == "SH"
                else read_cache(f"szse_{code}", ["date", "shares_wan"]))
    nav = read_cache(f"nav_{code}", ["date", "nav"])
    src = []
    if len(ex_share):
        src.append("上交所份额" if ex == "SH" else "深交所份额")
    if len(nav):
        src.append("新浪净值")

    share_dev, nav_dev = [], []
    if len(ex_share):
        p = ex_share.copy()
        p["date"] = p["date"].astype(str)
        p["shares_yi_ex"] = pd.to_numeric(p["shares_wan"], errors="coerce") / 1e4
        m = ts.merge(p[["date", "shares_yi_ex"]], on="date").dropna()
        if m.empty:                                     # 窗口内无重叠 → 用最近的重叠日
            m = ts.merge(p[["date", "shares_yi_ex"]], on="date").dropna().tail(8)
        else:
            m = m[m["date"] >= since]
        share_dev = [abs(a - b) / b * 100 for a, b in zip(m["shares_yi"], m["shares_yi_ex"]) if b]

    if len(nav):
        p = nav.copy()
        p["date"] = p["date"].astype(str)
        p = p.rename(columns={"nav": "nav_sina"})
        m = ts.merge(p[["date", "nav_sina"]], on="date").dropna()
        if not m.empty:
            m = m[m["date"] >= since] if (m["date"] >= since).any() else m.tail(8)
        nav_dev = [abs(a - b) / b * 100 for a, b in zip(m["nav"], m["nav_sina"]) if b]

    share_max = round(max(share_dev), 4) if share_dev else None
    nav_max = round(max(nav_dev), 4) if nav_dev else None
    worst = max([x for x in (share_max, nav_max) if x is not None], default=None)
    status = "ok" if worst is None or worst < warn else ("warn" if worst < fail else "fail")
    return dict(code=code, name=e["name"], exch=ex, source="+".join(src) or "—", days=len(share_dev),
                share_dev_pct=share_max, nav_dev_pct=nav_max, status=status,
                _last=ts["date"].max())


def verify_sources(days=8, warn=1.0, fail=2.0):
    """用交易所规模/份额与新浪净值交叉验证 Tushare 主源。

    只读校验，不修改主数据。返回报告 dict，并写入 data/verification.json。
    每只 ETF 要打 1~2 个交易所/新浪接口，串行 20 只要 40s+，这里并发到 4 路。
    """
    print("④ 交叉验证（交易所 / 新浪）…")
    since = (pd.Timestamp(TODAY) - pd.Timedelta(days=days * 3)).strftime("%Y-%m-%d")
    with ThreadPoolExecutor(max_workers=4) as pool:
        got = list(pool.map(lambda e: _verify_one(e, since, warn, fail), config.CORE))

    items, asof = [], ""
    for it in got:
        if not it:
            continue
        asof = max(asof, it.pop("_last"))
        items.append(it)
        sd = it["share_dev_pct"]
        nd = it["nav_dev_pct"]
        print(f"   {it['code']} {it['name'][:12]:<14} 份额偏差 {sd if sd is not None else '—':>7}%  "
              f"净值偏差 {nd if nd is not None else '—':>7}%  [{it['status']}]")

    worst = max([x for it in items for x in (it["share_dev_pct"], it["nav_dev_pct"]) if x is not None], default=None)
    overall = "ok" if worst is None or worst < warn else ("warn" if worst < fail else "fail")
    report = dict(generated_at=datetime.now().strftime("%Y-%m-%d %H:%M"), asof=asof,
                  thresholds=dict(warn=warn, fail=fail), max_dev_pct=worst,
                  status=overall, items=items)
    with open(os.path.join(DATA, "verification.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(f"   → 校验结论: {overall}  最大偏差 {worst}%  （截至 {asof}）")
    return report


# ----------------------------------------------------------------------------- 主流程
def build_raw(force=False):
    print("① 抓取 ETF 份额 / 净值 / 行情 …")
    start, end = config.START_DATE, TODAY

    # 份额先走交易所（上交所批量 / 深交所逐只）。拿到了就不再为份额请求 Tushare
    sse_ok = fetch_sse_shares(config.ETFS, start, end, force)
    sz_ok = True
    for e in config.ETFS:
        if e["ex"] != "SZ":
            continue
        try:
            fetch_szse_shares(e["code"], start, end, force)
        except Exception as err:
            sz_ok = False
            print(f"   [SZSE {e['code']}] {str(err)[:50]}")
    exchange_ok = bool(sse_ok) and sz_ok
    if exchange_ok:
        print(f"   交易所份额已取得（沪市 {len(sse_ok)} 只 + 深市 8 只），本批不再请求 Tushare 份额")
    else:
        print("   交易所份额不完整，本轮回退 Tushare 份额")

    # 批量预取：交易所已覆盖份额时只补日线（1 次请求），否则份额+日线（2 次）
    etf_state = (ts_src.prefetch_batch(config.ETFS, force, with_share=not exchange_ok)
                 if ts_src.enabled() else False)
    if etf_state is True:
        n_req = 1 if exchange_ok else 2
        print(f"   已批量预取（{n_req} 次请求，替代逐只 40 次）")
    elif etf_state == "ratelimit":
        # 批量撞限流：已把全部代码标记为"读缓存"，下面的逐只循环不会再发请求
        print("   批量预取撞限流，本次直接用本地缓存（下一轮再补）")

    # 指数只补到「ETF 数据也覆盖到的那一天」：盘中未收盘的 bar 不该触发东财回退。
    # 份额历史底稿（ts_share）已冻结，真实末日要看交易所缓存，否则数据日会停在切换日。
    _ends = []
    for _e in config.ETFS:
        for _cid in (f"ts_share_{_e['code']}", f"sse_{_e['code']}", f"szse_{_e['code']}"):
            _c = read_cache(_cid, ["date", "shares_wan", "nav", "aum_wan"])
            if len(_c):
                _ends.append(str(_c["date"].max()))
    data_end = max(_ends) if _ends else TODAY

    def one(e):
        code, ex = e["code"], e["ex"]
        # ① 交易所份额 → 不需要 Tushare
        ex_share = (_read_sse_cache(code) if ex == "SH"
                    else read_cache(f"szse_{code}", ["date", "shares_wan"]))
        if len(ex_share):
            n = fetch_nav(code, force)
            k = fetch_kline("1." + code if ex == "SH" else "0." + code,
                            f"k_{code}", config.START_DATE.replace("-", ""), force)
            if len(n) > 100 and len(k) > 100:
                src = "上交所" if ex == "SH" else "深交所"
                mark_source(code, src)
                return code, len(ex_share), len(n), len(k), src
            print(f"   [EX {code}] 份额有但净值/行情不足，回退 Tushare")

        # ② 回退 Tushare
        if ts_src.enabled():
            try:
                s = ts_src.fetch_share(code, ex, force)
                k = ts_src.fetch_daily(code, ex, force)
                if len(s) > 100 and len(k) > 100:
                    mark_source(code, "Tushare")
                    return code, len(s), 0, len(k), "Tushare"
                print(f"   [TS {code}] 数据不足")
            except Exception as e:
                cached_s = read_cache(f"ts_share_{code}", ["date", "shares_wan", "nav", "aum_wan"])
                cached_k = read_cache(f"ts_daily_{code}", ["date", "close", "amount"])
                if len(cached_s) > 100 and len(cached_k) > 100:
                    mark_source(code, "Tushare")
                    print(f"   [TS {code}] {str(e)[:60]}，使用本地缓存")
                    return code, len(cached_s), 0, len(cached_k), "Tushare缓存"
                print(f"   [TS {code}] {str(e)[:60]}")
        mark_source(code, "缺失")
        print(f"   [SKIP {code}] 交易所与 Tushare 均不可用")
        return code, 0, 0, 0, "缺失"

    # 并发压低到 2：网关对突发请求敏感，4 路并发会频繁触发 429
    with ThreadPoolExecutor(max_workers=2) as ex:
        futs = [ex.submit(one, e) for e in config.ETFS]
        for f in as_completed(futs):
            code, a, b, c, src = f.result()
            print(f"   {code}: 份额 {a} / 净值 {b} / 行情 {c}  [{src}]")

    print("② 抓取指数 …")
    idx_state = "skip"
    if ts_src.enabled():
        # end=data_end：只补到"份额数据也到了的那天"，不去请求当天还不存在的 EOD
        idx_state = ts_src.prefetch_index(list(config.INDEXES), force, end=data_end)
        if idx_state == "ok":
            print("   已按交易日批量取回指数（1 次请求，替代逐只 11 次）")
        elif idx_state == "ratelimit":
            # 配额已满时逐只重试毫无意义：11 个指数各耗尽 90s 退避，把一轮拖长 10 分钟
            print("   指数批量撞限流，本次跳过逐只重试，直接用缓存")
    for icode, meta in (config.INDEXES.items() if idx_state != "ratelimit" else []):
        df = pd.DataFrame()
        # Tushare 指数优先（稳定、含 2018+）；失败或滞后才走东财
        if ts_src.enabled():
            try:
                ti = ts_src.fetch_index(icode, force)
                if len(ti) > 100:
                    ti = ti.copy()
                    ti["pct"] = ti["close"].pct_change() * 100
                    old = read_cache(f"idx_{icode}", ["date", "close", "amount", "pct"])
                    combo = pd.concat([old, ti], ignore_index=True).drop_duplicates(subset=["date"], keep="last").sort_values("date")
                    df = write_cache(f"idx_{icode}", combo)
            except Exception as e:
                print(f"   [TS IDX {icode}] {str(e)[:60]}")
        if df.empty or df["date"].max() < data_end:
            df2 = fetch_kline(meta["secid"], f"idx_{icode}", config.START_DATE.replace("-", ""), force)
            if len(df2):
                combo = pd.concat([df, df2], ignore_index=True).drop_duplicates(subset=["date"], keep="last").sort_values("date")
                df = write_cache(f"idx_{icode}", combo)
        print(f"   {icode} {meta['name']}: {len(df)}")


_COLS = ["date", "shares_yi", "shares_adj", "d_shares_yi", "nav", "close", "amount",
         "scale_yi", "flow_yi", "premium_bps", "split_flag"]


def _finish(df):
    """收尾：算流量、识别份额拆分/合并，并给图表一条连续的份额序列。

    份额合并(如 2:1)或拆分会让 Δ份额 产生上千亿的伪流量，也会让份额曲线出现断崖。
    判定：份额单日变动 >40%，同时 规模基本不变、净值反向同比例变动。
    处理：
      1) 事件当日的 Δ份额 与流量置 0 —— 那天没有真实申赎
      2) 另给一条折算到当前口径的 shares_adj，供份额曲线使用（复权，不是原始份数）
    净值与价格保持原始值：它们是事实数据，且流量用的是原始口径。
    """
    df = df.dropna(subset=["shares_yi", "nav"]).sort_values("date").reset_index(drop=True)
    df = df[df["date"] >= config.START_DATE].copy()
    df["scale_yi"] = df["shares_yi"] * df["nav"]

    sh = df["shares_yi"].to_numpy(dtype=float)
    nv = df["nav"].to_numpy(dtype=float)
    adj = sh.copy()
    flag = [False] * len(sh)
    for k in range(1, len(sh)):
        if not (sh[k - 1] > 0 and sh[k] > 0 and nv[k - 1] > 0 and nv[k] > 0):
            continue
        r = sh[k] / sh[k - 1]
        if abs(r - 1) <= 0.40:
            continue
        if abs((sh[k] * nv[k]) / (sh[k - 1] * nv[k - 1]) - 1) > 0.05:
            continue                      # 规模变了 → 是真申赎，不是折算
        if abs((nv[k] / nv[k - 1]) * r - 1) > 0.05:
            continue                      # 净值没有反向同比例变动 → 不像折算
        flag[k] = True
        adj[:k] *= r                      # 把事件前的份额折算到事件后的口径

    df["shares_adj"] = adj
    df["split_flag"] = flag
    df["flow_yi"] = df["shares_yi"].diff() * df["nav"]
    df["d_shares_yi"] = df["shares_yi"].diff()
    df.loc[df["split_flag"], ["flow_yi", "d_shares_yi"]] = 0.0
    df["premium_bps"] = (df["close"] / df["nav"] - 1) * 10000
    n = int(df["split_flag"].sum())
    if n:
        days = ",".join(df.loc[df["split_flag"], "date"].tolist())
        print(f"   [split] {df['date'].iloc[-1]} {n} 起份额折算已修正: {days}")
    return df[_COLS]


def load_series(e):
    """返回单只 ETF 的日频 DataFrame: date, shares_yi, nav, close, scale_yi, flow_yi

    份额：**本地 Tushare 底稿管历史，交易所只负责延长尾部**。
      交易所缓存（上交所 sse_ / 深交所 szse_）只取「晚于底稿最后一天」的行。
      原因：交易所历史与 Tushare 存在口径差异（深交所旧数据整体错开一个交易日，
      最大相对差 12%），直接叠加会让累计净申购跳变百亿级。历史一经确认就不再改写。
      底稿不更新时（例如 Tushare 不可用），交易所数据自然接上去继续延长。
    净值：新浪（与 Tushare fund_nav 逐日一致），缺失才用 Tushare 底稿。
    收盘/成交额：Tushare 底稿优先，新日期用东财 kline 补。
    """
    code, ex = e["code"], e["ex"]
    ex_share = (_read_sse_cache(code) if ex == "SH"
                else read_cache(f"szse_{code}", ["date", "shares_wan"]))
    ts_share = read_cache(f"ts_share_{code}", ["date", "shares_wan", "nav", "aum_wan"])
    ts_daily = read_cache(f"ts_daily_{code}", ["date", "close", "amount"])
    if not len(ex_share) and not len(ts_share):
        raise RuntimeError(f"{code}: 交易所与 Tushare 份额缓存均缺失")

    if len(ts_share):
        base = ts_share[["date", "shares_wan"]]
        tail = ex_share[ex_share["date"] > str(ts_share["date"].max())][["date", "shares_wan"]] \
            if len(ex_share) else ex_share
        sh = pd.concat([base, tail], ignore_index=True).drop_duplicates(subset=["date"], keep="first")
    else:
        sh = ex_share[["date", "shares_wan"]]
    sh = sh.sort_values("date").reset_index(drop=True)
    sh["shares_yi"] = pd.to_numeric(sh["shares_wan"], errors="coerce") / 1e4

    nav = read_cache(f"nav_{code}", ["date", "nav"])
    ts_nav = ts_share[["date", "nav"]].dropna(subset=["nav"]) if len(ts_share) else ts_share
    if len(ts_nav):
        # 历史净值同样以 Tushare 底稿为准：新浪在分红除权日给的是除权后值（实测差 34~179bp），
        # 会让当天的 flow = Δ份额 × nav 失真。新浪只用于延长底稿之后的日期。
        nav_tail = nav[nav["date"] > str(ts_nav["date"].max())] if len(nav) else nav
        nav = pd.concat([ts_nav, nav_tail], ignore_index=True).drop_duplicates(subset=["date"], keep="first")
    nav = nav.dropna(subset=["nav"]).sort_values("date").reset_index(drop=True)

    kl = read_cache(f"k_{code}", ["date", "close", "amount", "pct"])
    quotes = [x[["date", "close", "amount"]].assign(_p=i)
              for i, x in enumerate((ts_daily, kl)) if len(x)]
    if not quotes:
        raise RuntimeError(f"{code}: 缺少行情（ts_daily / k_）")
    # 必须按 (date, 源优先级) 稳定排序：单按 date 排时同日两行的先后不确定，
    # 会随机取到东财盘中未收盘的残行（成交额只有半天的量）
    qt = (pd.concat(quotes, ignore_index=True)
            .sort_values(["date", "_p"], kind="stable")
            .drop_duplicates(subset=["date"], keep="first")
            .drop(columns="_p"))

    df = (sh.drop(columns=["shares_wan"])
            .merge(nav, on="date", how="left")
            .merge(qt, on="date", how="left"))
    df["nav"] = df["nav"].ffill(limit=3)
    return _finish(df)


def compute():
    print("③ 计算净申购与滚动指标 …")
    etf_frames = {}
    for e in config.ETFS:
        df = load_series(e)
        if len(df) < 10:
            print(f"   !! {e['code']} 数据不足 ({len(df)})")
            continue
        etf_frames[e["code"]] = df

    # 主交易日历：沪深300 指数交易日
    idx300 = read_cache("idx_000300", ["date", "close", "amount", "pct"]).sort_values("date")
    # 主日历 = 指数交易日 ∪ 所有 ETF 份额日期（避免指数接口延迟导致 T 日被丢掉）
    cal = set(idx300["date"].tolist())
    for df in etf_frames.values():
        cal.update(df["date"].tolist())
    cal = sorted(d for d in cal if d >= config.START_DATE)

    def align(s):
        return s.set_index("date").reindex(cal)

    # 核心池矩阵（亿元）
    core = [e for e in config.CORE if e["code"] in etf_frames]
    flow_mat, aum_mat = {}, {}
    for e in core:
        df = align(etf_frames[e["code"]])
        flow_mat[e["code"]] = df["flow_yi"]
        aum_mat[e["code"]] = df["scale_yi"]
    F = pd.DataFrame(flow_mat, index=cal)
    A = pd.DataFrame(aum_mat, index=cal)

    # 数据覆盖：当日已有的核心 ETF 里，至少 80% 报出了流量。
    # 分母只算「当天已经上市」的那些——否则加池会把历史起点往回顶：
    # 159845 是 2021-04 才上市的，若按固定的 12 只算，2018 年只有 9/12=75%，
    # 整段 2018~2020-11 会被判为无效而裁掉（10 只时 8/10=80% 刚好卡在线上）。
    _started = pd.Series({c: F[c].first_valid_index() for c in F.columns})
    _started = _started.dropna()
    _elapsed = pd.Series(
        [int((_started <= d).sum()) for d in F.index], index=F.index, dtype=int)
    cover = F.notna().sum(axis=1) / _elapsed.clip(lower=1)
    valid = (cover >= 0.8) & (_elapsed >= 3)

    total_flow = F.sum(axis=1, min_count=3).where(valid)
    total_aum = A.sum(axis=1, min_count=3).where(valid)
    total_shares = pd.Series(index=cal, dtype=float)
    for e in core:
        df = align(etf_frames[e["code"]])
        # 份额是存量：某天没抓到数据应当顺延，而不是从合计里剔除。
        # 之前缺 2 只（如科创50 双雄）会让总份额凭空掉 25%，图上就是一个假断崖。
        # 同时用复权序列，避免份额合并被读成"大额赎回"。
        total_shares = total_shares.add(df["shares_adj"].ffill(), fill_value=0)
    total_shares = total_shares.where(valid)

    cum = total_flow.fillna(0).cumsum()
    flow5 = total_flow.rolling(5, min_periods=3).sum()
    flow20 = total_flow.rolling(20, min_periods=12).sum()
    flow60 = total_flow.rolling(60, min_periods=30).sum()
    z20 = (flow20 - flow20.rolling(252, min_periods=120).mean()) / flow20.rolling(252, min_periods=120).std()
    rank20 = flow20.rolling(252, min_periods=120).apply(lambda x: (x[-1] > x).mean(), raw=True)

    # 连涨天数
    pos = (total_flow > 0).astype(int)
    streak, cur = [], 0
    for v in pos.fillna(0):
        if v:
            cur = cur + 1 if cur >= 0 else 1
        else:
            cur = cur - 1 if cur <= 0 else -1
        streak.append(cur)
    streak = pd.Series(streak, index=cal)

    # 指数与成交额
    def load_idx(icode):
        df = read_cache(f"idx_{icode}", ["date", "close", "amount", "pct"]).sort_values("date")
        return df.set_index("date").reindex(cal)

    hs300 = load_idx("000300")["close"]
    sh_close = load_idx("000001")["close"]          # 上证综指点位，成交额图叠加用
    sh = load_idx("000001")["amount"].fillna(0)
    sz = load_idx("399106")["amount"].fillna(0)
    turnover = (sh + sz) / 1e8
    ratio = total_flow / turnover * 100  # 净申购占全市场成交额 %

    # 核心池 ETF 成交额（亿元）与 20 日量比：对应中信证券“超额成交”验证
    tmat = {}
    for e in core:
        df = align(etf_frames[e["code"]])
        tmat[e["code"]] = df["amount"]
    T = pd.DataFrame(tmat, index=cal)
    etf_turnover = T.sum(axis=1, min_count=3) / 1e8
    etf_turnover_ratio = etf_turnover / etf_turnover.rolling(20, min_periods=10).mean()

    # 加权溢价率
    prem = None
    wsum = 0
    for e in core:
        df = align(etf_frames[e["code"]])
        w = df["scale_yi"].fillna(0)
        p = df["premium_bps"].clip(-500, 500).fillna(0) * w
        prem = p if prem is None else prem + p
        wsum = wsum + w
    prem = prem / wsum.replace(0, math.nan)

    # 分指数族
    fam = {}
    for f in config.FAMILIES:
        cols = [e["code"] for e in core if e["family"] == f]
        if cols:
            fam[f] = F[cols].sum(axis=1, min_count=max(1, len(cols) // 2)).where(valid)

    # 单只 ETF 指标
    last_i = total_flow.last_valid_index()
    etf_out = []
    for e in config.ETFS:
        if e["code"] not in etf_frames:
            continue
        df = etf_frames[e["code"]].set_index("date").reindex(cal).loc[:last_i]
        d = {
            "code": e["code"], "name": e["name"], "ex": e["ex"], "family": e["family"],
            "tier": e["tier"], "index": e["index"],
            "shares": [r(x, 4) for x in df["shares_adj"]],
            "dshares": [r(x, 4) for x in df["d_shares_yi"]],
            "nav": [r(x, 4) for x in df["nav"]],
            "close": [r(x, 3) for x in df["close"]],
            "flow": [r(x, 3) for x in df["flow_yi"]],
            "aum": [r(x, 2) for x in df["scale_yi"]],
            "premium": [r(x, 0) for x in df["premium_bps"]],
        }
        d["flow5"] = r(df["flow_yi"].rolling(5, min_periods=3).sum().iloc[-1], 2)
        d["flow20"] = r(df["flow_yi"].rolling(20, min_periods=12).sum().iloc[-1], 2)
        d["flow_ytd"] = r(df.loc[df.index >= f"{date.today().year}-01-01", "flow_yi"].sum(), 2)
        d["aum_last"] = r(df["scale_yi"].dropna().iloc[-1], 2) if df["scale_yi"].notna().any() else None
        d["shares_last"] = r(df["shares_yi"].dropna().iloc[-1], 4) if df["shares_yi"].notna().any() else None
        d["premium_last"] = r(df["premium_bps"].dropna().iloc[-1], 0) if df["premium_bps"].notna().any() else None
        d["flow_last"] = r(df["flow_yi"].dropna().iloc[-1], 2) if df["flow_yi"].notna().any() else None
        s20 = df["flow_yi"].rolling(20, min_periods=12).sum()
        if s20.notna().sum() > 130:
            mu = s20.rolling(252, min_periods=120).mean().iloc[-1]
            sd = s20.rolling(252, min_periods=120).std().iloc[-1]
            d["z20"] = r((s20.iloc[-1] - mu) / sd, 2) if sd and not math.isnan(sd) else None
        else:
            d["z20"] = None
        # 20 日净申购占自身规模：跨产品可比，不受小规模产品噪声放大影响
        d["f20pct"] = r(d["flow20"] / d["aum_last"] * 100, 2) if d["flow20"] is not None and d["aum_last"] else None
        d["flag"] = bool(df["split_flag"].fillna(False).iloc[-5:].any())
        etf_out.append(d)

    # 表格权重
    total_aum_last = sum([x["aum_last"] or 0 for x in etf_out if x["tier"] == 1]) or 1
    for x in etf_out:
        x["weight"] = r((x["aum_last"] or 0) / total_aum_last * 100, 2) if x["tier"] == 1 else None

    # 最新状态
    last_i = total_flow.last_valid_index()
    last = cal.index(last_i) if last_i else len(cal) - 1
    fam20 = {}
    for f, v in fam.items():
        val = v.rolling(20, min_periods=12).sum().iloc[last]
        if val is not None and not math.isnan(val):
            fam20[f] = float(val)
    breadth = sum(1 for v in fam20.values() if v > 0)
    top_family = max(fam20, key=fam20.get) if fam20 else None
    top_family_val = fam20.get(top_family, 0) if top_family else 0
    top_family_share = (top_family_val / flow20.iloc[last] * 100) if flow20.iloc[last] else None

    latest = {
        "date": cal[last],
        "flow": r(total_flow.iloc[last], 2),
        "flow5": r(flow5.iloc[last], 2),
        "flow20": r(flow20.iloc[last], 2),
        "flow60": r(flow60.iloc[last], 2),
        "cum": r(cum.iloc[last], 2),
        "ytd": r(total_flow[total_flow.index >= f"{date.today().year}-01-01"].sum(), 2),
        "aum": r(total_aum.iloc[last], 2),
        "shares": r(total_shares.iloc[last], 2),
        "z20": r(z20.iloc[last], 2) if not math.isnan(z20.iloc[last]) else None,
        "rank20": r(rank20.iloc[last] * 100, 1) if not math.isnan(rank20.iloc[last]) else None,
        "streak": int(streak.iloc[last]) if not math.isnan(streak.iloc[last]) else 0,
        "premium": r(prem.iloc[last], 0) if not math.isnan(prem.iloc[last]) else None,
        "turnover": r(turnover.iloc[last], 0),
        "ratio": r(ratio.iloc[last], 2) if not math.isnan(ratio.iloc[last]) else None,
        "hs300": r(hs300.iloc[last], 2),
        "coverage": r(cover.iloc[last] * 100, 1),
        "etf_turnover": r(etf_turnover.iloc[last], 0),
        "etf_turnover_ratio": r(etf_turnover_ratio.iloc[last], 2),
        "breadth": int(breadth),
        "n_families": len(fam20),
        "top_family": top_family,
        "top_family_share": r(top_family_share, 1),
    }

    # 年度统计
    yearly = []
    s = total_flow.dropna()
    for y, g in s.groupby(pd.to_datetime(s.index).year):
        yearly.append({"year": int(y), "flow": r(g.sum(), 1), "days": int((g > 0).sum()),
                       "inflow_days": int((g > 0).sum()), "outflow_days": int((g < 0).sum())})

    n_keep = cal.index(last_i) + 1
    first_i = total_flow.first_valid_index()
    n_start = cal.index(first_i) if first_i else 0
    dates = cal[n_start:n_keep]

    def cut(a):
        return a[n_start:n_keep]

    for x in etf_out:
        for k in ("shares", "dshares", "nav", "close", "flow", "aum", "premium"):
            x[k] = cut(x[k])

    payload = {
        "meta": {
            "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
            "start": dates[0], "end": dates[-1], "signal_start": config.SIGNAL_START,
            "n_etf": len(core), "n_total": len(etf_out), "n_extended": len(config.EXTENDED),
            "data_source": "Tushare Pro",
            "sources": ["Tushare", "深交所", "新浪财经", "东方财富"],
            "disclaimer": config.DISCLAIMER,
            "events": config.EVENTS,
            "families": [f for f in config.FAMILIES if f in fam],
        },
        "dates": dates,
        "hs300": [r(x, 2) for x in cut(hs300)],
        "sh": [r(x, 2) for x in cut(sh_close)],
        "turnover": [r(x, 0) for x in cut(turnover)],
        "premium": [r(x, 0) for x in cut(prem)],
        "coverage": [r(x * 100, 1) for x in cut(cover)],
        "total": {
            "flow": [r(x, 2) for x in cut(total_flow)],
            "cum": [r(x, 2) for x in cut(cum)],
            "aum": [r(x, 1) for x in cut(total_aum)],
            "shares": [r(x, 2) for x in cut(total_shares)],
            "flow5": [r(x, 2) for x in cut(flow5)],
            "flow20": [r(x, 2) for x in cut(flow20)],
            "flow60": [r(x, 2) for x in cut(flow60)],
            "z20": [r(x, 2) for x in cut(z20)],
            "streak": [int(x) for x in cut(streak)],
            "ratio": [r(x, 2) for x in cut(ratio)],
            "etf_turnover": [r(x, 0) for x in cut(etf_turnover)],
            "etf_turnover_ratio": [r(x, 2) for x in cut(etf_turnover_ratio)],
        },
        "families": {k: [r(x, 2) for x in cut(v)] for k, v in fam.items()},
        "family_cum": {k: [r(x, 2) for x in cut(v.fillna(0).cumsum())] for k, v in fam.items()},
        "etfs": etf_out,
        "latest": latest,
        "yearly": yearly,
        "ranges": {
            "all": [dates[0], dates[-1]],
            "signal": [config.SIGNAL_START, dates[-1]],
        },
    }
    return payload


def validate_payload(p):
    """生产写入前的硬校验：日期、数组长度、核心池加总、覆盖率。"""
    dates = p["dates"]
    assert dates and dates == sorted(set(dates)), "日期不唯一或未排序"
    n = len(dates)
    assert len(p["total"]["flow"]) == n, "总量数组长度不一致"
    assert len(p["etfs"]) == len(config.ETFS), "ETF 数量不一致"
    core = [x for x in p["etfs"] if x["tier"] == 1]
    assert len(core) == len(config.CORE), "核心池数量不一致"
    for x in p["etfs"]:
        assert len(x["flow"]) == n, f"{x['code']} 流量数组长度不一致"
    latest = p["latest"]
    assert latest["coverage"] >= 80, f"覆盖率过低: {latest['coverage']}"
    assert latest["aum"] > 0, "核心池规模异常"
    s = sum(x["flow_last"] or 0 for x in core)
    assert abs(s - latest["flow"]) < 0.6, f"核心池加总不一致: {s} vs {latest['flow']}"
    print("   ✓ 数据校验通过")


def r(x, n=2):
    try:
        if x is None or (isinstance(x, float) and math.isnan(x)):
            return None
        return round(float(x), n)
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true", help="全量重建")
    ap.add_argument("--skip-fetch", action="store_true", help="只用本地缓存重算，不联网")
    ap.add_argument("--no-verify", action="store_true", help="跳过交易所/新浪交叉校验")
    ap.add_argument("--no-news", action="store_true", help="跳过新闻线索抓取")
    ap.add_argument("--no-intraday", action="store_true", help="跳过日内走势抓取")
    args = ap.parse_args()

    t0 = time.time()
    if not args.skip_fetch:
        build_raw(force=args.full)
    payload = compute()
    validate_payload(payload)

    if args.no_intraday:
        pass
    else:
        try:
            attach_intraday(payload)
        except Exception as e:
            print(f"   [INTRADAY] 跳过: {str(e)[:80]}")

    if args.no_verify:
        payload["meta"]["verification"] = dict(status="skipped")
    else:
        try:
            rep = verify_sources()
            payload["meta"]["verification"] = dict(
                status=rep["status"], asof=rep["asof"], max_dev_pct=rep["max_dev_pct"],
                thresholds=rep["thresholds"], detail="data/verification.json")
        except Exception as e:
            print(f"   [VERIFY] 跳过: {str(e)[:80]}")
            payload["meta"]["verification"] = dict(status="error", error=str(e)[:120])

    if args.no_news:
        payload["meta"]["news"] = []
    else:
        try:
            items, added = news_source.collect()
            payload["meta"]["news"] = items[:80]
            print(f"⑤ 新闻线索：收录 {len(items)} 条（本次新增 {added}）")
        except Exception as e:
            print(f"   [NEWS] 失败: {str(e)[:80]}")
            payload["meta"]["news"] = []
    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(DATA, "dashboard_data.js"), "w", encoding="utf-8") as f:
        f.write("window.DASHBOARD_DATA=")
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")
    with open(os.path.join(DATA, "dashboard_data.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)

    # 明细 CSV
    rows = []
    for x in payload["etfs"]:
        rows.append({
            "代码": x["code"], "名称": x["name"], "指数": x["family"], "层级": x["tier"],
            "最新份额(亿份)": x["shares_last"], "当日净申购(亿元)": x["flow_last"],
            "5日净申购(亿元)": x["flow5"], "20日净申购(亿元)": x["flow20"],
            "年初至今(亿元)": x["flow_ytd"], "规模(亿元)": x["aum_last"],
            "占比(%)": x["weight"], "20日/规模(%)": x["f20pct"], "20日z": x["z20"],
            "溢价(bp)": x["premium_last"],
        })
    pd.DataFrame(rows).to_csv(os.path.join(DATA, "etf_latest.csv"), index=False, encoding="utf-8-sig")

    daily = pd.DataFrame({
        "日期": payload["dates"],
        "核心池净申购(亿元)": payload["total"]["flow"],
        "累计净申购(亿元)": payload["total"]["cum"],
        "20日滚动净申购(亿元)": payload["total"]["flow20"],
        "20日z": payload["total"]["z20"],
        "核心池规模(亿元)": payload["total"]["aum"],
        "沪深300": payload["hs300"],
        "全市场成交额(亿元)": payload["turnover"],
        "核心池ETF成交额(亿元)": payload["total"]["etf_turnover"],
        "ETF成交额/20日均值": payload["total"]["etf_turnover_ratio"],
    })
    daily.to_csv(os.path.join(DATA, "daily.csv"), index=False, encoding="utf-8-sig")

    d = payload["latest"]
    print("\n=== 完成 ===")
    print(f"区间 {payload['meta']['start']} ~ {payload['meta']['end']}，{len(payload['dates'])} 个交易日，{payload['meta']['n_etf']} 只核心 ETF（另 {payload['meta']['n_extended']} 只扩展）")
    print(f"最新 {d['date']}: 单日 {d['flow']} 亿 / 5日 {d['flow5']} 亿 / 20日 {d['flow20']} 亿 / 累计 {d['cum']} 亿")
    print(f"总规模 {d['aum']} 亿，20日 z={d['z20']}，分位 {d['rank20']}%，覆盖 {d['coverage']}%")
    print(f"耗时 {time.time()-t0:.1f}s")


if __name__ == "__main__":
    main()
