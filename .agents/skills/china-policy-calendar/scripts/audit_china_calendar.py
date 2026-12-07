#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计中国政策会议日历：来源链接可用性 + 本年窗口自洽性。

用法（在仓库根目录）：
    python3 .agents/skills/china-policy-calendar/scripts/audit_china_calendar.py
    python3 .agents/skills/china-policy-calendar/scripts/audit_china_calendar.py --no-net

退出码：0 全部通过 / 1 有链接失败 / 2 规则本身不自洽
"""
import argparse
import os
import sys
from datetime import date

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts"))

import fetch_fomc as F  # noqa: E402

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/122.0 Safari/537.36")

# 各会议在页面上"必然出现"的关键词之一，用于区分"真栏目"和"首页"
KEYWORDS = {
    "全国两会": ["全国人大", "人民代表大会", "两会"],
    "博鳌亚洲论坛": ["博鳌"],
    "陆家嘴论坛": ["陆家嘴"],
    "中国国际进口博览会": ["进口博览", "进博会"],
    "中央经济工作会议": ["经济工作会议"],
    "中央农村工作会议": ["农村工作"],
    "全国财政工作会议": ["财政工作"],
    "中央全会（三中／四中全会）": ["全体会议", "中央委员会"],
    "中央金融工作会议": ["金融工作"],
    "中央城市工作会议": ["城市工作"],
    "一带一路国际合作高峰论坛": ["一带一路"],
    "民营企业座谈会": ["民营企业"],
}
DEFAULT_KW = ["政治局", "会议"]


def kw_for(name):
    for k, v in KEYWORDS.items():
        if k in name or name in k:
            return v
    return DEFAULT_KW


def fetch_text(url, timeout=25):
    import requests
    r = requests.get(url, headers={"User-Agent": UA}, timeout=timeout, allow_redirects=True)
    body = r.content
    for enc in ("utf-8", "gb18030"):
        try:
            return r.status_code, body.decode(enc)
        except UnicodeDecodeError:
            continue
    return r.status_code, body.decode("utf-8", errors="ignore")


def check_url(label, name, url):
    """返回 (ok, 说明)。"""
    try:
        code, text = fetch_text(url)
    except Exception as e:
        return False, f"请求失败 {type(e).__name__}: {str(e)[:60]}"
    if code != 200:
        return False, f"HTTP {code}"
    if len(text) < 1500:
        return False, f"正文过短({len(text)} 字符)，疑似空页/跳转"
    hits = [k for k in kw_for(name) if k in text]
    if not hits:
        return False, f"未命中关键词 {kw_for(name)} —— 可能是首页或已改版"
    return True, f"200，命中「{hits[0]}」"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-net", action="store_true", help="只做规则自洽检查，不发请求")
    args = ap.parse_args()

    year = date.today().year
    events = F.build_china_events([year - 1, year, year + 1])
    cur = [e for e in events if e["start"].startswith(str(year))]

    print(f"=== 中国政策会议日历审计 · {date.today()} ===")
    print(f"\n【本年 {year}】共 {len(cur)} 场\n")
    print(f"  {'会议':<24}{'窗口':<22}{'起':<12}{'止':<12}{'exact'}")
    for e in cur:
        if e["name"] == "LPR 报价":
            continue
        print(f"  {e['name']:<24}{e['label']:<22}{e['start']:<12}{e['end']:<12}"
              f"{'是' if e['exact'] else ''}")
    lpr = [e for e in cur if e["name"] == "LPR 报价"]
    if lpr:
        print(f"  {'LPR 报价':<24}{'每月 20 日（顺延）':<22}{len(lpr)} 次")

    bad_rule = []
    for e in cur:
        if e["exact"]:
            continue
        if e["start"] > e["end"]:
            bad_rule.append(f"{e['name']} {e['label']}: start > end")

    rows, seen = [], set()
    for r in F.CHINA_RULES:
        src = r["src"]
        if src[1] in seen:
            continue
        seen.add(src[1])
        rows.append((r["name"], src))
    for r in F.CHINA_IRREGULAR:
        src = r["src"]
        if src[1] in seen:
            continue
        seen.add(src[1])
        rows.append((r["name"], src))

    print(f"\n【来源链接】{len(rows)} 个唯一 URL")
    if args.no_net:
        for name, (label, url) in rows:
            print(f"  ○ {label:<34} {url}")
        ok_all = True
    else:
        ok_all = True
        for name, (label, url) in rows:
            ok, msg = check_url(label, name, url)
            ok_all = ok_all and ok
            print(f"  {'✓' if ok else '✗'} {label:<34} {msg}")
            if not ok:
                print(f"      {url}")

    print("\n=== 结论 ===")
    if bad_rule:
        print("规则不自洽：")
        for b in bad_rule:
            print("  -", b)
        return 2
    if not ok_all:
        print("有来源链接不可用 —— 修好再发布（见 SKILL.md「修链接」）。")
        return 1
    print("全部通过。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
