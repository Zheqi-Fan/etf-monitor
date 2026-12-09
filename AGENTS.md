# 本仓库的工作规则

本文件是仓库级规则，改动代码或数据前先读这里。

## 1. 事件日历只在周末刷新

**范围**：`fomc.html` 这一页的全部数据 —— FOMC 会议日历、中国政策会议日历、
CME FedWatch 隐含概率、以及中国政策日历的来源链接审计。
对应脚本：`scripts/fetch_fomc.py`、`scripts/fetch_fedwatch.py`、
`.agents/skills/china-policy-calendar/scripts/audit_china_calendar.py`。

**规则**

| 今天 | 是否刷新事件日历 | 原因 |
|---|---|---|
| 周六 / 周日 | 是 | 周末是唯一刷新窗口 |
| **周一**，且本周末没刷过 | **是（补跑）** | 定时任务只排周一到周五，周末没有触发，所以周一是默认的补跑点 |
| 周一，但本周末已刷过 | 否 | 已经在本窗口内更新过 |
| 周二 ~ 周五 | 否 | 会议日期一周内不会变，每天重抓是纯浪费 |
| 任意一天，距上次刷新 > 9 天 | 是 | 兜底，防止长期漏更新 |

工作日更新数据时**不要动这部分**，日志里会写
`CALENDAR skipped（按周更规则：… 非周末且非周一补跑，上次刷新 …）`。

**实现位置**：`scripts/run_update.py` 的 `_event_calendar_due()`。
判定逻辑有单元测试覆盖（11 个场景：周末 / 周一补跑 / 周一已刷 / 周二至周五 / 兜底 / 首次）。
改这个函数时同步改测试。

**为什么不是「加一个周末的 launchd 定时」**：周末没有新的交易数据，
为了一张一周只变几次的日历去跑整条管线（含两融、ETF 份额、港股）不划算。
`deploy/com.stateflow.etfmonitor.plist` 保持只在周一到周五触发。

## 2. 事件日历的日期口径

中国政策会议日历的检索与维护流程见
[`.agents/skills/china-policy-calendar/SKILL.md`](.agents/skills/china-policy-calendar/SKILL.md)。
两条硬约束：

- **只收讨论经济的会议**。不讨论经济的一律不加，即使它年年开、即使某月因此空着。
- 所有「某月第几旬」的结论必须有来源可查，`note` 里写清年份与实际日期。

## 3. 改动前先验证

- 修改数据管线后，跑一次对拍：新输出与改动前逐字段一致，或差异可解释。
- 页面改动后用 `python3 scripts/build_site.py` 构建，并检查 `dist/` 产物。
- 涉及线上数据的提交，推送后确认 GitHub Actions 为 `success`，并抽查
  `https://zheqi-fan.github.io/etf-monitor/data/*.js` 是否已更新。

## 4. 项目必须放在 `~/Documents` 之外

macOS 把 `~/Documents`、`~/Desktop`、`~/Downloads` 列为 TCC 保护目录。
launchd 拉起的 `/bin/bash` 若没有「完全磁盘访问」授权，连 `cd` 进项目目录都会失败，
表现为定时任务每次秒退：

```
/bin/bash: .../launchd_run.sh: Operation not permitted
last exit code = 126
```

正确做法是把项目放在 `~/etf-monitor` 这类普通路径（`deploy/migrate-to-home.sh`
一条命令完成迁移 + 改 plist + 重载）。迁移后旧路径留一个软链，编辑器与历史引用不断。

排查顺序：`launchctl print gui/$(id -u)/com.stateflow.etfmonitor | grep 'last exit code'`
→ 126 就是权限，0 才算通。

**不要**通过给 `/bin/bash` 加完全磁盘访问来绕过 —— 那等于让所有 shell 脚本跳出 TCC。

## 5. 请求要"只补最新"，撞限流不许放大

**数据历史一律在本地 `data/raw/*.csv`，请求只补最近 15~20 天。**
新增抓取时必须遵守两条：

