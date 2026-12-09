# 国家队 ETF 申购监测 · State Flow

一个每天自动更新的单页看板：用 **宽基 ETF 总份额变动 × 净值**，日频估算所谓“国家队”（中央汇金 / 证金 / 国新 / 诚通等）借道 ETF 的一级市场净申购，并给出历史曲线、溢价、托底强度与量能环境。

> **口径提醒**：「国家队」是媒体统称、不是法定主体；本页测的是基金份额变动，识别不了持有人。所以这里的数字是**疑似申购的代理估算**，不等于汇金实际净买入。

> 打开 `index.html` 即可查看（纯静态，不需要服务器、不需要联网）。

![预览](site/assets/preview.png)

## 1. 只看哪些 ETF？

机构资金入市几乎只走 **股票（指数）宽基 ETF**。因此本页明确排除：

- ❌ 债券 ETF、商品 ETF、货币 ETF、QDII / 跨境 ETF
- ❌ 行业、主题、红利、金融等窄基 ETF
- ❌ 同一指数下规模过小、流动性不足的“同质产品”

核心口径是 **20 只**（8 条宽基下的主力产品）：

| 宽基 | 代码 |
|---|---|
| 沪深300 | 510300、510310、510330、159919 |
| 上证50 | 510050 |
| 中证500 | 510500、159922、512500 |
| 中证1000 | 512100、159845、560010、159629、159633 |
| 科创50 | 588000、588080 |
| 创业板 | 159915、159949（创业板50） |
| 中证A500 | 563360、159338 |
| 中证2000 | 563300 |

这 20 只把 8 条宽基下的主力产品全部纳入，不再区分核心/扩展。

**2026-12 扩容的实测影响**（16 → 20）：新增 4 只累计贡献 +885 亿，但日均绝对流量只有
3.0 亿（原 16 只 37.0 亿），与原有池的日流量相关性仅 r=+0.32。在核心池大额申购日
（如 11-20 +921.7 亿、11-03 +770.6 亿）这 4 只的贡献在 ±2% 以内——**它们不是国家队
的主要通道，扩池主要是补覆盖率与观察未来可能的战场，不是提升灵敏度。** 累计净申购
水平因此从 4,406 亿抬到 5,469 亿，看历史序列时注意这里断了口径。

选择规则分两步，都可复现：

1. **基础池**：15 只股票宽基 ETF 中，6 条宽基各留代表，累计覆盖 ≥95% 规模。
2. **按极端日补足**：只看 20 日累计，10 只已覆盖宽基流量的 96%~97.5%；但**极端日会漏 40%**——大资金在放量日会分散到同指数的多只产品（2026-11-27 中证1000 家族 206 亿，512100 只占 61%）。所以补 **159845**（极端日占该家族 21%）与 **159922**（占 12.5%）。

结果是 N=16。每季度复核一次，避免按日调整。它不是官方名单，也不是统计最优解，而是一个透明、稳定的信号池。

**为什么不把 100 多只股票 ETF 全加起来：**

1. 同一指数有多只 ETF，全部相加会重复计算同一笔指数暴露；
2. 小规模 ETF 的份额变动更容易被套利盘、做市商和单笔机构申赎放大，噪音大；
3. 机构披露与市场共识集中在上述宽基，行业/主题 ETF 即使有资金流入，也不能直接解释为“政策性托底”。

主信号、KPI、图表都用这 20 只。

## 2. 怎么用

| 我想… | 做法 |
|---|---|
| 看最新数据 | 双击 `index.html`（主图默认近 1 年，可切 近1年 / 近3年 / 2021起 / 全部） |
| 更新一次并发布上线 | 双击 `update.command`（= `python3 scripts/run_update.py`：抓数 → 校验 → 构建 → 推送） |
| 只更新数据不发布 | `python3 scripts/fetch_data.py` |
| 首次重建全部历史 | `python3 scripts/fetch_data.py --full`（约 2–3 分钟） |
| 跳过校验/新闻 | `python3 scripts/fetch_data.py --no-verify --no-news` |
| 本地起服务 | `python3 tools/serve.py`，打开 `http://127.0.0.1:8000` |
| 导出明细 | 页面右上“导出 CSV”，或看 `data/etf_latest.csv`、`data/daily.csv` |

环境：Python 3，需要 `pandas`、`requests`。无需 Node、无需数据库。

## 3. 数据从哪来

**份额一律「交易所优先」，交易所不可用才回退 Tushare Pro**（Tushare 仍负责历史底稿、指数与日线）。

