## Context

V1 采用状态收敛型对账：`TaskRunner` 每轮读取 Leader 与 Follower 最新链上状态，纯函数 `calculator.ts` 算目标，`OrderIntentManager` + `WalletScheduler` 执行；控制台同源托管。V2 在不改变该主链路和默认行为的前提下，叠加实盘风控、质量观测与运维保障。

## Goals

- 六项 Phase 5 增强全部实现并可离线测试；默认参数完全旁路。
- 既有 V1 数据库可原地升级（`ALTER TABLE ADD COLUMN`），不丢数据、不破坏旧 API 字段。
- 所有新外部 I/O（告警 HTTP、备份写入、临期查询）有超时/失败隔离，不影响交易对账主链路。
- 私钥、告警 Token、Webhook URL 等敏感值继续不进入响应/页面/日志。

## Non-Goals

- 不实现多用户、跨机分布式锁、外部数据库、消息队列。
- 不做图表库引入；质量页用轻量 CSS/数字卡片与分位数条形展示。
- 不主动充值测试网/主网；真实资金验收仍待资金条件满足。

## Decisions

### 1. 数据库兼容迁移

`copy_tasks` 新增列（全部可空或带默认值）：

- `sizing_mode TEXT NOT NULL DEFAULT 'fixed_ratio' CHECK (sizing_mode IN ('fixed_ratio','equity_ratio'))`
- `max_total_notional_usd TEXT`（NULL = 不限）
- `coin_whitelist TEXT`、`coin_blacklist TEXT`（JSON 数组字符串或 NULL）
- `max_price_drift_pct TEXT`（如 `0.01` = 1%，NULL = 关闭）
- `max_drawdown_pct TEXT`（如 `0.15` = 15%，NULL = 关闭）
- `peak_equity_usd TEXT`（运行期高水位，NULL = 尚未初始化/停止后重置）

不新增独立风控事件表；风控告警与结构化日志、审计日志共用现有机制，避免多余存储。`AppDatabase` 初始化时执行 `PRAGMA table_info(copy_tasks)` 检测缺列并逐条 `ALTER TABLE ADD COLUMN`（幂等），再执行 `SCHEMA_SQL`（新建库直接含全部列）。

### 2. 净值比例（`equity_ratio`）

- `LeaderPositionSnapshot` 增加可选 `accountValue`；`HLAdapter.getLeaderPositions` 从 `clearinghouseState.marginSummary.accountValue` 读取。
- 纯函数 `computeEffectiveRatio({ sizingMode, ratio, followerEquity, leaderEquity })`：`fixed_ratio` 返回 `ratio`；`equity_ratio` 返回 `followerEquity / leaderEquity × ratio`。任一净值非法/≤0 抛错。
- `TaskRunner` 每轮读取账户后计算有效比例并携带在 `RoundContext`；失败记录 `skipped (equity_unavailable)` 并安全中止本轮，不下单不平仓。`replanIncrease` 使用同一有效比例；`ComparisonService` 尝试计算，缺净值时目标行 `targetReason="equity_unavailable"`。
- 任务 `ratio` 在 `equity_ratio` 模式下作为风险系数（默认 1）；配置校验仍要求 > 0。

### 3. 单钱包总敞口、币种过滤与防追高

