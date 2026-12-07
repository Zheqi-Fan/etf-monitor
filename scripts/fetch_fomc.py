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
# 市场隐含加息/降息概率。CME FedWatch 对本项目出口 IP 全站封禁（403 + scraping 提示），
# 改用 CFTC 监管的 Kalshi 同类事件合约；每场会议 5 个互斥档，中间价归一化。
KALSHI_URL = "https://api.elections.kalshi.com/trade-api/v2/markets"
KALSHI_SERIES = "KXFEDDECISION"
FW_BUCKETS = ("C26", "C25", "H0", "H25", "H26")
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
# 中国多数会议没有年初就公布的准确日期，只有惯例窗口。所以这里按「旬」给区间：
#   上旬 1-10 / 中旬 11-20 / 下旬 21-月末
# 宁可模糊也不编造：exact=True 的只有两会（3/5 开幕）、进博会（11/5）、LPR（每月 20 日）。
from urllib.parse import quote

# 每个会议链到「该类通稿实际发布的地方」，必须是能落到具体会议/通稿的栏目，不能给网站首页
SRC_PBSC = ("人民网 · 二十届中央政治局会议（资料中心）",
            "https://cpc.people.com.cn/GB/64162/448478/index.html")
SRC_PLEN = ("人民网 · 中央委员会全体会议（资料中心）",
            "https://cpc.people.com.cn/GB/64162/448263/index.html")
SRC_NPC = ("中国人大网", "http://www.npc.gov.cn/npc/index.html")
SRC_PBC = ("人民银行 · 贷款市场报价利率(LPR)",
           "http://www.pbc.gov.cn/zhengcehuobisi/125207/125213/125440/3876551/index.html")
SRC_LJZ = ("陆家嘴论坛官网", "http://www.lujiazuiforum.org/")
SRC_BRF = ("“一带一路”国际合作高峰论坛官网", "http://www.beltandroadforum.org/")
# 没有逐场档案的会议，直接给「最近一次通稿全文」——正文里写明开会日期，点开即可核对
SRC_CENTRAL_ECON = ("中国政府网 · 2025 年通稿（12/10~11）",
                    "https://www.gov.cn/yaowen/liebiao/202512/content_7050963.htm")
SRC_RURAL_WORK = ("中国政府网 · 2025 年通稿（12/29~30）",
                  "https://www.gov.cn/yaowen/liebiao/202512/content_7053093.htm")
SRC_FISCAL_WORK = ("财政部 · 2025 年通稿（12/27~28）",
                   "https://www.mof.gov.cn/zhengwuxinxi/caizhengxinwen/202512/t20251228_3980545.htm")
SRC_FIN_WORK = ("人民网 · 2023 年通稿（10/30~31）",
                "https://cpc.people.com.cn/n1/2023/1101/c64094-40107631.html")
SRC_CITY_WORK = ("中国政府网 · 2025 年通稿（7/14~15）",
                 "https://www.gov.cn/yaowen/liebiao/202507/content_7032083.htm")
SRC_PRIVATE_SYMP = ("中国政府网 · 2025 年通稿（2/17）",
                    "https://www.gov.cn/yaowen/liebiao/202502/content_7004103.htm")
SRC_CIIE = ("中国国际进口博览会官网", "https://www.ciie.org/zbh/index.html")
SRC_BOAO = ("博鳌亚洲论坛官网", "http://www.boaoforum.org/")




