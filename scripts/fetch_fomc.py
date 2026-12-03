#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""抓取 FOMC 会议日历与联邦基金目标利率，生成 data/fomc_data.js。

数据源：
- https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm  会议日程 + 纪要日期
- https://www.federalreserve.gov/monetarypolicy/openmarket.htm      目标利率变动表
- 腾讯 ifzq 港股日线        恒生指数 / 恒生科技指数（Tushare index_global 只有 HSI 且 2024 年起）
- Tushare shibor_lpr        1 年期 LPR，用于「中国利率变动」对照列

决议后市场反应的事件研究在这里算完再落盘，前端只负责渲染：
Python 侧能直接读 data/daily.csv，比在浏览器里拼 DASHBOARD_DATA 更好维护。

抓取失败时保留旧数据，不影响主看板发布。
    python3 fetch_fomc.py
"""
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta

import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
RAW = os.path.join(DATA, "raw")
OUT_JSON = os.path.join(DATA, "fomc_data.json")
OUT_JS = os.path.join(DATA, "fomc_data.js")

CAL_URL = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
RATE_URL = "https://www.federalreserve.gov/monetarypolicy/openmarket.htm"
BASE = "https://www.federalreserve.gov"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")

MONTHS = {m: i for i, m in enumerate(
    ["January", "February", "March", "April", "May", "June",
     "July", "August", "September", "October", "November", "December"], 1)}
ABBR = {k[:3]: v for k, v in MONTHS.items()}


def _get(url):
    r = requests.get(url, headers={"User-Agent": UA}, timeout=30)
    r.raise_for_status()
    return r.text


def parse_calendar(html):
    """返回会议列表。跨月会议（如 Apr/May 30-1）单独处理。"""
    out = []
    blocks = re.split(r'<a id="\d+">(\d{4}) FOMC Meetings</a>', html)
    for k in range(1, len(blocks), 2):
        year = int(blocks[k])
        body = blocks[k + 1]
        # 截断到下一个年份面板之前
        nxt = body.find("panel panel-default")
        if nxt > 0:
            body = body[:nxt]
        toks = re.findall(
            r'fomc-meeting__month[^>]*>\s*<strong>([^<]+)</strong>'
            r'|fomc-meeting__date[^>]*>\s*([^<]+?)\s*<', body)
        month = None
        for m, d in toks:
            if m:
                month = m.strip()
                continue
            if not month or not d:
                continue
            raw = d.strip()
            sep = "*" in raw
            raw = raw.replace("*", "").strip()
            nums = re.findall(r"\d+", raw)
            if not nums:
                continue
            if "/" in month:
                m1, m2 = [ABBR[x.strip()[:3]] for x in month.split("/")]
            else:
                m1 = m2 = MONTHS.get(month, 0)
            if not m1:
                continue
            start_day = int(nums[0])
            end_day = int(nums[-1])
            out.append({
                "year": year,
                "sep": sep,
                "start": f"{year:04d}-{m1:02d}-{start_day:02d}",
                "end": f"{year:04d}-{m2:02d}-{end_day:02d}",
            })
            month = None
        # 补 statement 链接与纪要发布日期
        for it in out:
            if it["year"] != year or "statement" in it:
                continue
            ymd = it["end"].replace("-", "")
            it["statement"] = f"{BASE}/newsevents/pressreleases/monetary{ymd}a.htm"
            it["presser"] = f"{BASE}/monetarypolicy/fomcpresconf{ymd}.htm"
            mrel = re.search(
                rf'fomcminutes{ymd}\.htm.*?\(Released ([A-Z][a-z]+) (\d{{1,2}}), (\d{{4}})\)',
                body, re.S)
            it["minutes_release"] = (
                f"{mrel.group(3)}-{MONTHS[mrel.group(1)]:02d}-{int(mrel.group(2)):02d}"
                if mrel else None)
    out.sort(key=lambda x: x["start"])
    return out


def parse_rates(html):
    """目标利率变动表：Date / Increase / Decrease / Level。"""
    rows = []
    blocks = re.split(r'<h4>(\d{4})</h4>', html)
    prev_year = None
    # 第一段（2026 表格可能出现在 <h4>2025</h4> 之前）
    for k in range(0, len(blocks)):
        if k % 2 == 0:
            body = blocks[k]
            year = prev_year
        else:
            year = int(blocks[k])
            prev_year = year
            body = blocks[k + 1] if k + 1 < len(blocks) else ""
        for m in re.finditer(
                r'<td class="bold stub"[^>]*>\s*([A-Z][a-z]+) (\d{1,2})\s*</td>\s*'
                r'<td class="stub"[^>]*>\s*([\d.]+)\s*</td>\s*'
                r'<td class="stub"[^>]*>\s*([\d.]+)\s*</td>\s*'
                r'<td class="stub"[^>]*>\s*([\d.\-–]+)\s*</td>', body):
            mon, day, inc, dec, level = m.groups()
            if mon not in MONTHS or not year:
                continue
            # 老表格用 "..." 表示该列不适用（而非 0）
            def _num(x):
                try:
                    return float(x)
                except (TypeError, ValueError):
                    return 0.0
            inc_f, dec_f = _num(inc), _num(dec)
            rows.append({
                "date": f"{year:04d}-{MONTHS[mon]:02d}-{int(day):02d}",
                "change": round(inc_f - dec_f, 2),
                "level": level.replace("–", "-"),
            })
    seen, uniq = set(), []
    for r in sorted(rows, key=lambda x: x["date"]):
        if r["date"] in seen:
            continue
        seen.add(r["date"])
        uniq.append(r)
    return uniq


# -------------------------------------------------...... 港股指数与 LPR
# ---------------------------------------------------------------- 中国政策日历
# 中国的重要会议多数是「惯例时间」而非年初公布日期，所以这里区分两档：
#   fixed=True  —— 日期基本写死（两会 3/5、进博会 11/5、LPR 每月 20 日）
#   fixed=False —— 按月惯例给一个窗口，标「预计」，具体日期需提前数日确认
CHINA_RULES = [
    ("全国两会", 3, 5, 7, "定调", 5, True,
     "政府工作报告：GDP 目标、赤字率、专项债额度、货币政策基调；部委发布会密集",
     "固定 3 月 5 日开幕，会期约 7~10 天"),
    ("博鳌亚洲论坛", 3, 26, 4, "对外", 2, False,
     "亚洲一体化与开放表态，常伴随外资预期变化", "历年 3 月底，日期每年公布"),
    ("政治局会议（分析经济）", 4, 28, 3, "定调", 4, False,
     "一季度经济定调，判断政策是否需要加码", "历年 4 月底，通常与政治局集体学习同周"),
    ("陆家嘴论坛", 6, 18, 2, "监管", 3, False,
     "央行／金融监管总局／证监会高层同台，常有金融开放与监管口径的增量信息",
     "历年 6 月中，上海"),
    ("政治局会议（分析经济）", 7, 30, 2, "定调", 4, False,
     "年中定调，部署下半年；对地产、地方债的表述变化最受关注", "历年 7 月底"),
    ("中国国际进口博览会", 11, 5, 6, "对外", 2, True,
     "对外开放与采购承诺，领导人讲话常涉关税与准入", "固定 11/5~11/10，上海"),
    ("政治局会议（分析经济）", 12, 8, 3, "定调", 4, False,
     "为中央经济工作会议定调，可提前判断次年政策力度", "历年 12 月上中旬"),
    ("中央经济工作会议", 12, 11, 2, "定调", 5, False,
     "一年中权重最高的经济会议：次年财政赤字、货币取向、重点任务排序",
     "历年 12 月中，具体日期提前数日公布"),
    ("中央农村工作会议", 12, 20, 3, "产业", 2, False,
     "三农部署，通常紧随中央一号文件起草", "历年 12 月下旬"),
    ("全国财政工作会议", 12, 22, 3, "定调", 3, False,
     "次年财政支出强度、专项债与化债安排的具体落地", "历年 12 月下旬"),
]

# 会议本身不定期，只有「上次开过」是事实
CHINA_IRREGULAR = [
    {"name": "中央全会（三中／四中全会）", "last": "2025-10-20", "cycle": "约每年 1 次，不定期",
     "what": "三中全会定改革、四中全会定五年规划建议；会议前后的政策预期往往比会议本身更能驱动市场"},
    {"name": "中央金融工作会议", "last": "2023-10-30", "cycle": "约五年一次",
     "what": "金融监管顶层设计（2023 年提出「金融强国」），下次预计 2028 年前后"},
    {"name": "中央城市工作会议", "last": "2025-07-14", "cycle": "约十年一次",
     "what": "城市更新与房地产长效机制，2025 年为时隔十年重启"},
    {"name": "一带一路国际合作高峰论坛", "last": "2023-10-17", "cycle": "约两年一次（不固定）",
     "what": "对外投资与基建订单，相关板块的事件驱动"},
    {"name": "民营企业座谈会", "last": "2025-02-17", "cycle": "不定期",
     "what": "民企定心丸，历史上多次成为风险偏好转折点"},
]


def build_china_events(years):
    """按规则生成两会、政治局会议、经济工作会议等；LPR 单独展开。"""
    out = []
    for y in years:
        for (name, m, d, dur, typ, weight, fixed, what, note) in CHINA_RULES:
            try:
                start = date(y, m, d)
            except ValueError:
                continue
            end = start + timedelta(days=dur - 1)
            out.append({
                "name": name, "start": start.isoformat(), "end": end.isoformat(),
                "type": typ, "weight": weight, "fixed": fixed,
                "what": what, "note": note,
            })
        # LPR：每月 20 日报价，遇周末顺延到下一个工作日
        for m in range(1, 13):
            try:
                d0 = date(y, m, 20)
            except ValueError:
                continue
            while d0.weekday() >= 5:
                d0 += timedelta(days=1)
            out.append({
                "name": "LPR 报价", "start": d0.isoformat(), "end": d0.isoformat(),
                "type": "货币", "weight": 1, "fixed": True,
                "what": "1 年期与 5 年期 LPR；降息节奏的直接读数",
                "note": "每月 20 日，遇节假日顺延",
            })
    out.sort(key=lambda x: x["start"])
    return out


def main():
    old = {}
    if os.path.exists(OUT_JSON):
        try:
            old = json.load(open(OUT_JSON, encoding="utf-8"))
        except Exception:
            old = {}

    try:
        cal_html = _get(CAL_URL)
        meetings = parse_calendar(cal_html)
        print(f"会议 {len(meetings)} 场：{meetings[0]['start']} ~ {meetings[-1]['end']}")
    except Exception as e:
        print(f"会议日历抓取失败（保留旧数据）：{str(e)[:120]}")
        meetings = old.get("meetings") or []

    try:
        rate_html = _get(RATE_URL)
        rates = parse_rates(rate_html)
        print(f"利率变动 {len(rates)} 条，最新 {rates[-1] if rates else '—'}")
    except Exception as e:
        print(f"利率表抓取失败（保留旧数据）：{str(e)[:120]}")
        rates = old.get("rates") or []

    if not meetings and not rates:
        print("没有任何数据，退出")
        return 1

    today = date.today().isoformat()
    past = [m for m in meetings if m["end"] < today]
    future = [m for m in meetings if m["end"] >= today]
    for m in meetings:
        m["decision"] = m["end"]

    current = None
    if rates:
        last = rates[-1]
        lo, hi = (last["level"].split("-") + [last["level"]])[:2]
        current = {"level": last["level"], "lower": float(lo), "upper": float(hi), "asof": last["date"]}

    # 事件研究与利率序列两节已从页面移除，不再计算（省掉港股与 LPR 的抓取）
    china_events = build_china_events([date.today().year - 1, date.today().year,
                                       date.today().year + 1])
    print(f"中国政策事件 {len(china_events)} 条，"
          f"{china_events[0]['start']} ~ {china_events[-1]['start']}")

    doc = {
        "meta": {
            "generated_at": f"{datetime.now():%Y-%m-%d %H:%M}",
            "source": "Federal Reserve (federalreserve.gov)",
            "china_source": "公开日历与惯例时间（两会 3/5、进博会 11/5 为固定；其余为惯例窗口）",
            "asof": today,
            "next": future[0]["end"] if future else None,
            "days_to_next": (datetime.strptime(future[0]["end"], "%Y-%m-%d").date()
                             - date.today()).days if future else None,
            "past_count": len(past),
            "future_count": len(future),
        },
        "meetings": meetings,
        "rates": rates,
        "current": current,
        "china": {"events": china_events, "irregular": CHINA_IRREGULAR},
    }

    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
    with open(OUT_JS, "w", encoding="utf-8") as f:
        f.write("window.FOMC_DATA=")
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    print(f"\n=== 完成 ===")
    print(f"下次会议 {doc['meta']['next']}（{doc['meta']['days_to_next']} 天后），"
          f"已开 {len(past)} 场 / 待开 {len(future)} 场")
    if current:
        print(f"当前目标区间 {current['level']}%（{current['asof']} 起）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