| 数据 | 来源 | 角色 |
|---|---|---|
| 沪市 ETF 每日份额 | **上交所** `query.sse.com.cn` | **主源**，按交易日落盘，一次请求返回当日全部 ETF |
| 深市 ETF 每日份额 | **深交所** `szse.cn` | **主源** |
| ETF 每日份额（回退） | Tushare Pro `etf_share_size` | 交易所不可用时才请求；同时是**本地历史底稿**（`data/raw/ts_share_*.csv`） |
| ETF 日线价格 + 成交额 | **Tushare Pro** `fund_daily` | **主源**，2018 至今；新日期用东财补 |
| 指数日线 | **Tushare Pro** `index_daily` | 主源，失败才回退东财 |
| 基金单位净值 | **新浪财经** | **主源**（与 `fund_nav` 逐日 0.00 bp 一致），历史仍读 Tushare 底稿 |
| 指数行情 / 全市场成交额 | 东方财富 `push2his` | 指数备源、全市场成交额、新日期行情 |
| 重要财经快讯 | 新浪财经 7×24 | **事件线索**，见下 |
| 盘中成交额 / IOPV / 现价 | 腾讯行情 `qt.gtimg.cn` | **盘中代理**：算超额放量与实时溢价，不改 T-1 口径 |
| 30 分钟 K 线（放量基准） | 腾讯 `ifzq.gtimg.cn` | **盘中代理**：算 20 日「同一时刻」累计成交额均值 |

### 交易所优先的三条实测依据

| 对拍 | 结果 |
|---|---|
| 上交所份额 vs `etf_share_size` | 3 个交易日 × 12 只，最大差 **0.0000 万份** |
| 深交所份额 vs `etf_share_size` | 近 65 个交易日 × 8 只，最大差 **0.01 万份**（舍入） |
| 新浪净值 vs `fund_nav` | 近 127 个交易日，偏离 **0.00 bp** |

**交易所只用于延长尾部，不重写历史**：份额与净值都是「本地 Tushare 底稿管历史 +
交易所/新浪只取晚于底稿最后一天的行」。原因：深交所旧历史与 Tushare 整体错开一个
交易日（直接叠加会让累计净申购跳变 107 亿）；新浪净值在分红除权日给的是除权后值
（差 34~179 bp），会让当天 `flow = Δ份额 × nav` 失真。

### 交叉校验

每次更新会跑 `verify_sources()`：把**主源**（交易所份额 / 新浪净值）与**本地 Tushare 底稿**
在重叠日期上比对，全程读缓存、不发请求。

- 偏差 < 1%：`ok`；1%–2%：`warn`；≥ 2%：`fail`
- 结果写入 `data/verification.json`，页面页脚显示「交叉校验 ok，最大偏差 x%」
- 校验**不修改主数据**——历史一经确认就不再改写，避免同一条序列混两种口径

### 新闻线索

`news_source.py` 抓取新浪财经 7×24 快讯，按关键词（汇金 / 证金 / 宽基 ETF / 央行 / 降准降息等）筛选，累积到 `data/news.json`，并在页面「新闻线索」区块展示。

- 强关键词命中才收录；「增持 / 回购 / 国资」等弱关键词只作附加标签，避免个股评级新闻混入
- 这是**线索**，不是官方事件；关键事件轴仍是 `config.py` 里人工维护的 `EVENTS`

- **为什么从 2018 开始**：Tushare `etf_share_size` 覆盖 2018 年起，可一次取到 510300 等全部核心 ETF 的每日总份额。
- **为什么 2023-10 才有信号**：2023-10-23 汇金公告“当日买入 ETF”，ETF 份额才成为可跟踪的托底痕迹。此前该代理指标信息量很低，页面用灰色阴影标出。

## 4. 口径

单只 ETF 当日净申购：

```
flow_t = (S_t − S_{t−1}) × NAV_t
```

- `S`：基金总份额（Tushare `total_share`，即基金公司披露的总份额）
- `NAV`：当日单位净值
- 主信号：**20 日滚动净流入**，用「过去 252 个交易日的分位（`rank20`）」衡量罕见程度
- `f20pct`：20 日净申购 ÷ 该 ETF 规模，用于横向比较不同产品被买的力度
- `z20`：20 日净流入相对过去 252 个交易日的标准化偏离。**仅用于数据导出，页面不再展示**——重叠窗口使相邻值自相关约 0.95、有效独立样本仅十余个，且序列厚尾右偏，分位数比标准差更稳健
- 结构：16 只 ETF 映射到 6 条宽基指数，按指数聚合

