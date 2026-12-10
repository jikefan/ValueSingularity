# 实时计算叠加层架构设计（方案 A + 方案 B）

## 1. 背景与设计原则

ValueSingularity 的分析指标天然分为两类：

1. **低频基本面底座（Quarterly / Daily）**：10 年财务三表、利润真相拆解（`forensics`）、财务排雷 CT、护城河评分、股东分红回购融资总额、10 年历史估值分布序列。此类数据变更频率低（年报/季报发布时才变化），且单股从上游抓取全套财报与 10 年日线耗时约 `5–8s`，不适合在每次 HTTP 请求时重抓。
2. **高频价格敏感层（Seconds / Minutes）**：最新价、当日涨跌幅、总市值、`PE(TTM)`、`PB`、近 5 年/10 年历史估值分位、实时股息率、格雷厄姆安全边际、PEG、Reverse DCF 隐含增速及五维雷达估值分与总分。此类指标仅依赖**实时股价/估值报价 + 已缓存的基本面底座**，可在纯内存中以 `< 2ms` 完成精确重算。

因此系统采用 **「财报基本面底座 + 盘中实时价格叠加（Hybrid Real-Time Overlay）」** 架构，在不重写 PostgreSQL 大字段 JSONB、不触发东财 Push2 IP 限流、并守住生产服务器 `1.9 GiB` 内存（`vs-api` cgroup `MemoryMax=512M`）的前提下，同时交付：

- **方案 A**：个股详情、多股对比、首页大盘指数/风格/黄金与市场温度、决策账本与新建时光胶囊的按需实时重算。
- **方案 B**：交易时段全市场 5,581 股后台轻量批量行情轮询，驱动选股器、首页 4 大价值挖掘机会看板与盘中哨兵/证伪雷达的准实时重算与预警。

---

## 2. 系统分层与依赖合规（遵循 `AGENTS.md`）

严格保持 `api -> services -> domain <- adapters` 单向依赖与端到端全异步（`async def`）：

```text
adapters/realtime/                 domain/ports.py                services/                      domain/engines/
  parsers.py        --解析-->       LiveQuoteFeedPort  <--调用--   stock.py / market.py    --->   realtime_overlay.py
  quote_feed.py     (Protocol)                         alerts.py / journal.py         snapshot_builder.py

api/realtime.py (调度器 + deps.py / main.py lifespan)
```

- `app/domain/market_clock.py`：仅导入标准库（`datetime`, `zoneinfo`）与 `app/domain/models.py`，负责北京时间（`Asia/Shanghai`）交易时段与三态新鲜度判定。
- `app/domain/engines/realtime_overlay.py`：仅导入标准库、`pydantic` 及同层 `domain/` 模块，负责单股与大盘纯内存重算。
- `app/adapters/realtime/`：严格只负责 HTTP 行情拉取（`quote_feed.py`）、报文解析（`parsers.py`）和进程内轻量行情存储；**禁止**导入 `app.services` 或 `app.api`，**禁止**使用同步公有方法或 `@property`（所有公有方法均为 `async def`，以通过 `test_architecture.py` AST 检查）。
- `app/api/realtime.py`：`RealtimeBackgroundScheduler` 放在 `api/` 层（通过 `AsyncSessionLocal` 读取股票代码与执行哨兵扫描），与 `_DbStockSyncRunner` 保持同一分层模式，并复用全异步 `AsyncSession`。
- `app/services/`：通过构造函数可选注入 `live_quote_feed: LiveQuoteFeedPort | None = None`，未注入或开关关闭时零副作用退化为纯快照模式，保证现有单测完全兼容。

---

## 3. 三态新鲜度模型（`QuoteFreshnessMode`）

所有时间判定统一以北京时区（`Asia/Shanghai`）为准，避免非 UTC+8 运行环境漂移：

- **A 股日盘交易窗口**：周一至周五 `09:15–11:35`、`12:55–15:05`。
- **沪金连续（`nf_AU0`）交易窗口**：周一至周五 `09:00–15:30` 及夜盘 `21:00–02:30`（含跨午夜至周六凌晨 `02:30`）。