- `maxTotalNotionalUsd` 约束钱包全部永续仓位总名义价值（以各币种最新标记价计算；缺失行情则保守阻止新开/加仓）。
- 在 `TaskRunner.replanIncrease` 提交任何非减仓 leg 前，重读账户并按最新标记价重算全部永续仓位总名义；若 `当前总名义 + 本腿名义 > maxTotalNotionalUsd`，跳过并记录 `max_total_notional`（任一已有仓位行情缺失则保守阻止并记录 `max_total_notional_unknown`）。减仓/平仓/反手平旧仓永远允许。所有增加风险 leg 在 `WalletScheduler` 中必经 `replanIncrease` 门控，因此初始 `buildLegs` 不做旧总名义预拒绝，避免同轮减仓释放的额度被误判。
- 币种过滤：`coinWhitelist` 非空时仅允许白名单币种；`coinBlacklist` 永远排除（黑名单优先）。被过滤币种不执行开/加仓 legs，只允许 `reduceOnly` 减仓 legs；日志原因 `coin_filtered`。白/黑名单规范化大写、去重、去空白。
- 防追高：`LeaderFill` 增加 `px` 解析；`LeaderDataHub` 维护最近成交参考价（按 `leader/coin`，保留最新买卖成交价与时间，供内存查询）。`CopyRuntime` 将每个 fill 的 `px` 写入共享 `PriceReferenceStore`；`TaskRunner` 在增加风险腿（`open/add/flip_open`）前，读取对应参考价并比较当前 `midPx` 相对 Leader 成交价的不利偏移：买单 `(mid - ref)/ref`，卖单 `(ref - mid)/ref`；超过 `maxPriceDriftPct` 则跳过 `price_drift_exceeded`。若没有参考价（重启后未收到 WS 成交）回退 Leader 当前仓位 `entryPx`（若 adapter 提供）；均无则不阻止（定时对账仍受单币种上限保护）。重启恢复后没有参考价时不误杀。
  - 为此 `LeaderPositionSnapshot` 可增加 `entryPrices?: Record<string, string>`，`HLAdapter` 从仓位 `entryPx` 填充。
- 白/黑名单与总敞口参数变更属于热更新字段，可运行中修改并触发 `param_change` 对账。

### 4. 回撤熔断与全局 Kill Switch

- `TaskRunner` 每轮读取 Follower 账户后：
  - 若 `max_drawdown_pct` 配置：读取 `peak_equity_usd`；若空则初始化为当前 `accountValue` 并落库；若当前净值 > 峰值则更新峰值；计算回撤 `(peak - equity) / peak`。达到阈值时：
    - 记录结构化日志与告警事件（`max_drawdown_breaker`）；
    - 跳过本轮所有正常调仓 legs；
    - 调用注入的 `onBreakerTriggered(taskId, reason)` 回调（`TaskLifecycleService` 异步调度 `stop(taskId,{closePositions:true})`，避免重入当前 runner 链）；返回 `ReconcileOutcome { status:"aborted"|"completed"? }` 增加 `riskBreaker?: true`。采用 `status:"aborted", reason:"max_drawdown_breaker"`，本轮不落普通 skip 日志？写一条 `execution_logs` skipped（coin `"*"`, triggerSource `risk_breaker`, reason `max_drawdown_breaker`）便于审计。
  - 停止成功后 `peak_equity_usd` 清空；暂停保留峰值（恢复后继续同一运行周期历史高水位；启动新周期时清空？`start`/`stop` 清空，`pause/resume` 保留）。
- 全局 Kill Switch：`POST /api/emergency/kill-all` 对当前 `running`/`paused` 任务并行调用 `lifecycle.stop(id,{closePositions:true})`；返回每个任务结果（taskId, status, closeError）与成功/失败统计。失败不互相阻断；需要 JSON（无 body 可空）及既有安全中间件。UI 顶栏/任务页提供二次确认按钮并显示结果摘要。
- 回撤触发与平仓失败写 `close_error`/告警；`closing` 失败仍保持现有恢复语义。

### 5. 跟单质量评估

- 新增 `QualityService.getQuality(taskId)`，SQL 聚合 `execution_logs`（可按全部历史或最近 N 条/天？默认聚合全部，返回 `sampleSize` 与 `windowStart/windowEnd`）：
  - `orderAttempts`：有 `order_qty` 且 result ∈ (filled, partial, failed) 的日志数；
  - `filledCount`、`partialCount`、`failedCount`、`skippedCount`；
  - `fillRate`：(filled + partial) / orderAttempts（无样本返回 null）；
  - `avgSlippageBps`：avg(CAST(slippage_bps AS REAL))（仅非空）；
  - `avgLatencyMs`、`p50LatencyMs`、`p95LatencyMs`（对非空 latency_ms 升序，最近秩法/线性插值明确：使用 nearest-rank `ceil(p*n)-1` 更稳定；返回整数）；
  - `avgFillPx`? 不必要；`latestLogAt`。