1. **已完结的时间段不重抓。** 往年数据不会再变（如南向 `ggt_<year>.csv`），
   缓存存在就直接读盘；只有"今年/最新"才发请求。
2. **429 之后禁止逐项回退。** 配额已满时把 1 次失败变成 N 次重试，是最伤网关的写法。
   `prefetch_batch` / `prefetch_index` 都返回 `"ratelimit"`，调用方据此直接用缓存，
   本轮放弃更新、等下一个时间窗（11:30 或次日）再补。

实测（网关饱和时）：`fetch_data` 从 887s 降到 117s，对网关的请求从 200+ 次降到 8 次。
`fetch_hk` 因为跳过 9 个往年缓存，168.9s → 45.7s。

已知唯一"全历史"的请求是 `trade_cal`（交易日历，约 3.4 千行），
已在 `fetch_margin_ashare` 里做进程内缓存，一轮只调一次。

## 6. ETF 份额「交易所优先」，交易所不可用才回退 Tushare

**份额数据源优先级（硬性）：**

1. **沪市 → 上交所** `query.sse.com.cn`（`COMMON_SSE_ZQPZ_ETFZL_XXPL_ETFGM_SEARCH_L`）
2. **深市 → 深交所** `szse.cn` `scsj_fund_jjgm`
3. 两者都拿不到 → **才**用 Tushare `etf_share_size`

只要交易所拿到了数据，**就不再为份额请求 Tushare**：
`build_raw` 先把沪市（上交所批量）和深市（深交所逐只）份额都取到手，再调
`prefetch_batch(..., with_share=False)` —— 只补 `fund_daily` 日线，整批从 2 次请求降到 1 次。
交易所任一侧取不全，才 `with_share=True` 走完整的 Tushare 预取。
上交所接口按交易日落盘，**一次请求返回当日全部 ETF**，所以补 N 天只要 N 次请求，
与标的数量无关；连续 3 个日期失败即判定接口不可用，整段回退 Tushare。

**三条实测依据（改动前必须复现这些对拍）：**

| 对拍项 | 结果 |
|---|---|
| 上交所份额 vs `etf_share_size` | 2026-12-01 / 12-04 / 12-07 三天 × 12 只，最大差 **0.0000 万份** |
| 深交所份额 vs `etf_share_size` | 近 65 个交易日 × 8 只，最大差 **0.01 万份**（舍入） |
| 新浪净值 vs `fund_nav` | 近 127 个交易日，偏离 **0.00 bp** |

**但交易所只能延长尾部，不能重写历史。** `load_series` 里份额与净值都是
「本地 Tushare 底稿管历史 + 交易所/新浪只取晚于底稿最后一天的行」：

- `szse_{code}.csv` 的旧历史与 Tushare **整体错开一个交易日**（`szse(D) == ts(D-1)`），
  2026 年才对齐；直接叠加会让累计净申购跳变 **107 亿**。
- 上交所历史缓存里的 `scale` 列是**亿元规模、不是份额**，用 `scale/nav` 反推份额
  误差 0.07%（最大 3.2%），不能进流量计算 —— `_read_sse_cache` 只保留 `shares_wan`。
- 新浪净值在**分红除权日**给的是除权后值（实测差 34~179 bp），会让当天
  `flow = Δ份额 × nav` 失真，所以历史净值也以 Tushare 底稿为准。

**因此 `data/raw/ts_share_*.csv` 会在切换到交易所源的那天「冻结」**——这是预期行为，
不是故障。它作为历史底稿继续被读取，只是不再追加新日期；新日期由交易所缓存提供。
同理 `ts_daily_*.csv` 仍由 `fund_daily` 继续更新（日线价格/成交额Tushare 仍是主力）。

**验收标准：改完后重跑 `fetch_data`，`data/dashboard_data.json` 必须与改造前
逐字段完全一致**（`latest` 22 个指标 + `total/hs300/sh/families/family_cum` 全序列）。