对单股快照/市场概览（基于底座原始日期 `base_as_of` 与最新有效报价时间 `quote_time`）分为三态，**缓存 TTL 在读取时按当前窗口动态判定**（避免午休 `12:58` 写入 `300s` 过期时间导致 `13:00` 后仍卡旧价）：

| `quote_status` | 判定条件 | 读取时动态 TTL | 前端标识 |
|---|---|---|---|
| `live` | 当前处于 A 股交易窗口 **且** `quote_date == today_shanghai` **且** `quote_date >= base_as_of`（节假日/休市日上游仍返回 `D-1` 行情时不会误标为盘中实时） | 个股/对比 `15s`；大盘 `30s`；全市场轮询 `180s` | 绿点脉冲 `盘中实时 HH:MM:SS` |
| `post_close` | 非 `live` 态，但实时行情 `quote_date > base_as_of`（覆盖 15:05 收盘后到夜间全量同步前的空窗） | `300s` | 蓝色标签 `收盘叠加 YYYY-MM-DD` |
| `snapshot` | 快照 `base_as_of` 已覆盖最新交易日、开关关闭或无有效实时报价 | 不重拉上游，直接返回底座 | 灰色标签 `收盘快照 YYYY-MM-DD` |

---

## 4. 双源异步行情适配器与容错

### 4.1 主源：腾讯行情（`https://web.sqt.gtimg.cn/q=...`）

- 使用 TLS 证书有效的 `web.sqt.gtimg.cn`（不访问证书不匹配的 `qt.gtimg.cn`），响应按 `gb18030` 解码，一次请求支持 `80` 只标的（`~` 分隔）：
  - 前缀规则严格复用交易所映射（`60/68 -> sh`，`00/30 -> sz`，`4/8/92 -> bj`，严禁将 `9` 裸前缀划归 `sh` 而误伤北交所 `920xxx`）。
  - 核心字段映射：`[1]` 名称、`[2]` 代码、`[3]` 最新价、`[4]` 昨收、`[30]` 行情时间 `YYYYMMDDHHMMSS`、`[32]` 涨跌幅 `%`、`[38]` 换手率 `%`、`[39]` `PE(TTM)`（允许有效负值，空串视作缺失）、`[45]` 总市值（亿元，乘以 `1e8` 换算元）、`[46]` `PB`；兼容 `v_pv_none_match` 空结果行及指数缺少 `[39]/[45]/[46]` 的情况。
  - 指数覆盖：四大核心指数（`sh000001` 上证、`sz399001` 深证、`sz399006` 创业板指、`sh000688` 科创 50）、沪深 300（`sh000300`）、上证红利（`sh000015`）。

### 4.2 备源与跨市场黄金源：新浪行情（`https://hq.sinajs.cn/list=...`）

- 请求头附带 `Referer: https://finance.sina.com.cn`。
- 沪金主力连续：`nf_AU0`（取最新价 `[8]` 元/克，昨结算 `[10]`，交易日 `[17]`，时间 `[1]`）。**严禁用 `nf_AU0` 夜盘的下一个交易日日期覆盖 A 股 `MarketOverview.as_of` 或 `quote_status`**；黄金仅叠加跨市场面板的 `gold_price_cny`、`gold_symbol` 与当日脉冲提示。
- A 股个股与指数备源：当腾讯批请求超时/失败或返回空行时自动降级新浪，提取 `price`、`prev_close`、`change_pct` 及时间戳；若缺失 `pe_ttm` / `pb` / `total_mv_yuan`，按底座收盘价比例 `price_ratio = live_price / base_close` 在领域引擎推导。

### 4.3 防御性、事件循环与连接池隔离

