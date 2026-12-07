#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""CME FedWatch 隐含概率：联邦基金目标区间的累计变动分布。

数据链路
--------
1. **方法论**：pyfedwatch（CME FedWatch Tool 的 Python 实现），按期货结算价
   反算目标区间的概率分布，做多场会议的前向/后向价格传播。
   `pip install pyfedwatch`
2. **合约价格**：CNBC 的 30 天联邦基金期货（CBOT）。
   CME 官网对本机出口 IP 返回 403（提示 scraping），Yahoo 限流 429、
   stooq 有 JS 工作量证明、FRED 需 API key —— CNBC 是当前唯一稳定可用的源。
   · `@FF.1` … `@FF.16` 给当前在交易的 16 个连续月份（覆盖 9 场 FOMC 所需）
   · `FF<code><yy>` 的 1Y 曲线连**已到期**合约也给（锚点月份要用）
3. **FOMC 日期 / 当前目标区间**：data/fomc_data.json（由 fetch_fomc.py 生成）

注意：pyfedwatch 输出的是**相对当前区间的累计变动**（例如 +25bp 表示已加一次
25bp），而 Kalshi 那张表是**单场会议决策**。两者不可直接逐行比较；页面上分开
呈现，只在第一场会议（累计 = 单场）时数值应当一致 —— 这也是一道天然校验。

输出 → data/fedwatch_data.js / .json
    python3 fetch_fedwatch.py
