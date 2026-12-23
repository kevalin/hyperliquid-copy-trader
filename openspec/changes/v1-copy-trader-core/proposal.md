## Why

需要把现有的 638 行设计与题目要求落成一个可验收的个人版 Hyperliquid 永续合约跟单系统：单用户、多钱包并行、主网可跟单、`docker compose` 一键启动，并且私钥不泄露、异常读取不误平仓、重启后可恢复。当前仓库只有题目和方案文档，没有实现。

## What Changes

- 从零实现 F1–F5：钱包管理、跟单任务、钱包看板、跟单对比、执行日志，覆盖 AC-01～AC-20 与核心健壮性。
- 采用状态收敛型跟单引擎：WS 成交、定时对账、参数变更、启动恢复与停止平仓最终都走同一条“读取真相 → 计算目标 → 调仓”路径。
- 新增持久化订单意图 `order_intents`：同一 `(wallet, coin)` 最多一个非终态意图；订单结果未知时按 `cloid` 查证，禁止基于旧仓位盲目重下。
- 采用 per-wallet `ReconcileCoordinator`：钱包内先执行已知风险减仓，再串行提交开/加仓；新到达的减仓不受开仓队列阻塞。
- “只跟新单”锁定以 HL 服务器时间为基线，以最新 leader 仓位归零为权威解锁；已知限制是停机期间平仓又重开且重启时已非零的币种保持锁定。
- 持久化 `closing` 停止平仓阶段：先等待未决订单落定，再只平跟随币种；进程崩溃后可恢复，失败或未知不伪装为已停止干净。
- Docker 一键启动、SQLite 持久化、AES-256-GCM 私钥加密、访问控制、共享 leader 行情数据、单例 Nonce 与纯逻辑单元测试。
- 不实现 README Phase 5 的实盘增强包；作为第二期演进，避免扩大 V1 验收风险。

## Capabilities

### New Capabilities

- `wallet-management`: 新增、编辑、删除多个 follower 钱包，校验主账户/子账户/API Wallet 角色，加密保存且永不回显私钥。
- `copy-task-lifecycle`: 每个钱包绑定一个跟单任务，支持启动、暂停、恢复、停止保留/平仓、`closing` 恢复、参数变更与 leader/模式切换约束。
- `copy-engine`: 目标仓位与精度计算、只跟新单锁定/解锁、IOC 下单与反手、持久化订单意图、结果未知处理、钱包级两阶段调度与异常隔离。
- `monitoring-console`: 钱包看板、跟单对比和执行日志的数据口径、分页筛选与前端刷新行为。
- `operations-security`: 一键 Docker 启动、持久化与重启恢复、网络与访问安全、共享行情与限频、结构化日志及测试要求。

### Modified Capabilities

（无；当前项目没有既有 spec。）

## Impact

- 新增 `server/`、`web/`、`Dockerfile`、`docker-compose.yml`、`.env.example`、单元测试与构建脚本。
- 新增 SQLite 存储：钱包、跟单任务、锁定币种、跟随币种、执行日志，以及持久化订单意图。
- 新增 REST API 与同源前端控制台；对外依赖 Hyperliquid 主网/测试网 API 与 WebSocket。
- 测试网 `cloid` 行为探针（去重范围、`unknownOid` 后重放、超时归因）作为实现前的验证门槛，结果决定不确定订单的查询/重放窗口。
- 实盘增强包（净值比例、总敞口、回撤熔断、白/黑名单、告警、备份等）不在本次变更内。