- **按事件循环隔离资源**：`httpx.AsyncClient` 与 singleflight `asyncio.Lock` 使用 `WeakKeyDictionary[AbstractEventLoop, ...]` 按运行中事件循环隔离（与 `postgres/snapshot.py` 保持一致），确保 `pytest-asyncio` 多 loop 用例不串扰，并在 `main.py` lifespan 退出及 `conftest.py` 清理。
- **DB 事务不跨 HTTP IO**：在服务层/调度器中先完成读查询或释放读事务，再等待外部 HTTP 行情请求，防止占用 `pool_size=5, max_overflow=5` 的连接池槽位。
- **并发与降级**：单次 HTTP 请求超时 `3.5s`（`VS_REALTIME_REQUEST_TIMEOUT_SECONDS`），全市场批大小 `80`、并发信号量 `4`。任意上游异常静默降级返回底座快照并记 warning；`price <= 0`、`NaN/Inf` 或停牌标的一律跳过。

---

## 5. 实时重算数学与完整/精简模式一致性

### 5.1 协议前向兼容规则（OpenAPI）

- 所有新增到响应模型的字段（`change_pct`、`pe_quantiles_5y`、`pe_quantiles_10y`、`pb_quantiles_10y`、`recent_div_years`、`financial_cashflow_raw`、`quote_status`、`quote_updated_at`、`quote_source`、`base_as_of`、`live_quote_count`）一律声明为可空默认值 `| None = None`，保证 `openapi-typescript` 与现有前后端测试夹具零破坏升级。

### 5.2 估值与总市值衍生（`apply_live_quote_to_snapshot`）

设底座收盘价 $P_0$、总市值 $M_0$，实时价 $P_1$，且绝不原地修改缓存里的只读快照对象（全程返回新构建的 copy）：
- $\text{ratio} = P_1 / P_0$（要求 $P_0 > 0, P_1 > 0$）。
- **总市值**：优先采用上游 `quote.total_mv_yuan > 0`；否则取 $M_1 = M_0 \times \text{ratio}$。
- **涨跌幅**：优先采用上游 `quote.change_pct`；否则若 `prev_close > 0`，取 $(P_1 / \text{prev\_close} - 1) \times 100$。
- **`PE(TTM)` 与 `PB`**：优先采用上游有效有限数值（含合规负值 PE）；缺失时才按 `mv_ratio` 放缩原底座指标。
- **实时股息率**：`base_div_yield * (M_0 / M_1)`（缺失市值时用 $P_0 / P_1$），同步刷新 `shareholder_return.current_dividend_yield_pct`。
- **格雷厄姆数字与安全边际**：严格要求 $P_1 > 0$ 且 $\text{PE}_1 > 0$ 且 $\text{PB}_1 > 0$（否则为 `None`），复用共享纯函数 `compute_graham_metrics(P_1, PE_1, PB_1)`。
- **PEG**：严格要求 $\text{PE}_1 > 0$ 且 `growth_anchor > 0`（否则 `None`）。
- **同期更新全部 `peer_metrics` 价格/估值字段**：同步重写 `as_of`（取 `quote_date` 以便哨兵日内告警与收盘去重不碰撞）、`close`、`change_pct`、`total_mv_yuan`、`pe_ttm`、`pe_percentile_10y`、`pb`、`net_cash_to_mv_pct`（金融股恒 `None`）、`shareholder_yield_pct`（按 $M_0/M_1$ 缩放，含负值）、`implied_fcf_cagr_pct`、`total_score`。

### 5.3 历史分位一致重算（统一使用日线分位锚点）

- 原 `valuation.history` 采用「近 60 交易日日频 + 更早周频（上限 260 点）」抽样，最近三个月权重约被放大 5 倍，**不能**用抽样序列重算历史分位。
- 因此 `snapshot_builder.py` 从**完整日线窗口**统一输出 3 组 11 点分位锚点（P0..P100，每组最多 11 个 float，5,581 股合计 `< 0.9 MB`）：`pe_quantiles_5y`、`pe_quantiles_10y`、`pb_quantiles_10y`。
- **完整快照与精简快照采用完全一致的插值重算函数** `interpolate_percentile_from_quantiles(anchors, value)`（遇到平坦区间 $q_{i+1} == q_i$ 返回区间中点百分位避免除零）；当实时 `pe_ttm <= 0`（或 `pb <= 0`）时显式将对应分位置 `None`。完整快照同时刷新 `valuation.history` 末尾点用于图表展示；尚未重跑同步的旧快照缺锚点时保留底座分位不变。
- **`_parse_slim_snapshot_fast` 显式解析**：在 `postgres/snapshot.py` 中直接解析上述可空新字段（列表与标量），确保 5,581 股读库永不退化到慢速 Pydantic 回退路径。