- 路由 `GET /api/tasks/:id/quality`；控制台新增「质量」页签，任务下拉 + 卡片（成交率、平均滑点、P50/P95 延迟、样本数）与最近耗时/滑点分布条，提示"样本 < 10 时仅供参考"。
- 阈值展示为中性信息，不自动禁用任务。

### 6. 告警通道与事件接入

- 配置新增 `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID`、`ALERT_WEBHOOK_URL`（均空 = 关闭）、`ALERT_TIMEOUT_MS` 默认 3000、`ALERT_THROTTLE_MS` 默认 60000。
- 新模块 `AlertNotifier`：
  - `notify(event: AlertEvent { key, severity, title, message, details? })` 返回 Promise<void>，永不向调用方抛出；
  - 同类 key 在 throttle 窗口内只发送一次（内存表）；`now` 可注入；
  - 通道：配置了 Telegram token+chat 则 POST `https://api.telegram.org/bot<token>/sendMessage`；配置 webhook 则 POST JSON；使用注入 fetch + AbortSignal timeout；消息文本与 details 经过脱敏（不记录 token/webhook/私钥）；
  - 无通道时 no-op；`recentEvents` 可选内存队列供测试；日志只记 event key 不发敏感 URL。
- 接入事件：
  - `TaskRunner`：回撤熔断、订单 `rejected` 且 failureKind `auth`/`api`（每任务+币种+类型受 60s 去重）、持续偏差 >90s；
  - `CopyRuntime`：WS 断连超过 60s、25s tick 墙钟间隔 >45s 的 `SYSTEM_STALL`（同时强制 hub 重连并全量标记 dirty）。
  - `TaskLifecycleService`：平仓失败 `close_error`。
- 偏差持续 >90s：在 `TaskRunner` 维护/持久化？使用 `CopyRuntime` 注入的 `deviationTracker` 或在 `TaskRunner` 进程内 Map 按 `(taskId,coin)` 记录首次发现偏差且本轮未能达成目标的时间。简化：在 `RoundContext` 结算后，对 `plan` 中 `target != follower` 且本轮未提交成功腿（skipped/backoff/failed/aborted）的币种记录；若相同币种偏差连续存在且 `now - since >= 90_000` 发告警一次并清除/冷却；新对账目标达成时清除。使用 TaskRunner 每实例 Map（随 lifecycle runner 存活；重启重置可接受）并在 outcome 中返回偏差信息。

### 7. API Wallet 临期、Stall 与备份

- ExchangePort 新增 `getAgentExpiry(walletAddress: string, signerAddress: string): Promise<number | null>`：若 signer 是钱包所有者本身返回 null；否则调用 `extraAgents({user: ownerAddress})` 找到 signer 的 `validUntil`（毫秒）；未找到/无期限返回 null 或过期时间（已过期仍返回时间戳）。HLAdapter 复用 owner 解析逻辑（`userRole` 判断主/子账户）。实现注意 mock 方法需兼容（用可选方法? 接口新增会让全部 fake ExchangePort 测试需加方法，很多测试类需要补；可定义为可选 `getAgentExpiry?` on ExchangePort，HLAdapter实现；运行时检查存在）。决定：ExchangePort 可选方法，避免破坏所有测试 fake。
- `WalletHealthMonitor`（可集成 Runtime 或新服务，在 index 使用）：
  - 每 `healthCheckIntervalMs` 默认 60s，遍历所有钱包，调用 `getAgentExpiry`；若 `validUntil - now <= 48h` 发告警 `agent_expiry`（key 含 walletId，限频即可；过期也告警）；失败仅记录 debug/warn，不崩溃；`checkNow()` 可测。
  - 防止重复查询过频；单次检查超时由 adapter timeout 保证。
