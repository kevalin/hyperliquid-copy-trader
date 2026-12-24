## Why

V1 已完成个人版多钱包跟单、锁定/调度/订单意图、REST API 与控制台，但 README 第 9 节明确延后的六项实盘增强仍缺失：净值比例跟单、总敞口与币种/追高保护、回撤熔断与一键紧急全平、跟单质量评估、主动告警与失效/卡顿检测、密钥分离与自动热备。实盘长期无人值守时，这些能力用于控制账户杠杆风险、缩短故障响应时间并保留可恢复备份。

## What Changes

- 任务配置新增默认关闭/不限的 V2 风控字段：`sizingMode`（`fixed_ratio` / `equity_ratio`）、`maxTotalNotionalUsd`、`coinWhitelist`、`coinBlacklist`、`maxPriceDriftPct`、`maxDrawdownPct`；SQLite 通过兼容迁移为既有数据库新增列，不破坏 V1 数据与默认行为。
- `equity_ratio` 使用 `followerEquity / leaderEquity × ratio(风险系数)` 动态计算本轮有效比例；任一净值不可用时安全中止，不误算目标、不误平仓。
- 增加单钱包总名义敞口门控（减仓优先释放额度，开/加仓在提交前按最新账户重算）、币种白/黑名单过滤与基于 Leader 最近成交价的防追高偏离保护。
- 追踪任务运行期高水位净值；触发最大回撤时停止任务、暂停开/加仓、走既有 3 次重试平仓流程并发出告警。新增 `POST /api/emergency/kill-all` 与控制台二次确认按钮。
- 新增 `GET /api/tasks/:id/quality` 与控制台「质量」页，聚合成交率、平均滑点 bps、P50/P95 延迟与样本数，辅助识别不适合跟随的高频 Leader。
- 新增可选告警通道（Telegram Bot / 通用 Webhook）、60 秒同类去重限频、关键事件接入（熔断、拒单、偏差持续 >90 秒、WS 断连 >60 秒、API Wallet 48h 临期、周期卡顿时钟跳变）；所有通道未配置时保持静默。
- 增加周期任务检测 API Wallet 临期、Wall-clock stall 检测与强制 WS 重连补漏；新增 SQLite 每日热备（`VACUUM INTO` + 保留策略）与主密钥/环境分离启动提示。
- 控制台新增任务配置项、紧急全停入口与质量评估页；README/.env.example 更新 V2 配置、限制与运维说明。

## Capabilities

### New Capabilities

- `risk-controls`：净值比例跟单、总敞口/币种/防追高保护、高水位回撤熔断与全局紧急全平。
- `operations-observability`：跟单质量统计、Telegram/Webhook 告警、API Wallet 临期与卡顿检测、SQLite 每日热备与密钥分离运维指引。

### Modified Capabilities

（无；V1 变更中的既有行为必须保持默认兼容。）

## Impact

- 服务端：SQLite 兼容迁移、calculator、exchange 适配/WS、TaskRunner、TaskLifecycle、Runtime、TaskService/Routes、新增 QualityService、AlertNotifier、BackupService、Health/Recovery 监控。
- 前端：任务表单/卡片新增风控字段、顶部紧急全停、质量评估页与导航。
- 配置：`.env.example` 新增告警与备份变量，默认留空/默认关闭；不引入 Redis/MQ/外部数据库。
- 风险：V2 所有增强默认旁路（`fixed_ratio`、上限/阈值 `null`、告警/备份关闭或本地默认），确保 V1 行为与离线测试保持通过。