### 5.4 Reverse DCF 与五维雷达一致性

- **Reverse DCF**：复用 `compute_reverse_dcf` 或同源辅助逻辑完整刷新 `market_cap_yuan`、`enterprise_value_yuan`、`implied_fcf_cagr_pct`、`implied_vs_history_gap_pct`、**`solvable` 及 `note` 文案**（金融股保持 `solvable=False` 且 `enterprise_value_yuan=None`、`net_cash_yuan=None`）。列表精简投影传 `include_sensitivity=False` 跳过敏感性矩阵以将全市场重算控制在 `< 80ms`。
- **五维雷达与金融股精确评分**：
  - `valuation_margin` 复用共享纯函数 `compute_valuation_margin_score`（金融股 `0.6 * pb_pct_10y + 0.4 * pe_pct_10y` 且 `dcf_adj=0`；非金融股 `pe_pct_10y` 回退 `pb_pct_10y`）。
  - 金融股 `cashflow_quality`：由于精简快照置空了 `shareholder_return.series`，`snapshot_builder.py` 在 `RadarScoreSection` / `ShareholderReturnSection` 上写入轻量 `recent_div_years: int | None = None`，使精简模式与完整模式调用**同一条计算公式**输出比特一致的整型得分，无截断区间（25/95）漂移。
  - `bear_cases`：按 `snapshot_builder.py` 同顺序动态更新 `[估值分位偏高]` 与 `[逆向估值偏乐观]`，空列表时补回兜底提示，新增告警时移除兜底提示。

### 5.5 首页大盘与全市场温度（`apply_live_quotes_to_overview`）

- `MarketOverview` 的 `temperature` 可选携带 `pe_quantiles_10y: list[FiniteFloat] | None = None`（在 `market_sync` 写入快照时由 10 年月度历史计算好，避免 `MarketService` 运行时依赖 DuckDB）。
- 当全市场内存行情表有效正 `PE(TTM)` 样本 `>= 2,000` 时：使用样本中位数结合底座日内相对校准系数（避免中证中位数与全 A 静态口径切换跳变）计算实时 `pe_median`、`equity_bond_spread = round(100.0 / pe_median - bond_yield, 2)`，并通过 `pe_quantiles_10y` 插值计算 `pe_percentile`，严格套用 `market_math.py` 同款公式 `0.70 * pe_percentile + 0.30 * spread_heat` 重算温度分、等级和评语。
- `cross_asset.style_indices`（A 股部分）同步叠加当日价与涨跌幅（当 `quote_date == style.as_of` 时精准替换当日，当 `quote_date > style.as_of` 时串联日内涨幅，且防护 `1 + base_dd / 100 > 0`）。

---

## 6. 方案 B：内存预算、缓存对齐、后台调度与幂等告警

1. **内存与事件循环保护（`MemoryMax=512M`, `--workers 1`）**：
   - `InMemoryLiveQuoteStore` 采用 `@dataclass(frozen=True, slots=True)` 仅存标量字段，5,581 只股票约占 `2–3 MB` 内存。
   - **修复 `_SUMMARY_EPOCHS` 漏更新并加单次共享投影缓存**：在 `postgres/snapshot.py` 中，冷加载填充与 SWR 后台刷新 `_SUMMARY_CACHE` 后均自增 `_SUMMARY_EPOCHS[bind_key]`，并通过 `StockSnapshotRepository` 异步 `get_summary_epoch()` 暴露给上层。`MarketService.discovery()` 与 `StockService.screener()` 在 `(summary_epoch, quote_epoch)` 未变化时复用共享的精简叠加/投影结果（变更时通过 `asyncio.to_thread` + singleflight 只计算一次，共享不可变嵌套子模型，不阻塞事件循环，且在 `conftest.py` 清空）。