# month / xun(1上 2中 3下) / dur（会期天数）/ exact（是否确切日期）
CHINA_RULES = [
    {"name": "全国两会", "m": 3, "day": 5, "dur": 7, "exact": True, "type": "定调", "weight": 5,
     "src": SRC_NPC,
     "what": "政府工作报告：GDP 目标、赤字率、专项债额度、货币政策基调；部委发布会密集",
     "note": "3 月 5 日开幕为固定安排，会期 7~10 天"},
    {"name": "博鳌亚洲论坛", "m": 3, "xun": (3, 3), "dur": 4, "exact": False, "type": "对外", "weight": 2,
     "src": SRC_BOAO,
     "what": "亚洲一体化与开放表态，常伴随外资预期变化",
     "note": "近年均在 3 月下旬（2024：3/26~29，2025：3/25~28）"},
    {"name": "政治局会议（分析经济）", "m": 4, "xun": (3, 3), "dur": 1, "exact": False, "type": "定调", "weight": 4,
     "src": SRC_PBSC,
     "what": "一季度经济定调，判断政策是否需要加码",
     "note": "近年均在 4 月下旬（2024：4/30，2025：4/25）"},
    {"name": "陆家嘴论坛", "m": 6, "xun": (2, 2), "dur": 2, "exact": False, "type": "监管", "weight": 3,
     "src": SRC_LJZ,
     "what": "央行／金融监管总局／证监会高层同台，常有金融开放与监管口径的增量信息",
     "note": "近年均在 6 月中下旬（2024：6/19~20，2025：6/18~19，2026：6/17~18）"},
    {"name": "政治局会议（分析经济）", "m": 7, "xun": (3, 3), "dur": 1, "exact": False, "type": "定调", "weight": 4,
     "src": SRC_PBSC,
     "what": "年中定调，部署下半年；对地产、地方债的表述变化最受关注",
     "note": "近年均在 7 月下旬（2024：7/30，2025：7/30）"},
    {"name": "中国国际进口博览会", "m": 11, "day": 5, "dur": 6, "exact": True, "type": "对外", "weight": 2,
     "src": SRC_CIIE,
     "what": "对外开放与采购承诺，领导人讲话常涉关税与准入",
     "note": "每年 11 月 5~10 日，上海，日期固定"},
    {"name": "政治局会议（分析经济）", "m": 12, "xun": (1, 1), "dur": 1, "exact": False, "type": "定调", "weight": 4,
     "src": SRC_PBSC,
     "what": "为中央经济工作会议定调，可提前判断次年政策力度",
     "note": "近年多在 12 月上旬（2024：12/9）"},
    {"name": "中央经济工作会议", "m": 12, "xun": (2, 2), "dur": 2, "exact": False, "type": "定调", "weight": 5,
     "src": SRC_CENTRAL_ECON,
     "what": "一年中权重最高的经济会议：次年财政赤字、货币取向、重点任务排序",
     "note": "近年多在 12 月中旬（2023：12/11~12，2024：12/11~12，2025：12/10~11）；2021 年曾在 12/8"},
    {"name": "中央农村工作会议", "m": 12, "xun": (2, 3), "dur": 2, "exact": False, "type": "产业", "weight": 2,
     "src": SRC_RURAL_WORK,
     "what": "三农部署，通常紧随中央一号文件起草",
     "note": "跨中下旬：2023：12/19~20，2024：12/17~18（中旬），2025：12/29~30（下旬）；这是四个十二月会议里唯一会漂的"},
    {"name": "全国财政工作会议", "m": 12, "xun": (3, 3), "dur": 2, "exact": False, "type": "定调", "weight": 3,
     "src": SRC_FISCAL_WORK,
     "what": "次年财政支出强度、专项债与化债安排的具体落地",
     "note": "近年均在 12 月下旬（2023：12/21~22，2024：12/23~24，2025：12/27~28）"},
]

CHINA_IRREGULAR = [
    {"name": "中央全会（三中／四中全会）", "last": "2025-10-20", "cycle": "约每年 1 次，不定期",
     "src": SRC_PLEN,
     "what": "三中全会定改革、四中全会定五年规划建议；会议前后的政策预期往往比会议本身更能驱动市场"},
    {"name": "中央金融工作会议", "last": "2023-10-30", "cycle": "约五年一次",
     "src": SRC_FIN_WORK,
     "what": "金融监管顶层设计（2023 年提出「金融强国」），下次预计 2028 年前后"},
    {"name": "中央城市工作会议", "last": "2025-07-14", "cycle": "约十年一次",
     "src": SRC_CITY_WORK,
     "what": "城市更新与房地产长效机制，2025 年为时隔十年重启"},
    {"name": "一带一路国际合作高峰论坛", "last": "2023-10-17", "cycle": "约两年一次（不固定）",
     "src": SRC_BRF,
     "what": "对外投资与基建订单，相关板块的事件驱动"},
    {"name": "民营企业座谈会", "last": "2025-02-17", "cycle": "不定期",
     "src": SRC_PRIVATE_SYMP,
     "what": "民企定心丸，历史上多次成为风险偏好转折点"},
]

XUN = {1: (1, 10), 2: (11, 20), 3: (21, 31)}
XUN_CN = {1: "上旬", 2: "中旬", 3: "下旬"}


def _month_end(y, m):
    import calendar
    return calendar.monthrange(y, m)[1]


