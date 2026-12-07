#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""定时任务入口：带硬超时，避免自动化 session 因等待管道而挂起。

用法：python3 run_update.py
输出最后一行 RESULT 供自动化读取；完整日志写入 update.log。
"""
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import date, datetime, timedelta

import config

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
LOG = os.path.join(ROOT, "logs", "update.log")
TIMEOUT = 900


STAGE_TIMES = []


def _run(cmd, timeout, log, env=None):
    """执行命令并把输出写入日志；超时返回 None。同时记录每段的墙钟耗时。"""
    label = os.path.basename(cmd[1]).replace(".py", "") if len(cmd) > 1 else cmd[0]
    t = time.time()
    try:
        r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, timeout=timeout, env=env)
    except subprocess.TimeoutExpired:
        STAGE_TIMES.append((label, time.time() - t, "timeout"))
        log.write(f"TIMEOUT after {timeout}s: {' '.join(cmd)}\n")
        return None
    STAGE_TIMES.append((label, time.time() - t, "ok" if r.returncode == 0 else "failed"))
    if r.stdout:
        log.write(r.stdout)
    if r.stderr:
        log.write(r.stderr)
    return r


def _git_env():
    """push 用环境：优先 .env 的 GITHUB_TOKEN，未配置则回退 macOS 钥匙串。"""
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    token = config.GITHUB_TOKEN
    if not token:
        return env, None
    fd, path = tempfile.mkstemp(prefix="etf-askpass-", suffix=".sh")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write('#!/bin/sh\n'
                'case "$1" in\n'
                '  *sername*) printf "%s\\n" "$ETF_GIT_USER" ;;\n'
                '  *) printf "%s\\n" "$ETF_GIT_TOKEN" ;;\n'
                'esac\n')
    os.chmod(path, 0o700)
    env["ETF_GIT_USER"] = config.GITHUB_USER
    env["ETF_GIT_TOKEN"] = token
    env["GIT_ASKPASS"] = path
    env["SSH_ASKPASS"] = path
    return env, path


def publish(log):
    """重建 dist，并把 data/ 的改动提交推送到 GitHub，触发 Pages 自动部署。"""
    if not config.AUTO_PUBLISH:
        return "disabled"

    r = _run([sys.executable, "scripts/build_site.py"], 180, log)
    if r is None or r.returncode != 0:
        return "build_failed"

    _run(["git", "add", "-A", "data"], 120, log)
    staged = _run(["git", "diff", "--cached", "--quiet"], 60, log)
    if staged is not None and staged.returncode == 0:
        return "no_change"

    msg = f"data: auto update {time.strftime('%Y-%m-%d %H:%M')}"
    c = _run(["git", "commit", "-m", msg], 120, log)
    if c is None or c.returncode != 0:
        return "commit_failed"

    env, askpass = _git_env()
    results = []
    try:
        for remote in (config.PUBLISH_REMOTES or ["origin"]):
            p = _run(["git", "push", remote, config.PUBLISH_BRANCH], 300, log, env=env)
            if p is None:
                results.append(f"{remote}:timeout")
            elif p.returncode != 0:
                results.append(f"{remote}:failed")
            else:
                results.append(f"{remote}:ok")
    finally:
        if askpass and os.path.exists(askpass):
            os.remove(askpass)

    if all(r.endswith(":ok") for r in results):
        return "ok"
    # 只要有一个成功就算已发布，但把失败明细带出去
    if any(r.endswith(":ok") for r in results):
        return "ok(" + ",".join(results) + ")"
    return "push_failed(" + ",".join(results) + ")"


def _data_end():
    """当前数据文件覆盖到的最后交易日，用于失败时提示「信息更新到哪天」。"""
    try:
        src = open(os.path.join(ROOT, "data", "dashboard_data.js"), encoding="utf-8").read()
        return json.loads(src[len("window.DASHBOARD_DATA="):-2])["meta"]["end"]
    except Exception:
        return ""


def write_status(status, publish, detail="", elapsed=0, extra=None):
    """写入 data/status.json（完整记录）与 data/status.js（页面用，只含展示字段）。

    publish 在推送前未知，故不写入 status.js，避免页面拿到 pending 这类中间值。
    """
    payload = {
        "status": status,
        "at": time.strftime("%Y-%m-%d %H:%M"),
        "date": _data_end(),
        "publish": publish,
        "elapsed": round(elapsed),
    }
    if detail:
        payload["detail"] = detail[:500]
    if extra:
        payload.update(extra)
    with open(os.path.join(DATA, "status.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)

    page = {k: payload[k] for k in ("status", "at", "date", "detail") if k in payload}
    with open(os.path.join(DATA, "status.js"), "w", encoding="utf-8") as f:
        f.write("window.UPDATE_STATUS=")
        json.dump(page, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")
    return payload


def _js_data(name, var):
    """读 data/ 下 window.VAR={...}; 形式的生成文件，失败返回 None。"""
    path = os.path.join(ROOT, "data", name)
    if not os.path.exists(path):
        return None
    try:
        src = open(path, encoding="utf-8").read()
        i = src.index("window." + var + "=") + len("window." + var + "=")
        return json.loads(src[i:src.rindex(";")])
    except Exception:
        return None


def _mtime_stale(name, days):
    path = os.path.join(ROOT, "data", name)
    if not os.path.exists(path):
        return True
    return (time.time() - os.path.getmtime(path)) > days * 86400


def _lags_main(got):
    """子页数据截止日是否落后于主看板的最后交易日。

    只看 mtime 会漏刷新：手动补跑一次后 mtime 变新，次日定时任务就判成
    「新鲜」而跳过，页面于是停在上一个交易日。必须看数据内容本身。
    """
    end = _data_end()
    return bool(got) and bool(end) and got < end


def _hk_stale(days):
    """港股数据是否该刷新：内容落后于主看板，或文件超过 days 天没动。"""
    d = _js_data("hk_data.js", "HK_DATA")
    asof = ((d or {}).get("meta") or {}).get("asof")
    if not asof:
        return True
    return _lags_main(asof) or _mtime_stale("hk_data.js", days)


def _intraday_stale(days):
    """盘中放量基准每个交易日都要重算：asof 落后于主看板即刷新。"""
    d = _js_data("intraday_data.js", "INTRADAY_BASE")
    asof = (d or {}).get("asof")
    if not asof:
        return True
    return _lags_main(asof) or _mtime_stale("intraday_data.js", days)


def _fomc_stale(days):
    path = os.path.join(ROOT, "data", "fomc_data.json")
    if not os.path.exists(path):
        return True
    try:
        gen = (json.load(open(path, encoding="utf-8")).get("meta") or {}).get("generated_at")
        if not gen:
            return True
        age = (datetime.now() - datetime.strptime(gen, "%Y-%m-%d %H:%M")).days
        return age > days
    except Exception:
        return True


def _last_calendar_refresh():
    """事件日历上一次成功生成的时间（取 fomc_data.json 的 generated_at）。"""
    path = os.path.join(ROOT, "data", "fomc_data.json")
    if not os.path.exists(path):
        return None
    try:
        gen = (json.load(open(path, encoding="utf-8")).get("meta") or {}).get("generated_at")
        return datetime.strptime(gen, "%Y-%m-%d %H:%M") if gen else None
    except Exception:
        return None


def _event_calendar_due(today=None, last="auto", max_gap_days=9):
    """「事件日历」（FOMC + 中国政策会议 + FedWatch）是否该刷新。

    规则：只在周末刷新；周末没跑成就由周一补跑。
      · 今天周六/周日           → 刷新
      · 今天周一，且本周末没刷过 → 补跑（定时任务只排周一到周五，周末没有触发，
                                  所以正常情况下周一都会补上）
      · 距上次刷新超过 max_gap  → 兜底，防止长期漏更新
    其余工作日不动这部分 —— 会议日期一周之内不会变，每天重抓是两个多余请求。
    """
    today = today or date.today()
    if last == "auto":
        last = _last_calendar_refresh()
    # 本周末的起点（最近的周六，含今天）
    sat = today - timedelta(days=(today.weekday() - 5) % 7)
    if today.weekday() >= 5:            # 周六(5) / 周日(6)
        return True
    if today.weekday() == 0 and (last is None or last.date() < sat):
        return True                     # 周一补跑
    if last is None:
        return True
    return (today - last.date()).days > max_gap_days


def _deriv_stale(days):
    """衍生品数据是否超过 days 天未更新。"""
    path = os.path.join(ROOT, "data", "deriv_data.json")
    if not os.path.exists(path):
        return True
    try:
        d = json.load(open(path, encoding="utf-8"))
        end = (d.get("meta") or {}).get("end")
        if not end:
            return True
        age = (date.today() - datetime.strptime(end, "%Y-%m-%d").date()).days
        return age > days
    except Exception:
        return True


def main():
    t0 = time.time()
    status, detail, extra, rc = "ok", "", {}, 0

    with open(LOG, "a", encoding="utf-8") as log:
        log.write(f"\n===== {time.strftime('%Y-%m-%d %H:%M:%S')} =====\n")
        log.flush()

        r = _run([sys.executable, "scripts/fetch_data.py"], TIMEOUT, log)
        if r is None:
            status, detail, rc = "timeout", f"fetch_data 超时（{TIMEOUT}s）", 1
        elif r.returncode != 0:
            status, detail, rc = "failed", (r.stderr or r.stdout or "fetch failed")[-500:], 1

        if rc == 0:
            try:
                src = open(os.path.join(ROOT, "data", "dashboard_data.js"), encoding="utf-8").read()
                m = json.loads(src[len("window.DASHBOARD_DATA="):-2])["meta"]
                extra = {"verify": (m.get("verification") or {}).get("status", "?"),
                         "news": len(m.get("news") or [])}
            except Exception:
                pass

        # 衍生品子页（基差/拥挤度）数据量大且网关慢，只在数据陈旧超过 3 天时刷新；
        # 失败不影响主看板，页面自身会显示上一次的 as-of 日期。
        if rc == 0 and _deriv_stale(3):
            log.write("\n--- fetch_deriv ---\n")
            log.flush()
            rd = _run([sys.executable, "scripts/fetch_deriv.py"], 900, log)
            log.write(f"DERIV {'ok' if rd is not None and rd.returncode == 0 else 'failed'}\n")
            log.flush()
        elif rc == 0:
            log.write("DERIV skipped (fresh)\n")

        # 事件日历（FOMC + 中国政策会议 + FedWatch）：只在周末刷新，周末没跑成由周一补跑
        # 见 _event_calendar_due —— econ 页要引用 FOMC 决议日，所以这段放在 econ 前面
        cal_due = _event_calendar_due()
        if rc == 0 and cal_due:
            log.write("\n--- fetch_fomc ---\n")
            log.flush()
            rf = _run([sys.executable, "scripts/fetch_fomc.py"], 300, log)
            log.write(f"FOMC {'ok' if rf is not None and rf.returncode == 0 else 'failed'}\n")
            log.flush()

            # FedWatch 依赖上面刚更新的 FOMC 日期与当前目标区间，必须紧跟其后
            log.write("\n--- fetch_fedwatch ---\n")
            log.flush()
            rw = _run([sys.executable, "scripts/fetch_fedwatch.py"], 300, log)
            log.write(f"FEDWATCH {'ok' if rw is not None and rw.returncode == 0 else 'failed'}\n")
            log.flush()
        elif rc == 0:
            _last = _last_calendar_refresh()
            _when = f"{_last:%Y-%m-%d %H:%M}" if _last else "无记录"
            _gap = f"{(date.today() - _last.date()).days} 天前" if _last else "无记录"
            log.write(f"CALENDAR skipped（按周更规则：只在周末刷新、周一补跑；"
                      f"今天周{'一二三四五六日'[date.today().weekday()]}，上次刷新 {_gap} / {_when}）\n")
            log.flush()

        # 中国政策日历的来源链接会随门户改版静默失效（页面只是点不开，没有任何报错）。
        # 所以每次刷新都跑一遍只读审计：13 个 URL 是否 200 + 正文是否真的含该会议。
        # 只读、不写数据，失败也不阻断发布，但一定留痕到日志与 status.json。
        if rc == 0 and cal_due:
            log.write("\n--- china_policy_calendar_audit ---\n")
            log.flush()
            audit = _run([sys.executable,
                          ".agents/skills/china-policy-calendar/scripts/audit_china_calendar.py"], 180, log)
            ok = audit is not None and audit.returncode == 0
            log.write(f"CHINA_CAL_AUDIT {'ok' if ok else 'failed'}\n")
            extra["china_calendar_audit"] = "ok" if ok else "failed"
            log.flush()

        # 经济数据日历：周历每周变化，7 天内刷新一次即可
        if rc == 0 and _fomc_stale(7):
            log.write("\n--- fetch_econ ---\n")
            log.flush()
            re_ = _run([sys.executable, "scripts/fetch_econ.py"], 300, log)
            log.write(f"ECON {'ok' if re_ is not None and re_.returncode == 0 else 'failed'}\n")
            log.flush()

        # 全市场两融（融资净买入 / 余额 / 杠杆率 / 分行业）：日频
        # T+1 表，margin_detail 决定分行业能否出当天，失败不影响其他指标
        if rc == 0:
            log.write("\n--- fetch_margin_ashare ---\n")
            log.flush()
            rp = _run([sys.executable, "scripts/fetch_pledge.py"], 900, log)
            log.write(f"PLEDGE {'ok' if rp is not None and rp.returncode == 0 else 'failed'}\n")
            log.flush()
            rm = _run([sys.executable, "scripts/fetch_margin_ashare.py", "--mv-days", "0"], 600, log)
            log.write(f"MARGIN {'ok' if rm is not None and rm.returncode == 0 else 'failed'}\n")
            log.flush()

        # 港股与南向资金：日频，跟主数据一起刷
        if rc == 0 and _hk_stale(1):
            log.write("\n--- fetch_hk ---\n")
            log.flush()
            rh = _run([sys.executable, "scripts/fetch_hk.py"], 300, log)
            log.write(f"HK {'ok' if rh is not None and rh.returncode == 0 else 'failed'}\n")
            log.flush()

        # 盘中放量基准：20 日同时刻成交额均值，每个交易日都要重算
        if rc == 0 and _intraday_stale(1):
            log.write("\n--- fetch_intraday ---\n")
            log.flush()
            ri = _run([sys.executable, "scripts/fetch_intraday.py"], 420, log)
            log.write(f"INTRADAY {'ok' if ri is not None and ri.returncode == 0 else 'failed'}\n")
            log.flush()

        # 先把本次结果落盘，再构建发布：这样失败信息也能上线被人看到
        write_status(status, "pending", detail, time.time() - t0, extra)

        if config.NETLIFY_DEPLOY_HOOK:
            try:
                subprocess.run([sys.executable, "scripts/build_site.py"], cwd=ROOT, check=True,
                               capture_output=True, text=True, timeout=180)
                req = urllib.request.Request(config.NETLIFY_DEPLOY_HOOK, method="POST")
                urllib.request.urlopen(req, timeout=30).read()
                pub = "netlify"
            except Exception as e:
                log.write(f"NETLIFY failed: {str(e)[:200]}\n")
                pub = "netlify_failed"
        else:
            pub = publish(log)
        if STAGE_TIMES:
            total = sum(x[1] for x in STAGE_TIMES) or 1
            log.write("\n--- 各段耗时 ---\n")
            for name, sec, st in sorted(STAGE_TIMES, key=lambda x: -x[1]):
                log.write(f"{name:22s} {sec:7.1f}s  {sec / total * 100:5.1f}%  {st}\n")
            extra["stages"] = {n: round(s, 1) for n, s, _ in STAGE_TIMES}
            log.flush()

        log.write(f"\nPUBLISH {pub}\n")
        log.flush()

        write_status(status, pub, detail, time.time() - t0, extra)

        if rc != 0:
            log.write(f"\nSTATUS {status}: {detail[:300]}\n")
            print((detail or "fetch failed")[-1500:])
            print(f"RESULT status={status} date={_data_end()} publish={pub} "
                  f"elapsed={time.time()-t0:.0f}s")

    if rc != 0:
        return 1

    try:
        src = open(os.path.join(ROOT, "data", "dashboard_data.js"), encoding="utf-8").read()
        d = json.loads(src[len("window.DASHBOARD_DATA="):-2])
        x = d["latest"]
        ver = d["meta"].get("verification", {}).get("status", "?")
        news = len(d["meta"].get("news") or [])
        print(f"RESULT status=ok date={x['date']} flow={x['flow']} flow5={x['flow5']} "
              f"flow20={x['flow20']} coverage={x['coverage']} start={d['meta']['start']} "
              f"verify={ver} news={news} publish={pub} elapsed={time.time()-t0:.0f}s")
    except Exception as e:
        print(f"RESULT status=ok_but_parse_failed error={e} publish={pub}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