## 5. 必须知道的边界

1. **总份额 ≠ 机构持仓**：套利盘、险资、理财、联接基金、做市商都会改变份额。
2. **场内买卖不改变份额**：机构若在二级市场直接扫货，只体现为溢价和成交放大。
3. **规模上涨 ≠ 买入**：净值上涨也会推高规模，所以要看份额变化，不看规模变化。
4. **份额拆分 / 分红**会造成一次性跳变；页面会标记份额单日变动 >40% 的异常。
5. 真正“实锤”的持仓只在基金半年报 / 年报的**前十大持有人**里，日频数据只能做推断。

## 6. 生产部署

页面是纯静态文件，任何静态服务器都可以。

**A. GitHub Pages（公网分享，零成本）**

仓库自带 `.github/workflows/pages.yml`：推送到 `main` 后自动执行 `python3 scripts/build_site.py`，把 `dist/` 发布到 Pages。

首次启用：

1. 在 GitHub 新建**公开**仓库，把本地仓库推上去（见下方命令）；
2. 仓库 **Settings → Pages → Build and deployment → Source** 选 **GitHub Actions**；
3. 之后再推送任何提交（或手动跑一次 workflow），即可在 `https://<用户名>.github.io/<仓库名>/` 访问。

```bash
git init -b main
git config user.name "你的名字"
git config user.email "你的邮箱"
git add -A && git commit -m "feat: ETF 资金流看板"
git remote add origin https://github.com/<用户名>/<仓库名>.git
git push -u origin main
```

注意：

- `.env`、`dist/`、`data/raw/` 已被 `.gitignore` 忽略，token 不会上传；`dist/` 由 Actions 现场构建。
- `index.html` 中资源均为相对路径，放在 `/仓库名/` 子路径下可直接工作。
- 数据更新仍需本地跑 `python3 scripts/fetch_data.py` 后提交 `data/`；如需全自动，可在 Actions 中加定时任务并把 Tushare token 配成仓库 Secret。

**B. 本地 / 内网快速起服务**

```bash
cd "ETF Monitor"
python3 tools/serve.py    # 先 scripts/build_site.py，再起服务
PORT=8080 python3 tools/serve.py
```

`tools/serve.py` 会做 gzip、`no-cache`（HTML/JS/CSS/数据）、安全响应头和 `/healthz`。

**C. Nginx**

把 `deploy/nginx.conf` 里的 `root` 改成实际路径，然后：

```bash
nginx -t && nginx -s reload
```

生产建议：

- HTML、`data/dashboard_data.js`、`data/*.csv` 设 `Cache-Control: no-cache`，避免看板显示旧数据；
- 静态资源（ECharts、图片）可以长缓存；
- 开启 gzip / brotli；
- 如果放到公网，建议加一层访问控制（Basic Auth / SSO），这不是面向公众的行情产品。

## 7. 自动更新

已配置两个 launchd 定时任务，都调用 `run_update.py`：

- **每周一至周五 09:30（Asia/Shanghai）**：主更新，抓前一交易日份额。
- **每周一至周五 11:30（Asia/Shanghai）**：兜底补跑；若 09:30 已成功，本次通常为 `no_change`。

调度已改用 macOS `launchd`（`deploy/com.stateflow.etfmonitor.plist`），由系统直接执行 `launchd_run.sh`，不依赖 DSH 对话通道。两个时间共用同一 job，并用 `.launchd.lock` 防止重叠。

> **项目不能放在 `~/Documents` 下。** 该目录受 macOS TCC 保护，launchd 的 `/bin/bash`
> 没有「完全磁盘访问」就进不去，定时任务会以 `exit code 126` 秒退。
> 迁到 `~/etf-monitor` 用 `bash deploy/migrate-to-home.sh`（自动改 plist、重载、自检）。
> 详见 [AGENTS.md](AGENTS.md)。

`run_update.py` 一次跑完四步，任一步失败都会在 `update.log` 和 `RESULT` 行留下状态：

```
fetch_data.py   → 抓数 + 计算 + 核验 + 新闻线索
build_site.py   → 重建 dist/
git commit      → 数据有变化才提交（data/ 目录）
git push        → 触发 GitHub Actions 重新部署 Pages
```

最后一行输出可直接被自动化读取，例如：

