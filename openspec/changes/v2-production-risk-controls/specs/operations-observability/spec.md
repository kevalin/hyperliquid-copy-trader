## Purpose

定义 V2 实盘运维与可观测能力：跟单质量统计、可选主动告警、API Wallet 临期预警、卡顿与 WS 断连检测、SQLite 每日热备及主密钥分离指引。

## ADDED Requirements

### Requirement: 跟单质量统计 API

系统 MUST 提供 `GET /api/tasks/:id/quality`，对指定任务历史执行日志聚合返回：`orderAttempts`、`filledCount`、`partialCount`、`failedCount`、`skippedCount`、`fillRate`、`avgSlippageBps`、`avgLatencyMs`、`p50LatencyMs`、`p95LatencyMs`、`sampleSize`、`updatedAt`。`fillRate` MUST 按 `(filled + partial) / orderAttempts` 计算，无下单样本时为 `null`；延迟分位数 MUST 基于非空 `latency_ms` 使用明确分位算法；滑点仅统计非空值；任务不存在 MUST 返回 404。

#### Scenario: 多笔成交统计
- **WHEN** 任务有 4 笔订单日志（2 filled、1 partial、1 failed）且延迟分别为 100/200/300/400ms，滑点 1/2/3/4bps
- **THEN** `orderAttempts=4`、`fillRate=0.75`、`avgSlippageBps=2.5`、`p50LatencyMs` 与 `p95LatencyMs` 为按声明算法计算出的整数，且包含跳过样本计数但不计入成交率分母

#### Scenario: 无样本任务
- **WHEN** 任务没有执行日志
- **THEN** 返回零计数、`fillRate=null`、`avg*`/分位数为 null，不报错

### Requirement: 跟单质量评估控制台

控制台 MUST 新增「质量」视图：可选择任务，展示成交率、平均滑点 bps、P50/P95 延迟、样本数与最近统计时间，并说明样本不足阈值（<10）时仅供参考。数据 MUST 自动刷新且失败时显示可理解错误/保留旧数据。

#### Scenario: 查看质量页
- **WHEN** 用户打开质量页并选择有成交日志的任务
- **THEN** 页面展示上述指标与可读单位，样本不足时显示提示，切换任务后数据更新

### Requirement: 可选主动告警通道

系统 MUST 支持通过环境变量配置 Telegram Bot（`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`）与/或通用 `ALERT_WEBHOOK_URL`。未配置通道时告警 MUST 静默 no-op。配置后系统 MUST 以不阻塞交易主链路的方式发送结构化告警，失败与超时 MUST 被捕获且不影响对账/下单；相同事件 key 在 `ALERT_THROTTLE_MS`（默认 60000ms）内 MUST 只发送一次。告警内容与日志 MUST NOT 泄露私钥、告警 token 或完整 webhook URL。

#### Scenario: 熔断触发告警
- **WHEN** 配置了 webhook 且任务触发回撤熔断
- **THEN** webhook 收到包含事件类型、任务、原因与数值摘要的 JSON；相同事件在 60 秒内不重复发送

#### Scenario: 告警失败隔离
- **WHEN** 告警通道超时或返回 500
- **THEN** 对账/平仓流程继续完成，告警模块不向调用方抛出未捕获错误

#### Scenario: 未配置通道
- **WHEN** 所有告警配置为空
- **THEN** 系统不发起任何外部告警请求，正常启动与运行

### Requirement: 关键风险与运维事件告警

系统 MUST 在以下事件触发告警：回撤熔断、订单被拒且失败分类为 `auth` 或 `api`、跟随目标偏差持续超过 90 秒未修复、WebSocket 断连超过 60 秒、API Wallet 授权 48 小时内到期（含已过期）、以及周期循环墙钟卡顿（间隔超过阈值，默认 45 秒）。事件告警 MUST 受同类 key 节流，并在事件恢复后允许再次提醒。

#### Scenario: 拒单告警
- **WHEN** Follower 下单被交易所拒绝且分类为 `api`（如保证金不足）
- **THEN** 发出 `order_rejected` 告警并包含任务、币种、原始拒绝原因摘要，不包含私钥/签名