def build_china_events(years):
    """按旬生成中国政策会议；LPR 按月展开。"""
    out = []
    for y in years:
        for r in CHINA_RULES:
            m = r["m"]
            if r["exact"]:
                start = date(y, m, r["day"])
                end = start + timedelta(days=r["dur"] - 1)
                label = f"{y}-{m:02d}-{start.day:02d}"
                xun_txt = XUN_CN.get((start.day - 1) // 10 + 1, "")
            else:
                a, b = r["xun"]
                d0 = XUN[a][0]
                d1 = min(XUN[b][1], _month_end(y, m))
                start, end = date(y, m, d0), date(y, m, d1)
                label = f"{y}-{m:02d} {XUN_CN[a]}" + ("" if a == b else f"~{XUN_CN[b]}")
                xun_txt = XUN_CN[a]
            out.append({
                "name": r["name"], "start": start.isoformat(), "end": end.isoformat(),
                "label": label, "xun": xun_txt, "exact": r["exact"],
                "type": r["type"], "weight": r["weight"],
                "what": r["what"], "note": r["note"],
                "src_name": r["src"][0], "src_url": r["src"][1],
            })
        # LPR：每月 20 日报价，遇周末顺延
        for m in range(1, 13):
            d0 = date(y, m, 20)
            while d0.weekday() >= 5:
                d0 += timedelta(days=1)
            out.append({
                "name": "LPR 报价", "start": d0.isoformat(), "end": d0.isoformat(),
                "label": f"{y}-{m:02d}-{d0.day:02d}", "xun": "", "exact": True,
                "type": "货币", "weight": 1,
                "what": "1 年期与 5 年期 LPR；降息节奏的直接读数",
                "note": "每月 20 日，遇节假日顺延",
                "src_name": SRC_PBC[0], "src_url": SRC_PBC[1],
            })
    out.sort(key=lambda x: x["start"])
    return out


def _px(m, *keys):
    """取价格：新接口是「美元」字符串，老接口是「分」整数，统一成 0~1。"""
    for k in keys:
        v = m.get(k)
        if v in (None, ""):
            continue
        try:
            f = float(v)
        except (TypeError, ValueError):
            continue
        return f / 100 if f > 1 else f
    return None


def fetch_implied(months=15):
    """市场隐含的「降息 / 不变 / 加息」概率，按会议逐场聚合。

    Kalshi KXFEDDECISION 每场会议有 5 个互斥合约（降息>25、降息25、不变、
    加息25、加息>25）。取中间价（无报价则用最近成交），再按 5 档之和归一化，
    所以三列加起来恒为 100%。
    """
    r = requests.get(KALSHI_URL, headers={"User-Agent": UA, "Accept": "application/json"},
                     params={"series_ticker": KALSHI_SERIES, "status": "open", "limit": 200},
                     timeout=30)
    r.raise_for_status()
    groups = {}
    for m in ((r.json() or {}).get("markets") or []):
        groups.setdefault(m.get("event_ticker") or "", []).append(m)

    today, out = date.today(), []
    for _, g in groups.items():
        mtg = (g[0].get("close_time") or "")[:10]
        try:
            d = datetime.strptime(mtg, "%Y-%m-%d").date()
        except ValueError:
            continue
        if d < today or (d - today).days > months * 31:
            continue
        bucket = {}
        for m in g:
            code = (m.get("ticker") or "").rsplit("-", 1)[-1]
            if code not in FW_BUCKETS:
                continue
            bid = _px(m, "yes_bid_dollars", "yes_bid")
            ask = _px(m, "yes_ask_dollars", "yes_ask")
            last = _px(m, "last_price_dollars", "last_price")
            if bid is not None and ask is not None and bid + ask > 0:
                bucket[code] = (bid + ask) / 2
            elif last is not None:
                bucket[code] = last
        if len(bucket) < 3:
            continue                       # 报价太稀，归一化没有意义
        tot = sum(bucket.values())
        if tot <= 0:
            continue
        n = {k: v / tot for k, v in bucket.items()}
        out.append({
            "date": mtg,
            "cut": round((n.get("C25", 0) + n.get("C26", 0)) * 100, 1),
            "hold": round(n.get("H0", 0) * 100, 1),
            "hike": round((n.get("H25", 0) + n.get("H26", 0)) * 100, 1),
            "raw": {k: round(v * 100, 1) for k, v in sorted(n.items())},
        })
    out.sort(key=lambda x: x["date"])
    print(f"隐含概率 {len(out)} 场" + (f"：{out[0]['date']} ~ {out[-1]['date']}" if out else ""))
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

    try:
        implied = fetch_implied()
    except Exception as e:
        print(f"隐含概率抓取失败（保留旧数据）：{str(e)[:100]}")
        implied = old.get("implied", {}).get("items") or []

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
        "implied": {
            "items": implied,
            "source": "Kalshi · Fed funds rate decision (KXFEDDECISION)",
            "note": "CME FedWatch 对本站出口 IP 封禁，改用 Kalshi 同类事件合约；中间价按 5 档归一化，三列合计 100%",
        },
        "china": {"events": china_events,
                  "irregular": [{**{k: v for k, v in x.items() if k != "src"},
                                 "src_name": x["src"][0], "src_url": x["src"][1]}
                                for x in CHINA_IRREGULAR]},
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
