---
name: china-policy-calendar
description: Derive and maintain the China policy-meeting calendar (政治局会议、中央经济工作会议、全国两会、陆家嘴论坛、博鳌、进博会、LPR 等) used by fomc.html and econ.html. Use when refreshing data, when the event calendar needs new-year dates, when adding or correcting a China policy event, when a source link is reported broken, or when the user asks about 中国重要会议日历 / 政治局会议时间 / 会议时间怎么定的 / 经济数据日历里的中国部分.
---

# 中国重要会议日历

维护 `scripts/fetch_fomc.py` 里的 `CHINA_RULES`（按旬固定规则）与 `CHINA_IRREGULAR`（不定期会议）。
本页所有"某月第几旬"的结论都必须**有据可查**，不允许凭印象填日期。

## 何时调用

| 场景 | 要做的事 |
|---|---|
| 每年 1 月首次刷新 | 按「年度校准」流程全套走一遍 |
| 会议实际日期已公布，需把粗略窗口收窄 | 按「收窄单场会议」流程 |
| 新增/删除一个会议项 | 按「新增会议」流程 |
| 用户反馈来源链接错误或打不开 | 按「修链接」流程，并跑审计脚本 |
| 每次刷新前后想确认链接没坏 | 跑审计脚本（第 6 步），不重做检索 |

**日常每日刷新不需要重新检索日期** —— 规则已固化在代码里，`build_china_events()` 每年自动生成。本 skill 只在上述场景动手。

## 核心原则

1. **宁可模糊，也不编造**。没有官方公告的会议只写「某月上/中/下旬」或「某周」，绝不给具体日子。
2. `exact: True` 只允许给**制度性固定**的项：两会（3/5 开幕）、进博会（11/5~10）、LPR（每月 20 日）。
3. **链接必须落到"这一场"**：要么是该类会议的档案栏目，要么是最近一次通稿全文（正文里带开会日期）。**禁止给网站首页** —— 点开看不到任何具体会议，等于没给。
4. **滚动流不是证据**。中国政府网"要闻发布"、财联社电报流翻不到某场会议哪天开，不能作为日期依据。
5. **证据写进 `note`**：形如 `近年均在 7 月下旬（2024：7/30，2025：7/30）`。下一个维护者据此判断，不必重查。

## 数据格式

`CHINA_RULES` 每项字段（固定月份会议）：

```python
{"name": "政治局会议（分析经济）", "m": 4, "xun": (3, 3), "dur": 1,
 "exact": False, "type": "定调", "weight": 4, "src": SRC_PBSC,
 "what": "一季度经济定调，判断政策是否需要加码",
 "note": "近年均在 4 月下旬（2024：4/30，2025：4/25）"}
```

| 字段 | 含义 | 取值 |
|---|---|---|
| `m` | 月份 | 1–12 |
| `xun` | 旬区间 `(起, 止)` | `1` 上旬 1–10 / `2` 中旬 11–20 / `3` 下旬 21–月末 |
| `dur` | 会期天数 | 整数，用于算 `end` |
| `exact` | 是否确切日期 | 只有制度性固定的项才 `True`；此时用 `day` 而非 `xun` |
| `type` | 分类标签 | `定调` / `货币` / `监管` / `对外` / `产业` |
| `weight` | 权重 1–5 | 5＝最高（两会、中央经济工作会议） |
| `src` | `(显示名, URL)` 元组 | 见 [reference.md](reference.md) 的来源清单 |

`CHINA_IRREGULAR` 每项用 `last`（最近一次开会日）+ `cycle`（周期描述）代替 `m`/`xun`。

## 年度校准流程

复制这份清单并逐项打勾：

```
进度：
- [ ] 1. 读当前规则
- [ ] 2. 逐会议取近 3~5 年实际日期
- [ ] 3. 推导本年窗口
- [ ] 4. 校验窗口落在历史区间内
- [ ] 5. 写回 CHINA_RULES 并补 note
- [ ] 6. 跑审计脚本
- [ ] 7. 构建 + 目视确认页面
```

**Step 1 — 读当前规则**

```bash
sed -n '/^CHINA_RULES/,/^]/p' scripts/fetch_fomc.py
```

先看 `note` 里已有哪些年份。**已有年份不重查**，只补缺的年份。

**Step 2 — 逐会议取近年实际日期**

按 [reference.md](reference.md) 的来源优先级检索，每个会议凑够 **≥3 年**的实到日期。
优先级：官方档案/通稿 > 新华社/人民网报道 > 财经门户日历（东方财富财经日历、财联社、证券时报人民财讯、第一财经）。
财经门户只做**交叉印证**，不作为唯一依据 —— 它们是二手整理，口径常与本项目不一致（如把"政治局会议"和"政治局常委会"混在一起）。