- `CopyRuntime` 墙钟卡顿：记录每次 `periodicTick` 实际 `now()`；若间隔 > `stallThresholdMs`（默认 45_000）发 `SYSTEM_STALL` 告警、调用 `hub.forceReconnect()`（新增公开方法，关闭当前 socket 触发重连/reconnect 回补）并给所有活跃任务 markDirty。
- WS 断连：`LeaderDataHub` 增加 `isConnected` 与 `connectedSince/disconnectedSince` 或 runtime 追踪 `hub.isConnected`：每个 tick 如果存在活跃订阅且 `!hub.isConnected`，记录首次断连时间；超过 60s（默认 `wsOutageAlertMs`）告警 `WS_DISCONNECTED` 一次；恢复连接清除。`isConnected` = socket && readyState === 1 且未 closed。为测试可注入 `now`。
- 备份 `BackupService`：
  - `dataDir` 默认生产 `dataDir/backups`，env `BACKUP_DIR` 可覆盖（相对进程工作目录或绝对）、`BACKUP_RETENTION_DAYS` 默认 7、`BACKUP_INTERVAL_MS` 默认 1h 检查一次，首次启动若距最近备份超过 24h 则立即备份。生产 index 创建并 `start()`；测试可传 `enabled:true` + 临时目录 + `now` + `runBackupNow()`。
  - 实现：`mkdir(dir,{recursive:true,mode:0o700})`；文件名 `app-YYYYMMDD-HHmmss.db`；先删除同名临时/目标；执行 `VACUUM INTO '<escaped tmp path>'`，再 `chmod 0o600` + `rename`；重启/失败不破坏旧备份；prune 过期文件（仅匹配 `app-*.db` 且超过 retention days）。SQL 路径转义单引号。
- 密钥分离提示：index 启动时若 `ENCRYPTION_KEY` 未显式配置（使用自动本地密钥）记录 warn 结构化日志并提示文档；`ACCESS_PASSWORD` 空也 warn（不阻止启动，避免默认验收噪音？日志级别 warn 只在生产启动出现；可接受）。README 补充操作说明。Docker file/compose 保持默认。

### 8. 配置/兼容与测试

- 新任务字段 API 接受可选/null：`sizingMode?: "fixed_ratio"|"equity_ratio"` 默认 fixed_ratio；`maxTotalNotionalUsd?: string|number|null`；`coinWhitelist?: string[]|null`；`coinBlacklist?: string[]|null`；`maxPriceDriftPct?: string|number|null`（校验 [0,1) 或 >0? 用 0–1，0 关闭/不允许? 允许 >=0 且 <1）；`maxDrawdownPct?: string|number|null`（(0,1)）。变更 null 表示清空。响应返回规范化值（数组/字符串/null）；默认旧客户端不传时字段为默认/null，完全兼容。
- 新增测试文件：`v2Migration.test.ts`、`equitySizing.test.ts`、`riskControls.test.ts`、`quality.test.ts`、`alerts.test.ts`、`backup.test.ts`、`emergency.test.ts`、`walletHealth.test.ts`、`runtimeStall.test.ts` 或合并；更新已有测试 fake 实现可选方法。前端 typecheck/build 与手工模拟 API 验证。
- 所有新增逻辑默认关闭/无配置时不影响 V1 177 个测试。

## Risks / Trade-offs

- 权益比例需要 Leader 账户净值；部分极端响应缺失时安全中止一轮，避免错误目标。
- 防追高依赖 WS 最近成交参考价，重启初期无参考价时回退 Leader 开仓均价；不会因缺少状态阻止正常启动同步。
- 每日备份使用 `VACUUM INTO` 同步执行可能短暂阻塞写入（单用户数据量小）；放在启动/定时低频任务，测试验证一致性。
- 告警网络失败不得阻塞对账：所有 HTTP 异步 fire-and-forget/等待但捕获超时（≤3s）？若在 TaskRunner 内 await 告警可能拖慢主链路；设计 `notify` 内部不等待外部请求（fire-and-forget 并捕获）或由调用方 `void`；提供 `flush` 供测试。选择：`notify` 返回 Promise 但内部将发送排入串行队列并使用超时，调用方 `void alerts.notify(...)` 不阻塞交易；测试可 await `flush()`。