2. **后台调度器（`app/api/realtime.py`）**：
   - 受 `VS_REALTIME_ENABLED=true` 门控（`conftest.py` 测试默认置 `False`），在 `main.py` `lifespan` 中启动并在退出时先停调度器再关 HTTP 连接池。
   - 全市场轮询循环（每 `180s`）：仅在 `today_shanghai` 属于工作日交易窗口（或收盘后尚未追平当日）运行，80 只/批、并发 `4`、批间释放控制权。
   - 盘中哨兵巡检循环（每 `300s`）：仅在 A 股交易窗口且实时行情验证有效时触发 `AlertScanService.scan_all_users()`。`scan_all_users()` 对该轮所有用户涉及的标的**预先统一获取/叠加一次实时快照**；落库沿用 `(user_id, source_type, code, trigger_date=quote_date, rule_signature)` 数据库唯一键幂等去重，同日同规则即使盘中触发后、夜间收评再扫也不重复发送。

---

## 7. API 与前端实时交互设计

- **向后兼容与测试 URL 保护**：
  - 后端接口增加默认可选参数 `realtime: bool = True`（及 `GET /api/stocks/{code}/snapshot`、`GET /api/market/overview` 支持 `refresh_quote: bool = False`）。
  - 前端 `apps/web/src/lib/api.ts` 默认请求保持与现有 URL 完全一致（仅在显式传 `realtime === false` 或 `refreshQuote === true` 时拼 query 参数），确保既有 Vitest 断言稳定。
  - 手动「刷新行情」通过命令式 `fetch` 后写入 `queryClient.setQueryData` 完成，不把 `refresh_quote=true` 写入持久 query key，避免后续 20s 自动轮询持续绕过后端 `15s` TTL。
- **前端时间与合规**：
  - `apps/web/src/lib/marketClock.ts` 显式以 `Asia/Shanghai` 计算北京时间，不依赖运行环境本地时区，并配合 `document.visibilityState === 'visible'` 门控后台标签页静默省流。
  - `FreshnessBadge`（`apps/web/src/components/ui/FreshnessBadge.tsx`）仅使用 `tokens.css` 变量、现有 `TagColor`、`primitives.css` 中的 `.live-beacon` 以及穷尽 `switch`，遵守 `eslint.config.js` 全部分层与零 hex 规则。

---

## 8. 测试与验收门槛

1. **单元测试与契约测试**：
   - `test_market_clock.py`：交易窗口、午休、周末、夜盘黄金与三态分类边界。
   - `test_realtime_parsers.py`：腾讯/新浪 SH/SZ/BJ 股票、指数、`nf_AU0` 黄金与停牌/畸形报文解析。
   - `test_realtime_overlay.py`：非金融与金融股（含精简无 `series` 场景）、11 点分位锚点插值与全序列精确重算、`Reverse DCF`、市场温度、NaN/停牌降级。
   - `test_realtime_api.py`：使用 DI 注入 Fake `LiveQuoteFeedPort` 验证各接口实时叠加结果与参数控制；单测默认 `VS_REALTIME_ENABLED=false`，零意外外网调用。
   - 前端补充 `FreshnessBadge.test.tsx` 与页面集成测试。
2. **全量质量门禁**：`make gen-api && make check && make build`（含 `test_architecture.py`、Ruff、Mypy、OpenAPI 同步、ESLint、TSC、Pytest、Vitest）。
3. **端到端及线上验收**：本地启动真实服务验证实时/盘后接口与浏览器交互无报错；合并 PR 至 `main` 并部署到 `124.222.146.149` 后，验证 `vs-api` 全市场轮询后 RSS 远低于 `512 MB`、线上网页与 API 正常响应。