"""
import json
import os
import sys
import time
from datetime import datetime

import pandas as pd
import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
RAW = os.path.join(DATA, "raw")
FOMC_JSON = os.path.join(DATA, "fomc_data.json")
OUT_JSON = os.path.join(DATA, "fedwatch_data.json")
OUT_JS = os.path.join(DATA, "fedwatch_data.js")

os.makedirs(RAW, exist_ok=True)

# 依赖兜底：本地 .pylib（未装到 site-packages 时用），再不行就优雅跳过
try:
    from pyfedwatch import fedwatch as fw_fedwatch, fomc as fw_fomc
except ImportError:
    _local = os.path.join(ROOT, ".pylib")
    if os.path.isdir(_local):
        sys.path.insert(0, _local)
    try:
        from pyfedwatch import fedwatch as fw_fedwatch, fomc as fw_fomc
    except ImportError:
        fw_fedwatch = fw_fomc = None

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")

CNBC_CHART = "https://ts-api.cnbc.com/harmony/app/charts/{rng}.json?symbol={sym}"
CNBC_QUOTE = ("https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol"
              "?symbols={syms}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json")

NUM_UPCOMING = 9          # FedWatch 官网上限附近；再远报价太薄
MIN_PROB = 0.05           # 低于此百分比的档位不落盘（只是数值噪声）


def _get(url, tries=3):
    last = None
    for i in range(tries):
        try:
            r = requests.get(url, headers={"User-Agent": UA}, timeout=30)
            if r.status_code == 200:
                return r.json()
            last = f"HTTP {r.status_code}"
        except Exception as e:
            last = f"{type(e).__name__}: {str(e)[:60]}"
        time.sleep(2 + 2 * i)
    raise RuntimeError(last or "request failed")


def contract_history(symbol, rng="1Y"):
    """单合约日线收盘价。symbol 形如 ZQZ26 → CNBC 的 FFZ26。"""
    alt = "FF" + symbol[2:]
    cache = os.path.join(RAW, f"cnbc_ff_{alt}.csv")
    # 当天已抓过就直接用缓存（同一交易日重复运行不必回源）
    if os.path.exists(cache):
        age = time.time() - os.path.getmtime(cache)
        if age < 6 * 3600:
            df = pd.read_csv(cache, parse_dates=["Date"])
            if len(df):
                return df
    j = _get(CNBC_CHART.format(rng=rng, sym=alt))
    bars = (j.get("barData") or {}).get("priceBars") or []
    rows = []
    for b in bars:
        try:
            d = datetime.strptime(str(b.get("tradeTime"))[:8], "%Y%m%d")
            c = float(b.get("close"))
        except Exception:
            continue
        if c > 0:
            rows.append({"Date": d.strftime("%Y-%m-%d"), "Close": c})
    df = pd.DataFrame(rows).drop_duplicates("Date").sort_values("Date").reset_index(drop=True)
    if len(df):
        df.to_csv(cache, index=False)
    return df


def live_settlements(n=16):
    """当前在交易月份的结算价，用于标注价格日与交叉校验。"""
    syms = "|".join(f"@FF.{i}" for i in range(1, n + 1))
    j = _get(CNBC_QUOTE.format(syms=syms.replace("|", "%7C")))
    out = {}
    for d in j.get("FormattedQuoteResult", {}).get("FormattedQuote", []):
        alt = d.get("altSymbol") or ""
        if not alt:
            continue
        try:
            px = float(d.get("settlePrice"))
        except (TypeError, ValueError):
            continue
        out["ZQ" + alt[2:]] = {"price": px, "settle_date": d.get("settleDate")}
    return out


def main():
    if fw_fedwatch is None:
        print("未安装 pyfedwatch（pip install pyfedwatch），跳过；保留上一次结果")
        return 0
    if not os.path.exists(FOMC_JSON):
        print("缺少 data/fomc_data.json，先跑 fetch_fomc.py")
        return 1

    md = json.load(open(FOMC_JSON, encoding="utf-8"))
    fomc_dates = sorted(datetime.strptime(m["end"], "%Y-%m-%d") for m in md["meetings"])
    cur = md.get("current") or {}
    if cur.get("lower") is None or cur.get("upper") is None:
        print("fomc_data 缺少当前目标区间，跳过")
        return 1
    lower, upper = float(cur["lower"]), float(cur["upper"])

    watch = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    print(f"=== CME FedWatch {watch:%Y-%m-%d}  当前区间 {lower:.2f}-{upper:.2f} ===")

    plan = fw_fomc.FOMC(watch_date=watch.strftime("%Y-%m-%d"),
                        fomc_dates=fomc_dates, num_upcoming=NUM_UPCOMING)
    symbols = plan.contract_list
    print(f"  需要 {len(symbols)} 个合约：{', '.join(symbols)}")

    cache, failed = {}, []
    for s in symbols:
        try:
            df = contract_history(s)
            if not len(df):
                failed.append(s)
                continue
            df.index = pd.DatetimeIndex(pd.to_datetime(df["Date"]))
            df.index.name = "Date"
            cache[s] = df[["Close"]]
            print(f"    {s}: {len(df)} 根，末 {df['Date'].iloc[-1]}")
        except Exception as e:
            failed.append(s)
            print(f"    {s}: 失败 {str(e)[:60]}")
    if failed:
        print(f"  警告：{len(failed)} 个合约缺数据（{', '.join(failed)}），结果可能不完整")

    def read_price_history(symbol):
        if symbol not in cache:
            raise KeyError(symbol)
        return cache[symbol]

    fdw = fw_fedwatch.FedWatch(watch_date=watch.strftime("%Y-%m-%d"),
                               num_upcoming=NUM_UPCOMING,
                               fomc_dates=fomc_dates,
                               user_func=read_price_history)
    raw = fdw.generate_hike_info(rate_cols=False, watch_rate_range=(lower, upper))

    items = []
    last_px = {}
    for (w, fomc_date), row in raw.iterrows():
        dist = []
        for bp, p in row.items():
            pct = float(p) * 100
            if pct >= MIN_PROB:
                dist.append({"bp": int(bp),
                             "range": f"{lower + bp / 100:.2f}-{upper + bp / 100:.2f}",
                             "p": round(pct, 2)})
        if not dist:
            continue
        cut = round(sum(x["p"] for x in dist if x["bp"] < 0), 2)
        hold = round(sum(x["p"] for x in dist if x["bp"] == 0), 2)
        hike = round(sum(x["p"] for x in dist if x["bp"] > 0), 2)
        mode = max(dist, key=lambda x: x["p"])
        last_px = {"price": None}
        items.append({
            "date": str(fomc_date)[:10],
            "cut": cut, "hold": hold, "hike": hike,
            "mode_bp": mode["bp"], "mode_range": mode["range"], "mode_p": mode["p"],
            "dist": dist,
        })

    settlements = live_settlements()
    price_date = next((v["settle_date"] for v in settlements.values() if v.get("settle_date")), None)
    front = settlements.get(symbols[1] if len(symbols) > 1 else "", {})
    implied = round(100 - front["price"], 3) if front.get("price") else None

    doc = {
        "meta": {
            "generated_at": f"{datetime.now():%Y-%m-%d %H:%M}",
            "asof": watch.strftime("%Y-%m-%d"),
            "price_date": price_date,
            "num_meetings": len(items),
            "current_range": [lower, upper],
            "front_implied_rate": implied,
            "source": "pyfedwatch（CME FedWatch 方法论）+ CNBC 30天联邦基金期货结算价",
            "note": ("概率是相对当前目标区间的【累计】变动，与「单场会议决策」不可逐行比较。"
                     "CME 官网对本站出口 IP 返回 403，合约价格改取 CNBC 的 CBOT 同类合约。"),
            "failed_contracts": failed,
        },
        "items": items,
    }

    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    with open(OUT_JS, "w", encoding="utf-8") as f:
        f.write("window.FEDWATCH_DATA=")
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    print(f"\n=== 完成 ===  {len(items)} 场会议，价格日 {price_date}")
    for it in items:
        print(f"  {it['date']}  降息 {it['cut']:5.1f}%  不变 {it['hold']:5.1f}%  "
              f"加息 {it['hike']:5.1f}%  众数 {it['mode_range']} ({it['mode_p']:.1f}%)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