#### Scenario: 持续偏差告警
- **WHEN** 某币种目标与 Follower 实际仓位偏差持续超过 90 秒仍未修复
- **THEN** 发出一次 `deviation_persistent` 告警；偏差修复后跟踪状态清除

### Requirement: API Wallet 临期检测与运行监控

系统 MUST 定期检查各钱包签名密钥对应的授权 Agent 有效期，若签名者不是钱包所有者且授权在 48 小时内到期或已过期，MUST 发出告警。授权无法读取时 MUST 记录非致命日志并继续下一周期。系统 MUST 在周期循环检测到实际间隔显著超过计划间隔（默认 25s 计划 / 45s 阈值）时记录 `SYSTEM_STALL`、强制 WebSocket 重连并对活跃任务触发补漏对账；WebSocket 断连持续超过 60 秒 MUST 发出告警。

#### Scenario: 临期 API Wallet
- **WHEN** 某钱包签名私钥是授权 Agent，`validUntil` 距离当前时间 24 小时
- **THEN** 监控发出 `agent_expiry` 告警；若签名私钥是主账户自身则不告警

#### Scenario: 宿主机卡顿恢复
- **WHEN** 定时循环上次执行距当前超过 45 秒
- **THEN** 发出 `SYSTEM_STALL` 告警、强制关闭当前 WS 连接触发重连与 catch-up，并对所有活跃任务标记待对账

#### Scenario: WS 断连告警
- **WHEN** 活跃订阅的 WebSocket 持续未连接超过 60 秒
- **THEN** 发出 `WS_DISCONNECTED` 告警，恢复连接后重置断连计时

### Requirement: SQLite 每日自动热备

系统 MUST 支持每日 SQLite 在线热备：默认备份目录为数据目录下 `backups/`（可由 `BACKUP_DIR` 覆盖），文件权限 `0600`，目录权限受限；启动时若距最近成功备份超过 24 小时或不存在备份则执行一次，之后定期检查（默认 1 小时）。备份 MUST 使用一致快照（`VACUUM INTO` 或等价在线备份）并通过临时文件 + 原子重命名生成；MUST 仅保留最近 `BACKUP_RETENTION_DAYS`（默认 7）天的匹配备份文件。备份失败 MUST 记录错误但不阻止服务启动/运行，且不得破坏旧备份。

#### Scenario: 首次启动生成热备
- **WHEN** 服务首次启动且备份目录为空
- **THEN** 生成一个 `app-*.db` 权限 0600 的有效 SQLite 备份，包含当前数据

#### Scenario: 保留策略清理旧备份
- **WHEN** 备份目录存在超过保留天数的旧备份和未过期备份
- **THEN** 仅删除匹配命名的过期备份，保留期内与其它文件不受影响

#### Scenario: 备份失败不影响主服务
- **WHEN** 备份目录不可写或 SQL 失败
- **THEN** 记录脱敏错误日志，服务继续运行且已有备份保持完整

### Requirement: 主密钥分离与密钥安全运维指引

系统 MUST 在启动时检测是否使用自动生成的本地主密钥（未显式提供 `ENCRYPTION_KEY`）并在结构化日志中发出不含密钥内容的警告；README 与 `.env.example` MUST 说明生产环境显式注入/离线备份 `ENCRYPTION_KEY`、开启 `ACCESS_PASSWORD`、告警与备份变量含义。自动密钥文件权限、私钥加密零泄露约束 MUST 保持有效。

#### Scenario: 自动本地密钥警告
- **WHEN** 未配置 `ENCRYPTION_KEY` 启动服务
- **THEN** 日志出现主密钥分离警告，但不包含任何密钥字符；配置 `ENCRYPTION_KEY` 后不出现该警告

#### Scenario: 文档与环境变量一致
- **WHEN** 用户查看 `.env.example` / README 配置 V2
- **THEN** 文档列出的告警、备份、风控环境变量与代码解析一致，且示例不含真实密钥或 Webhook/Tokens
