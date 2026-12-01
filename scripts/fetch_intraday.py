#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""盘中成交额基准 → data/intraday_data.js / data/intraday_data.json

为什么需要这个文件
------------------
ETF 份额只有每日盘后的申赎清单才有，**不存在实时的净申购数据**。
但盘中可以做代理：核心池 ETF 相对大盘的「超额放量」与当日净申购高度相关
（2026-09~11 的 29 个交易日，14:30 时点 r = +0.62，见 method.html）。

问题在于「放量」必须跟**同一时刻**的常态比 —— 成交额是 U 型分布，
上午 10 点的累计额天然低于全天，直接除全日成交额会永远显示「缩量」。
所以这里把 8 个 30 分钟检查点的**累计成交额均值**存下来，页面按当前时钟线性插值。

窗口取 10 日而非 20 日：2026-11 的 19 个可比样本里，10 日基准与当日净申购的
相关是 +0.63，20 日是 +0.45；成交额本身在放大，长窗口的均值反应太慢。
（n=19、r 的标准误约 0.15，10 与 20 的差别还够不上统计显著，只是 10 日至少不差且适应更快。）

数据源：腾讯 30 分钟 K 线 ifzq.gtimg.cn/appstock/app/kline/mkline
  单次最多 320 根（40 个交易日），够做 10 日均值。
  字段：[5] 成交量(手)  [2] 收盘价 —— 成交额 = 手 × 100 × 价格，
  已用 data/daily.csv 的核心池成交额交叉校验（偏差 < 1%）。

    python3 fetch_intraday.py
"""
import json
import os
import statistics as st
import sys
import time
from collections import defaultdict

import requests

import config

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
OUT_JSON = os.path.join(DATA, "intraday_data.json")
OUT_JS = os.path.join(DATA, "intraday_data.js")

API = "https://ifzq.gtimg.cn/appstock/app/kline/mkline"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
HEADERS = {"User-Agent": UA, "Referer": "https://gu.qq.com"}

CKPT = ["10:00", "10:30", "11:00", "11:30", "13:30", "14:00", "14:30", "15:00"]
BASELINE_DAYS = 10
INDEX = "sh000300"


def sym(code, ex):
    return ("sh" if ex == "SH" else "sz") + code


def fetch_m30(s, retries=3):
    """返回该标的的 30 分钟 K 线列表；失败返回 []。"""
    url = f"{API}?param={s},m30,,{BASELINE_DAYS * 8 + 16}"
    for i in range(retries):
        try:
            r = requests.get(url, headers=HEADERS, timeout=25)
            node = (r.json().get("data") or {}).get(s) or {}
            bars = node.get("m30") or []
            if bars:
                return bars
        except Exception as e:                       # noqa: BLE001
            if i == retries - 1:
                print(f"  ! {s}: {e}")
        time.sleep(1.2 * (i + 1))
    return []


def curves(bars, value):
    """{日期: [8 个检查点的累计值]}，只保留 8 根齐全的日子。"""
    per_day = defaultdict(dict)
    for b in bars:
        t = b[0]                                   # YYYYMMDDHHMM
        per_day[f"{t[:4]}-{t[4:6]}-{t[6:8]}"][f"{t[8:10]}:{t[10:12]}"] = value(b)
    out = {}
    for d, by_time in per_day.items():
        if len(by_time) < 8:
            continue                               # 半天 / 停牌，不能进基准
        acc, run = [], 0.0
        for c in CKPT:
            if c not in by_time:
                break
            run += by_time[c]
            acc.append(run)
        if len(acc) == 8:
            out[d] = acc
    return out


def amount_yi(b):
    """成交额（亿元）：成交量(手) × 100 份/手 × 收盘价。已对 daily.csv 校验。"""
    return float(b[5]) * 100 * float(b[2]) / 1e8


def main():
    targets = [(sym(e["code"], e["ex"]), e["code"]) for e in config.CORE]
    targets.append((INDEX, None))

    etf_curves, idx_curves = {}, {}
    for s, code in targets:
        bars = fetch_m30(s)
        if not bars:
            print(f"  - {s}: 无数据，跳过")
            continue
        if code is None:
            idx_curves[s] = curves(bars, lambda b: float(b[5]))
        else:
            etf_curves[code] = curves(bars, amount_yi)
        print(f"  + {s:<10} {len(bars):>3} 根 → {len(list((idx_curves if code is None else etf_curves).get(code or s, {})))} 个完整交易日")
        time.sleep(0.5)

    if not etf_curves:
        print("没有取到任何 ETF 数据，放弃更新（保留上一版基准）")
        return 1

    avail = sorted(set.intersection(*[set(v) for v in etf_curves.values()]))
    days = avail[-BASELINE_DAYS:]
    if len(days) < 10:
        print(f"完整交易日只有 {len(days)} 天，基准不稳定，放弃更新")
        return 1
    print(f"\n基准窗口：{days[0]} ~ {days[-1]}（{len(days)} 个交易日）")

    pool = [st.mean(sum(etf_curves[c][d][i] for c in etf_curves) for d in days)
            for i in range(8)]
    by_code = {c: [round(st.mean(etf_curves[c][d][i] for d in days), 3) for i in range(8)]
               for c in etf_curves}

    idx_sym = next(iter(idx_curves), None)
    index_base = None
    if idx_sym:
        idays = [d for d in days if d in idx_curves[idx_sym]]
        if len(idays) >= 10:
            index_base = [round(st.mean(idx_curves[idx_sym][d][i] for d in idays), 1)
                          for i in range(8)]

    payload = {
        "asof": days[-1],
        "n_days": len(days),
        "ckpt": CKPT,
        "pool": [round(v, 2) for v in pool],
        "pool_full": round(pool[-1], 2),
        "index": index_base,
        "by_code": by_code,
    }

    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    with open(OUT_JS, "w", encoding="utf-8") as f:
        f.write("window.INTRADAY_BASE=")
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    print(f"核心池 {BASELINE_DAYS} 日均全日成交额 {payload['pool_full']:.0f} 亿")
    # 备注：窗口里会有几天把 80%~97% 的成交额砸在最后 30 分钟（典型的尾盘大额承接），
    # 均值基准因此被抬高、收盘后的读数偏保守。曾对比过中位数基准，14:30 相关系数
    # 只从 +0.62 升到 +0.66 但分档不再单调，所以保留均值，与 method.html 的校准表一致。
    print("  " + "  ".join(f"{c} {v:.1f}" for c, v in zip(CKPT, pool)))
    if index_base:
        print("沪深300 基准（万手） " + "  ".join(f"{v:.0f}" for v in index_base))
    print(f"→ {os.path.relpath(OUT_JS, ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