```
RESULT status=ok date=2026-11-17 flow=172.18 flow5=92.52 flow20=3347.85 \
       coverage=100.0 start=2018-01-03 verify=ok news=9 publish=ok elapsed=110s
```

`publish` 的取值：`ok` / `no_change`（数据没变，不产生空提交）/ `push_failed` / `build_failed` / `disabled`（`AUTO_PUBLISH=0`）。

### 事件日历只在周末刷新

`fomc.html` 那一页（FOMC 会议日历、中国政策会议日历、CME FedWatch 隐含概率、
来源链接审计）**不在工作日刷新**：

| 今天 | 是否刷新 | 说明 |
|---|---|---|
| 周六 / 周日 | 是 | 唯一刷新窗口 |
| 周一（本周末没跑过） | 是 | 定时任务只排周一到周五，周一是默认补跑点 |
| 周一（本周末已跑过） | 否 | 窗口内已更新 |
| 周二 ~ 周五 | 否 | 会议日期一周内不会变 |
| 距上次刷新 > 9 天 | 是 | 兜底 |

判定在 `scripts/run_update.py` 的 `_event_calendar_due()`，跳过时日志会写
`CALENDAR skipped（按周更规则：…）`。规则细节与理由见 [AGENTS.md](AGENTS.md)。

### 中国政策会议日历的维护

中国多数会议没有年初就公布的日期，只有惯例窗口，因此规则固化在 `scripts/fetch_fomc.py` 的
`CHINA_RULES`（按旬）与 `CHINA_IRREGULAR`（不定期）里，由 `build_china_events()` 按年生成，
**日常刷新不重新检索日期**。

需要动这套日期的场景（跨年校准、会议日期公布后收窄、新增/删除会议、来源链接失效）统一按
[`.agents/skills/china-policy-calendar/SKILL.md`](.agents/skills/china-policy-calendar/SKILL.md)
的流程执行。`fetch_fomc.py` 每 7 天跑一次，跑完会自动调用同目录下的
`scripts/audit_china_calendar.py` 做一次只读审计（13 个来源 URL 是否 200、页面是否真的含该会议、
本年窗口是否自洽），结果写进 `update.log` 的 `CHINA_CAL_AUDIT` 行和 `status.json` 的
`china_calendar_audit` 字段。审计失败不阻断发布，但会在日志里明确标出。

> 让 `skill` 工具能按名字调用时，需把该目录挂到用户作用域：
> ```bash
> ln -s "$PWD/.agents/skills/china-policy-calendar" ~/.agents/skills/china-policy-calendar
> ```
> 仓库内的副本是唯一源文件，改一处即生效。

### 失败可见：页面上的更新状态

每次运行都会写两个文件：

| 文件 | 用途 |
|---|---|
| `data/status.json` | 完整记录（status / at / date / publish / elapsed / detail） |
| `data/status.js` | 页面加载，只含展示字段（status / at / date / detail） |

**抓取失败时也会构建并推送**，所以失败信息能真正上线被人看到 —— 而不是只躺在 `update.log` 里没人知道。页面会显示：

- 页脚：`⚠ 上次更新失败（2026-11-19 15:45）（原因…），信息更新到 2026-11-17`
- 顶部：`⚠ 数据可能未更新 · 截至 2026-11-17` 徽章

下次运行成功即自动消失，无需手动清理。

推送凭据放在 `.env`（已 gitignore），不会进仓库：

```bash
GITHUB_TOKEN=ghp_xxx      # 需要 repo 权限
GITHUB_USER=你的用户名
AUTO_PUBLISH=1            # 设为 0 则只更新本地，不推送
```

不配置 `GITHUB_TOKEN` 时会回退到 macOS 钥匙串里已保存的 git 凭据。

页面“数据截至”和“成交额”都会显示实际口径日期，不会把 T-1 冒充 T 日。

**份额的 T 日数据不依赖 Tushare 发布时间**：上交所/深交所通常在当日收盘后即公布份额，
所以页面能在交易所发布后立刻更新到 T 日，不必等 Tushare。若交易所接口不可用则回退
Tushare，此时页面停在 T-1（`etf_share_size` 有时比交易所晚一天）。无论走哪条路，
历史序列都只由 Tushare 底稿管，保证口径一致、可复核。

每次写入前会做硬校验：日期唯一且有序、数组长度一致、核心池加总与总量误差 <0.6 亿、覆盖率 ≥80%；不通过则直接报错，不写坏数据。

也可用系统 crontab（仅在明确需要脱离 DSH 时）：