**Step 3 — 推导本年窗口**

- 固定项（`exact: True`）：直接沿用制度日期，不需要推导。
- 非固定项：看近 3–5 年落在哪一旬。**全部落在同一旬** → `xun` 取该旬。
- 跨旬（如 2025 年中央农村工作会议 12/29~30 属下旬，2024 年 12/17~18 属中旬）→ 取覆盖范围更广的区间，如 `xun: (2, 3)`，不要为了好看硬取一旬。
- 具体到"周"只能体现在 `note` 文字里（如 `近年均在 12 月中旬第二周`），数据结构仍按旬。

**Step 4 — 校验**

跑审计脚本，它会打印本年推导出的窗口。人工对比：推导值必须落在历史观测范围内。若落在范围外，说明 `xun` 填错了，回去改。

**Step 5 — 写回并补 note**

`note` 必须包含**年份 + 日期**。这是下一次校准时唯一不用重查的信息来源。

**Step 6 — 审计**

审计**随事件日历一起刷新**（只读，约 10~20s）：只在周末或周一补跑时执行，
见仓库根目录 [AGENTS.md](../../../AGENTS.md) 的「事件日历只在周末刷新」。
结果见 `update.log` 的 `CHINA_CAL_AUDIT` 行与 `status.json` 的 `china_calendar_audit` 字段。手动跑：

```bash
python3 .agents/skills/china-policy-calendar/scripts/audit_china_calendar.py
python3 .agents/skills/china-policy-calendar/scripts/audit_china_calendar.py --no-net  # 离线只查规则自洽
```

检查全部 `src_url` 是否为 200、页面是否真的含该会议关键词、本年窗口是否与历史区间自洽。
**任一项失败必须修好再发布**，不要留着一个点开是首页的链接。

**Step 7 — 构建确认**

```bash
python3 scripts/fetch_fomc.py && python3 scripts/build_site.py
```

打开 `fomc.html`，确认中国政策事件条目的日期标签与 `note` 一致。

## 收窄单场会议

官方公告出来后（如"中央经济工作会议 12 月 11 日至 12 日在北京举行"）：

1. 把 `xun` 改成 `exact: True` + `day`，或保留 `xun` 但把 `note` 更新为实际日期。
2. **保留 `exact: False` 的偏好**：只有官方正式公告才转 `exact`。媒体"预计""将于"不算。
3. 更新 `src` 为**这次通稿的全文链接**，显示名写成 `中国政府网 · 2026 年通稿（12/11~12）`。

## 新增会议

**收录口径：只收讨论经济的会议。** 不讨论经济的一律不加，即使年年开、即使某月因此空着。
已评估并明确不收的三场（2 月/9 月/1 月/3 月政治局会议）见 [reference.md](reference.md) 第 6 节，
**不要再次提议**。

1. 先判断是固定月份（→ `CHINA_RULES`）还是不定期（→ `CHINA_IRREGULAR`）。
2. `weight` 参照现有项：定调类 4–5，监管/对外 2–3，货币常规 1。
3. 必须能找到**能落到具体会议的来源**；找不到就不加这一项 —— 没有来源的会议等于编造。
4. **议题必须直接与经济相关**。议程是"审议报告/条例""听取汇报""党建"这类，即使内容含经济指标，也不收。

## 修链接

1. 实测 `curl -s -o /dev/null -w "%{http_code}"` 确认状态码。
2. **不能只看状态码**：200 也可能是首页。必须 `curl -s <url> | grep <会议关键词>` 确认正文命中。
3. 优先换成"该类会议的档案栏目"（一页看全历史），其次换成"最近一次通稿全文"。

## 额外资源

- 来源清单、历史日期表、各会议的权重口径 → [reference.md](reference.md)
- 审计脚本 → [scripts/audit_china_calendar.py](scripts/audit_china_calendar.py)

## 安装（让 `skill` 工具能按名字调用）

sandbox 允许时，一次性执行：

```bash
sh .agents/skills/china-policy-calendar/install.sh
```

它只创建符号链接 `~/.agents/skills/china-policy-calendar -> <仓库内这份>`，
所以仓库里的文件是唯一源文件，改一处即生效。

若写 `~/.agents/skills/` 被沙箱拒绝，说明该路径不在允许范围内 —— 需要放宽沙箱策略。
**这不影响流程固化**：`run_update.py` 走的是仓库内相对路径，每次刷新照样会跑审计。
