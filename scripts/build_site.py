#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 site/ 与 data/ 组装成可直接上传的纯静态目录 dist/。

源 → 产物 的映射只有三组：
    site/<页面>.html      → dist/<页面>.html
    site/assets/<资源>    → dist/assets/<资源>
    data/<数据>           → dist/data/<数据>

用法（在仓库根目录）：python3 scripts/build_site.py
"""
import os
import re
import shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
DATA = os.path.join(ROOT, "data")
DIST = os.path.join(ROOT, "dist")

PAGES = ["index.html", "method.html", "basis.html", "crowding.html",
         "fomc.html", "econ.html", "hk.html", "options.html", "scenarios.html"]

ASSETS = [
    "style.css", "app.js", "realtime.js", "deriv.js", "fomc.js", "econ.js", "hk.js", "options.js", "margin_ashare.js",
    "scenarios.js",
    "favicon.svg", "preview.png",
    "vendor/echarts.min.js", "vendor/plotly-basic.min.js", "vendor/plotly-cartesian.min.js",
]

# 必须有，缺了就是数据管道没跑
DATA_REQUIRED = ["dashboard_data.js", "etf_latest.csv", "daily.csv",
                 "basis.csv", "crowding.csv", "hk.csv"]

# 由 run_update.py 逐步生成；首次构建时可能还不存在
DATA_OPTIONAL = ["status.js", "deriv_data.js", "fomc_data.js",
                 "econ_data.js", "hk_data.js", "intraday_data.js", "options_data.js", "margin_ashare_data.js"]

ASSET_RE = re.compile(r'((?:src|href)=")((?:assets|data)/[^"?]+\.(?:js|css))(")')


def _copies():
    """(源绝对路径, dist 内相对路径) 列表。"""
    out = [(os.path.join(SITE, p), p) for p in PAGES]
    out += [(os.path.join(SITE, "assets", a), "assets/" + a) for a in ASSETS]
    out += [(os.path.join(DATA, d), "data/" + d) for d in DATA_REQUIRED]
    out += [(os.path.join(DATA, d), "data/" + d) for d in DATA_OPTIONAL]
    return out


def _version_assets():
    """给 dist 里的 js/css 加 ?v=<mtime>，绕开 GitHub Pages 固定 10 分钟缓存。

    按文件单独取版本号：改动的文件 URL 变化，未改的（如 echarts 1MB）继续命中缓存。
    copy2 保留了源文件 mtime，所以直接 stat dist 里的副本即可。
    """
    def repl(m):
        rel = m.group(2)
        path = os.path.join(DIST, rel)
        v = int(os.path.getmtime(path)) if os.path.exists(path) else 0
        return f"{m.group(1)}{rel}?v={v}{m.group(3)}"

    total = 0
    for name in PAGES:
        path = os.path.join(DIST, name)
        if not os.path.exists(path):
            continue
        with open(path, encoding="utf-8") as f:
            html = f.read()
        html, n = ASSET_RE.subn(repl, html)
        with open(path, "w", encoding="utf-8") as f:
            f.write(html)
        total += n
    print(f"  versioned {total} assets")


HEADERS = """/*
  Cache-Control: no-cache, must-revalidate
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
"""


def main():
    if os.path.exists(DIST):
        shutil.rmtree(DIST)
    copied = 0
    missing = []
    for src, rel in _copies():
        if not os.path.exists(src):
            if rel.startswith("data/"):
                missing.append(rel)     # OPTIONAL 里的，跳过
                continue
            raise FileNotFoundError(f"缺少构建输入：{src}")
        target = os.path.join(DIST, rel)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        shutil.copy2(src, target)
        copied += 1
    _version_assets()
    with open(os.path.join(DIST, "_headers"), "w", encoding="utf-8") as f:
        f.write(HEADERS)
    print(f"built {DIST}")
    total = sum(os.path.getsize(os.path.join(dp, f))
                for dp, _, fs in os.walk(DIST) for f in fs)
    print(f"files: {copied}  size: {total / 1024 / 1024:.2f} MB")
    if missing:
        print(f"  （跳过尚未生成：{', '.join(missing)}）")


if __name__ == "__main__":
    main()