```cron
30 21 * * 1-5 cd "/path/to/ETF Monitor" && /usr/bin/python3 scripts/run_update.py >> logs/update.log 2>&1
```

## 8. 文件结构

```
ETF Monitor/
├── README.md                 本文件
├── requirements.txt          Python 依赖
├── launchd_run.sh            定时任务入口（launchd 用绝对路径引用，故留在根目录）
├── update.command            双击更新入口
│
├── site/                     前端源码（构建输入，不是线上目录）
│   ├── index.html            看板主页
│   ├── method.html           技术细节（口径、数据源、边界）
│   ├── crowding.html         拥挤度与两融
│   ├── fomc.html             FOMC 日历、利率与隐含概率
│   ├── econ.html             经济数据日历
│   ├── hk.html               港股与南向资金
│   └── assets/
│       ├── style.css         样式（CITIC CLSA 色系）
│       ├── app.js            主页图表与交互
│       ├── realtime.js       盘中申购压力面板
│       ├── fomc.js  econ.js  hk.js             各子页逻辑
│       ├── margin_ashare.js  全市场两融（并入 crowding.html）
│       ├── favicon.svg  preview.png
│       └── vendor/           第三方库，本地打包、离线可用
│           ├── echarts.min.js
│           ├── plotly-basic.min.js      （bar / pie / scatter）
│           └── plotly-cartesian.min.js  （多 box / violin，仅 fomc 用）
│
├── scripts/                  数据管道与构建
│   ├── config.py             标的池、事件轴、口径、.env 读取
│   ├── run_update.py         每日入口：抓数 → 构建 → 提交 → 推送
│   ├── build_site.py         site/ + data/ → dist/
│   ├── fetch_data.py         主数据：ETF 份额/净值/行情 + 交叉校验
│   ├── fetch_deriv.py        核心池两融与中信期货净空头
│   ├── fetch_fomc.py         FOMC 日历、事件研究、利率序列与相关性
│   ├── fetch_fedwatch.py     CME FedWatch 隐含概率（pyfedwatch + CNBC 期货价）
│   ├── fetch_econ.py         经济数据日历
│   ├── fetch_hk.py           港股指数与南向资金
│   ├── fetch_intraday.py     20 日同时刻成交额基准（盘中放量面板用）
│   └── *_source.py           数据源适配器：tushare / deriv / news + econ_schedule
│
├── data/                     生成物与开放数据
│   ├── dashboard_data.js     页面读的前端数据（自动生成）
│   ├── *.js                  各子页数据（自动生成）
│   ├── daily.csv  etf_latest.csv  crowding.csv  hk.csv
│   ├── *.json                调试快照（自动生成，已 gitignore）
│   └── raw/                  原始抓取缓存（已 gitignore）
│
├── tools/
│   ├── serve.py              本地预览服务器，服务 dist/（gzip / no-cache / healthz）
│   └── make_preview.py       重新生成社交分享图
│
├── deploy/                   nginx.conf、launchd plist、Cloudflare 说明
├── research/                 卖方方法论调研、交易所接口探测
├── logs/                     运行日志（已 gitignore）
└── dist/                     构建产物，Pages 发布的就是它（已 gitignore）
```

## 9. 关于 Tushare（当前主数据源）

本项目通过 Tushare Pro 获取数据（默认官方地址，可在 `.env` 中改用自己的网关）：

```bash
# .env（已加入 .gitignore，不会提交）
TUSHARE_TOKEN=你的token
TUSHARE_URL=https://api.tushare.pro   # 可选；使用自建/第三方网关时改成自己的地址
```

- 份额：**交易所优先**（沪市上交所 / 深市深交所），**拿不到才请求** `etf_share_size`；本地 `data/raw/ts_share_*.csv` 作为历史底稿，交易所只延长尾部；
- 净值：新浪财经为主源（与 `fund_nav` 逐日一致），历史读底稿；
- 价格/成交额：`fund_daily`；
- 指数：`index_daily`；
- 若交易所与 Tushare 都不可用，优先用本地缓存；交易所连续 3 个日期失败即整段回退 Tushare；
- 部分第三方网关签发的 token 在官方 `api.tushare.pro` 上无效，必须同时配置 `TUSHARE_URL`；
- token 只存在于本机 `.env`，代码、日志、页面都不输出。
- 生产环境建议把 token 放进密钥管理（环境变量/Secrets Manager），不要放在代码仓库。

---

仅供研究，不构成投资建议。
