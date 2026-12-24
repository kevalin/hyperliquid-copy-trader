# Hyperliquid 个人版跟单系统（Hyperliquid Copy Trader）

[![CI](https://github.com/kevalin/hyperliquid-copy-trader/actions/workflows/ci.yml/badge.svg)](https://github.com/kevalin/hyperliquid-copy-trader/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-24.x-5FA04E?logo=node.js&logoColor=white)](.nvmrc)

单用户、自托管的 Hyperliquid 永续合约跟单 Web 应用：在本地用浏览器管理多个自有钱包（Follower），按比例跟随一个或多个 Leader 地址的主永续合约交易。  
单个 Node.js 容器 + SQLite，零外部数据库 / Redis / MQ 依赖，可通过 `docker compose` 一键启动。

> **当前实现状态（V1 核心 + V2 实盘增强）**  
> F1–F5、AC-01～AC-20 对应的核心逻辑、持久化、API、控制台与自动化测试已实现；V2 生产风控与运维增强（净值比例、钱包级风控、回撤熔断、紧急全停、质量评估、告警、临期/卡顿/WS 监控、SQLite 热备与密钥分离提示）已接入且默认兼容 V1。实时/主网验收与测试网 `cloid` 探针仍受测试钱包资金限制，详见「9. 已知限制、验收进度与未实现项」。

> **UI 视觉方向（用户显式偏好）**  
> 控制台采用 **Linear 参考**的深色工作台语言：近黑中性画布、发丝边框、8px 卡片、紧凑 11–13px 数据字阶与 indigo 强调色。该偏好显式覆盖早期青绿/蓝灰「冷静对账工作台」方向；取舍是更弱的卡片边界与更高的桌面信息密度，并以文字化状态、可读对比度（正文 ≥4.5:1）、≥3:1 控件边界/焦点环、44px 移动触控目标和完整字段移动记录卡补足可用性。详见 `docs/ui/hyperliquid-copy-console-design-spec.md`。

---

## 目录

- [界面预览（Mock 数据）](#界面预览mock-数据)
1. [范围与核心功能](#1-范围与核心功能)
2. [快速启动](#2-快速启动)
3. [技术栈与代码结构](#3-技术栈与代码结构)
4. [架构与数据流](#4-架构与数据流)
5. [跟单规则与实现细节](#5-跟单规则与实现细节)
6. [HTTP API 与访问控制](#6-http-api-与访问控制)
7. [持久化与安全设计](#7-持久化与安全设计)
8. [测试与验证](#8-测试与验证)
9. [已知限制、验收进度与未实现项](#9-已知限制验收进度与未实现项)
10. [实际投入时间](#10-实际投入时间)
11. [安全披露与许可](#11-安全披露与许可)

---

## 界面预览（Mock 数据）

> 以下截图由本地 mock API 生成，仅用于展示界面与交互状态；所有地址、余额、任务、持仓与日志均为演示数据，不包含真实密钥、账户或资金信息。

### 桌面端（1280×900）

![钱包看板 Mock 数据](docs/screenshots/desktop-dashboard.png)

| 钱包管理 | 跟单任务 |
| :---: | :---: |
| ![钱包管理 Mock 数据](docs/screenshots/desktop-wallets.png) | ![跟单任务 Mock 数据](docs/screenshots/desktop-tasks.png) |
| **跟单对比** | **跟单质量** |
| ![跟单对比 Mock 数据](docs/screenshots/desktop-comparison.png) | ![跟单质量 Mock 数据](docs/screenshots/desktop-quality.png) |

![执行日志 Mock 数据](docs/screenshots/desktop-logs.png)

### 移动端（390×844 @2x）

| 任务页 | 看板页 | 对比页 |
| :---: | :---: | :---: |
| ![移动端任务页](docs/screenshots/mobile-tasks.png) | ![移动端看板页](docs/screenshots/mobile-dashboard.png) | ![移动端对比页](docs/screenshots/mobile-comparison.png) |

---

## 1. 范围与核心功能

| 编号 | 功能 | 已实现能力 |
| :--- | :--- | :--- |
| **F1** | 钱包管理 | 新增 / 编辑 / 删除多个 Follower 钱包；保存时调用 HL `userRole` 校验主账户 / 子账户 / API Wallet 角色；私钥仅写入时提交，AES-256-GCM 加密落库，接口与页面永不回显 |
| **F2** | 跟单任务 | 每个钱包一个任务，配置 Leader、模式（`sync` 同步持仓 / `new_only` 只跟新单）、比例、单币种名义上限、最大杠杆、最大滑点；支持启动 / 暂停 / 恢复 / 停止（保留仓位） / 停止并平仓；运行中参数热更新立即对账 |
| **F3** | 钱包看板 | 余额（账户总价值 / 可提现 / 已用保证金 / 现货 USDC）、当前仓位、当前挂单、成交历史；5 秒自动刷新，支持时间筛选与分页；兼容标准账户、统一账户与子账户口径 |
| **F4** | 跟单对比 | 按币种汇总 `Leader 持仓 ∪ 跟随集合 ∪ 锁定集合`，展示 Leader 仓位、目标仓位、Follower 实际仓位、偏差与锁定标记 |
| **F5** | 执行日志 | 每次实际动作与跳过均落库：触发来源、币种、前后仓位、方向/数量、结果、原因、延迟、滑点与 `cloid`；支持按任务 / 钱包 / 币种 / 结果 / 触发来源筛选分页 |

**V2 实盘增强（默认关闭/兼容 V1）**：

| 能力 | 说明 |
| :--- | :--- |
| 净值比例跟单 | `sizingMode=equity_ratio` 按 Follower/Leader 净值 × 风险系数动态算有效比例；净值不可用时安全中止本轮（`equity_unavailable`），不误平仓 |
| 钱包级风控 | 单钱包总敞口上限（按最新标记价重算，超限只阻止增加风险腿）、币种白/黑名单（黑名单优先，过滤币种仅允许减仓）、防追高（相对于 Leader 最近成交价/entryPx 的不利偏移阈值） |
| 回撤熔断与紧急全停 | 持久化高水位 `peak_equity_usd`，回撤达到阈值触发 `max_drawdown_breaker`、写审计日志、自动停止并平仓；`POST /api/emergency/kill-all` 并行停止全部 running/paused 任务并平仓，控制台顶栏提供二次确认入口 |
| 质量评估 | `GET /api/tasks/:id/quality` 聚合历史执行日志的成交率、平均滑点、平均/P50/P95 延迟与样本计数；控制台「质量」页签自动刷新并提示样本 <10 仅供参考 |
| 告警与运维监控 | 可选 Telegram/Webhook 告警（超时/失败隔离、按事件 key 节流、内容与日志脱敏）；API Wallet 授权 48h 临期/过期告警；周期循环卡顿 >45s 告警并强制重连补漏；WS 断连 >60s 告警；SQLite `VACUUM INTO` 每日热备（启动补备 + 7 天清理）与主密钥分离警告 |

**明确不做**：注册登录与多用户、充提/划转、现货与 HIP-3 市场跟单、跨机器的分布式协调。

---

## 2. 快速启动

### 2.1 Docker Compose（全新机器）

前置条件：仅需 Docker 与 Docker Compose。

```bash
cp .env.example .env
docker compose up -d --build
```

启动后访问：

- Web 控制台：<http://127.0.0.1:3000>
- 健康检查：<http://127.0.0.1:3000/api/health>
- 日志：`docker compose logs -f`

`docker-compose.yml` 默认把端口绑定在宿主 `127.0.0.1:3000`，数据卷 `hl-data` 挂载到容器 `/app/data`（SQLite 数据库、主密钥文件与默认备份目录 `/app/data/backups`）。容器内以非 root `node` 用户运行，`HEALTHCHECK` 在配置了 `ACCESS_PASSWORD` 时也会携带 Basic 认证凭据，因此开启密码后健康检查仍能通过。`.env` 中的告警与备份变量已透传到容器：未配置告警通道时告警为静默 no-op；首次启动会在数据卷内生成一份 SQLite 热备。

### 2.2 环境变量（`.env`）

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HL_NETWORK` | `mainnet` | `mainnet` 或 `testnet`；切换后需重启容器 |
| `PORT` | `3000` | Compose 映射到宿主机的端口（容器内固定监听 3000） |
| `ENCRYPTION_KEY` | 空 | 32 字节（64 位十六进制）AES-256 主密钥。留空时首次启动自动生成并保存到 `/app/data/.master.key`（权限 `0600`），并记录脱敏的主密钥分离警告；建议显式注入并离线备份，使主密钥与数据卷分离 |
| `ACCESS_PASSWORD` | 空 | 可选 HTTP Basic Auth 访问密码；配置后保护所有页面与 `/api/*`，并对失败尝试渐进限速；留空时启动日志记录警告 |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | 空 | 可选 Telegram 告警通道，两者需同时配置；留空不启用 |
| `ALERT_WEBHOOK_URL` | 空 | 可选通用 Webhook 告警通道（POST JSON）；留空不启用 |
| `ALERT_TIMEOUT_MS` | `3000` | 单次告警 HTTP 请求超时毫秒数（100–30000） |
| `ALERT_THROTTLE_MS` | `60000` | 相同事件 key 的告警节流窗口毫秒数（0–3600000） |
| `BACKUP_DIR` | 空（默认 `data/backups`） | SQLite 热备目录；相对路径按进程工作目录解析，Compose 默认落在数据卷 `/app/data/backups` |
| `BACKUP_RETENTION_DAYS` | `7` | `app-YYYYMMDD-HHmmss.db` 备份保留天数，超期匹配文件自动清理 |
| `BACKUP_INTERVAL_MS` | `3600000` | 备份检查周期毫秒数（1000–86400000）；启动时若最近备份超过 24h 或不存在则立即补备 |
| `HOST` | `127.0.0.1` | 本地直接运行时的监听地址；Docker Compose 内固定为 `0.0.0.0`（宿主机发布端口仍绑定 `127.0.0.1`） |

`.env.example` 不包含任何真实密钥。

### 2.3 本地开发

```bash
npm ci
npm run dev          # 同时启动服务端（3000）与 Vite 前端（5173，/api 代理到 3000）
# 或
npm run build && npm run start --workspace @hl-copy-trader/server   # 构建后由服务端同源托管 web/dist
```

常用校验命令：

```bash
npm run typecheck    # server + web TypeScript 检查
npm test             # 服务端 Vitest 离线测试
npm run build        # 编译 server 与构建 web 静态资源
```

---

## 3. 技术栈与代码结构

| 层 | 选型 |
| :--- | :--- |
| 运行时 | Node.js 24（`node:24-alpine`），全局 WebSocket、内置 `node:sqlite` |
| 后端 | Fastify 5、`@fastify/static`、Zod 4、Pino 10、`decimal.js` |
| 交易所 | `@nktkas/hyperliquid`、`viem`（EIP-712 签名） |
| 前端 | Vite 8、React 19、手写 CSS（无 UI 框架、无 Tailwind） |
| 存储 | SQLite（WAL + `synchronous=FULL` + `busy_timeout=5000`），4 秒看板 / 8 秒成交查询缓存 |
| 测试 | Vitest 5，假交易所 / 假时钟 / 内存 SQLite，全离线运行 |

```text
server/src/
├── index.ts / app.ts / config.ts / context.ts / crypto.ts / logger.ts / startupWarnings.ts
├── alerts/          alertNotifier.ts（Telegram / Webhook、超时、节流、脱敏）
├── db/              schema.ts、database.ts、index.ts（事务封装 + V2 幂等迁移）
├── http/            errors.ts、security.ts（Basic Auth / 限速 / Host / Origin / JSON / no-store）
├── exchange/        types.ts、hlAdapter.ts、nonceManager.ts、rateLimiter.ts、
│                    marketCache.ts、leaderHub.ts
├── engine/          calculator.ts（纯函数）、orderIntents.ts、orderBackoff.ts、
│                    coinSets.ts、reconcileCoordinator.ts、walletScheduler.ts、
│                    taskRunner.ts、taskLifecycle.ts、startup.ts、runtime.ts、
│                    executionLogs.ts、latency.ts、riskConfig.ts、priceReferenceStore.ts
├── services/        walletService.ts、taskService.ts、dashboardService.ts、
│                    comparisonService.ts、executionLogService.ts、
│                    emergencyService.ts、qualityService.ts、backupService.ts、
│                    walletHealthMonitor.ts
└── routes/          wallets.ts、tasks.ts、dashboard.ts、comparisonLogs.ts、
                     emergency.ts、quality.ts

web/src/
├── App.tsx          控制台壳层、导航、参考数据轮询与紧急全停二次确认弹窗
├── api.ts           fetch 封装、V2 类型与错误文案映射
├── format.ts        时间 / 金额 / 标签格式化
├── ui.tsx           通用提示与状态徽章
├── panels/          WalletsPanel、TasksPanel、DashboardPanel、
│                    ComparisonPanel、LogsPanel、QualityPanel
└── styles.css       响应式样式（390×844 移动端与桌面端）

server/tests/        36 个测试文件，覆盖计算器、加密、DB（含 V1→V2 迁移）、日志、
                     限频、缓存、WS 中枢、意图状态机、回执解析、调度、锁定集合、
                     退避、V2 风控（净值/币种过滤/总敞口/防追高/回撤熔断）、
                     TaskRunner、生命周期、启动恢复、Runtime 卡顿/WS 告警、
                     质量聚合、紧急全停、告警器、临期监控、热备、启动告警与全部 HTTP API
```

---

## 4. 架构与数据流

### 4.1 组件拓扑

```mermaid
flowchart TD
    Browser["React 控制台（同源托管）"]
    API["Fastify HTTP API + 安全中间件"]
    SVC["Services：Wallet / Task / Dashboard / Comparison / Logs / Quality / Emergency"]
    LIFE["TaskLifecycleService（每任务串行锁）"]
    RUNNER["TaskRunner（单任务对账 + V2 风控门控）"]
    COIN["CoinSetManager（locked / followed）"]
    CALC["calculator 纯函数（目标 / 净值比例 / 调仓）"]
    SCHED["WalletScheduler（先减仓后加仓）"]
    INTENT["OrderIntentManager（SQLite 持久化意图）"]
    ADAPTER["HLAdapter"]
    HUB["LeaderDataHub（共享 1 条 WS）"]
    RT["CopyRuntime（WS 成交触发 + 25s 定时 + 卡顿/断连监控）"]
    COORD["ReconcileCoordinator（200ms 防抖 / 600ms 上限）"]
    ALERTS["AlertNotifier（Telegram / Webhook）"]
    BACKUP["BackupService（VACUUM INTO 热备）"]
    HEALTH["WalletHealthMonitor（Agent 48h 临期）"]
    DB[("SQLite WAL + backups/")]
    HL["Hyperliquid Info / Exchange / WS"]

    Browser -->|"REST /api"| API --> SVC
    SVC --> LIFE
    SVC --> DB
    LIFE --> RUNNER
    RUNNER --> COIN --> DB
    RUNNER --> CALC
    RUNNER --> SCHED --> INTENT --> ADAPTER --> HL
    ADAPTER --> DB
    HUB --> RT --> COORD --> RUNNER
    RUNNER --> HUB
    RUNNER --> ADAPTER
    INTENT --> DB
    RUNNER --> DB
    RT --> ALERTS
    RUNNER --> ALERTS
    LIFE --> ALERTS
    HEALTH --> ALERTS
    HEALTH --> HL
    BACKUP --> DB
```

### 4.2 一条对账调用链

所有触发最终收敛到同一条「读最新真相 → 算目标 → 调仓」路径，不维护本地影子仓位或本地余额账本：

```mermaid
sequenceDiagram
    autonumber
    participant HL as Hyperliquid L1
    participant Hub as LeaderDataHub
    participant Coord as Runtime 和 Coordinator
    participant Run as TaskRunner
    participant Sched as WalletScheduler
    participant Int as OrderIntentManager
    participant Adp as HLAdapter
    participant DB as SQLite WAL
    participant Alert as AlertNotifier

    HL-->>Hub: WS userFills 增量推送 (过滤 isSnapshot)
    Hub->>Coord: 成交事件回调 (更新参考价与归零解锁检查)
    Note over Coord: 200ms 尾沿防抖 (600ms 最大等待)
    Coord->>Run: runReconcile(ws_fill 或 25s 定时)

    par 读取最新链上真相
        Run->>Adp: getLeaderPositions 读取 Leader 最新持仓与净值
    and
        Run->>Adp: getAccountState 读取 Follower 最新账户状态
    end
    Note over Run: 任一侧读取失败或超时则中止本轮，绝不误平仓

    Run->>DB: 更新 locked_coins 与 followed_coins
    Run->>Run: 检查高水位回撤 (触发熔断则异步 stop 并告警)
    Run->>Run: calculator 纯函数算单与 V2 风控门控

    alt Phase A 风险退出 (reduceOnly / 平仓 / 反手第一腿)
        Run->>Sched: 减仓快车道 (豁免退避，丢弃未发加仓)
        Sched->>Int: 持久化 prepared -> submitting
        Int->>Adp: placeIocOrder (cloid + 单例 Nonce)
        Adp->>HL: POST /exchange order
        HL-->>Adp: filled / partial / rejected / unknown
    else Phase B 增加风险 (开仓 / 加仓 / 反手第二腿)
        Run->>Sched: 按钱包门控串行入队
        Sched->>Run: replanIncrease 提交前重读最新状态与总敞口
        opt 首次开仓或反手换向
            Run->>Adp: updateLeverage (同步杠杆与全逐仓)
        end
        Sched->>Int: 持久化 prepared -> submitting
        Int->>Adp: placeIocOrder (cloid + 单例 Nonce)
        Adp->>HL: POST /exchange order
        HL-->>Adp: filled / partial / rejected / unknown
    end

    Int->>DB: 结算意图 (acked -> settled) 或保持 uncertain 待查证
    Run->>DB: 追加写入 execution_logs (含延迟、滑点、cloid)
    opt 鉴权或业务拒单 / 回撤熔断 / 偏差超 90s
        Run-->>Alert: 非阻塞节流告警 (脱敏)
    end
```

1. **触发来源**：
   - `LeaderDataHub` 收到某 Leader 的 `userFills` 增量成交 → 过滤 `isSnapshot` → 通过 `CopyRuntime` 监听器调用 `ReconcileCoordinator.markDirty(coin, ws_fill)`；
   - `ReconcileCoordinator` 按每任务 200ms 尾沿防抖 / 600ms 最大等待合并，flush 后调用 `TaskRunner.runReconcile({ triggerSource, triggeredAt })`；
   - `CopyRuntime` 每 25 秒对活跃任务触发 `timer` 对账；WS 重连后对相关任务触发补漏对账；实际 tick 间隔 >45s 触发 `SYSTEM_STALL` 告警、强制重连并全量补漏对账；WS 断连持续 >60s 触发 `WS_DISCONNECTED` 告警；
   - 启动时 `StartupService` 先恢复非终态订单意图，再并行恢复 `running` 对账与 `closing` 继续平仓；`BackupService` 在启动时补备；`WalletHealthMonitor` 启动并周期检查 API Wallet 临期；
   - 任务 `start` / `resume` / 运行中参数热更新 / `stop(closePositions)` 也会直接触发 `TaskRunner`。
2. **读取真相**：`TaskRunner` 从 `HLAdapter` 读取 Leader 最新持仓/杠杆与 Follower 最新账户状态；任一侧读取失败或超时（`8–10s` 硬超时）即中止本轮并记录 `skipped/failed`，**绝不将读取失败当成持仓为零去平仓**。
3. **币种集合与 V2 风控门控**：`CoinSetManager` 依据 Leader 仓位更新 `locked_coins` 与 `followed_coins`（见 5.6）；`TaskRunner` 每轮检查高水位回撤（达阈值则熔断中止本轮并异步停止平仓，见 5.12）；`equity_ratio` 模式按双方净值计算有效比例，净值不可用则安全中止本轮。
4. **纯函数算单**：`calculator.ts` 根据 `L_c`、`F_c`、有效比例、单币种名义上限、行情与 `szDecimals` 生成调仓 legs（开/加/减/平/两步反手，或跳过原因）；随后依次执行币种白/黑名单、防追高和钱包总敞口门控（见 5.11）。
5. **执行**：
   - `TaskRunner` 将 legs 交给 `WalletScheduler`：**Phase A** 先等所有 `reduceOnly` 减仓/平仓 leg 结束；**Phase B** 对开/加仓 leg 逐个重新读最新仓位与算单（`replanIncrease`）后再提交，避免同钱包多币种抢占保证金和重复下单；
   - 反手拆成 `flip_close`（reduceOnly 平旧仓）→ `syncLeverage` → `flip_open`（开新方向）两条 leg，各自独立落日志；
   - `OrderIntentManager` 在 SQLite 中先持久化意图，再调用 `HLAdapter.placeIocOrder` 提交带 `cloid` 的 IOC 限价单；回执解析出 `filled` / `partial` / `rejected` / `unknown` 与失败分类；
   - 成交后 `TaskRunner` 等待 Follower 仓位反映成交量再结算意图（`acked → settled`），并写入只追加的 `execution_logs`；拒单（`auth/api`）、持续偏差 >90s、回撤熔断与平仓失败会投递告警（非阻塞、失败隔离）。

### 4.3 模块边界与接口解耦

跟单核心层仅依赖 `ExchangePort` 抽象端口，与 Hyperliquid SDK 彻底解耦，便于全离线单元测试与后续策略扩展：

```mermaid
classDiagram
    direction LR

    class TaskLifecycleService {
        +start(taskId)
        +pause(taskId)
        +resume(taskId)
        +stop(taskId, options)
        +continueClosing(taskId)
        +recoverClosingTasks()
    }

    class TaskRunner {
        +runReconcile(opts)
        +pause()
        +resume()
        +close()
    }

    class CoinSetManager {
        +startSnapshot(taskId, positions, serverTime)
        +reconcile(taskId, leaderPos, followerPos)
        +getSets(taskId)
    }

    class WalletScheduler {
        +enqueue(legs)
        +pause()
        +resume()
        +waitForIdle()
    }

    class OrderIntentManager {
        +createIntent(input)
        +submitPrepared(intentId)
        +settleAcked(intentId)
        +recoverIntent(intentId)
        +resolveUncertain(intentId)
    }

    class Calculator {
        +computeEffectiveRatio(input)
        +computeTargetPosition(input)
        +planRebalance(input)
        +computeLimitPrice(mid, slippage, side, szDec)
        +formatQty(qty, szDec)
    }

    class ExchangePort {
        <<interface>>
        +verifyWalletRole(address, privateKey)
        +getLeaderPositions(leaderAddress)
        +getAccountState(address)
        +updateLeverage(signer, coin, lev, isCross)
        +placeIocOrder(signer, request)
        +queryOrderStatus(userAddress, cloid)
    }

    class HLAdapter {
        +verifyWalletRole(address, privateKey)
        +getLeaderPositions(leaderAddress)
        +getAccountState(address)
        +placeIocOrder(signer, request)
        +queryOrderStatus(userAddress, cloid)
    }

    class LeaderDataHub {
        +subscribe(leaderAddress, listener)
        +unsubscribe(leaderAddress, listener)
        +getLatestFillPrice(leaderAddress, coin)
        +forceReconnect()
    }

    class CopyRuntime {
        +start()
        +shutdown()
        +activateTask(taskId)
        +deactivateTask(taskId)
        +periodicTick()
        +handleReconnect(leaders)
    }

    class AlertNotifier {
        +notify(event)
    }

    CopyRuntime --> LeaderDataHub : 共享单条 WS 订阅
    CopyRuntime --> TaskLifecycleService : 驱动对账与恢复
    TaskLifecycleService --> TaskRunner : 管理每任务实例
    TaskRunner --> CoinSetManager : 维护锁定与跟随集合
    TaskRunner --> Calculator : 纯函数算单
    TaskRunner --> WalletScheduler : 先减仓后加仓调度
    TaskRunner --> OrderIntentManager : 意图持久化与查证
    TaskRunner --> ExchangePort : 依赖抽象端口
    OrderIntentManager --> ExchangePort : 下单与 orderStatus 查证
    HLAdapter ..|> ExchangePort : 实现
    TaskRunner --> AlertNotifier : 非阻塞告警
    TaskLifecycleService --> AlertNotifier : 平仓失败告警
    CopyRuntime --> AlertNotifier : 卡顿与 WS 断连告警
```

---

## 5. 跟单规则与实现细节

### 5.1 目标仓位、取整与上限

- 目标仓位 `T_c = trunc_sz(L_c × ratio)`，全部使用 `decimal.js` 且数量按 `szDecimals` **向零截断**（`ROUND_DOWN`），避免放大敞口。
- 单币种名义上限按**目标总持仓**约束：若 `|T_c| × markPx > maxNotionalUsd`，将目标数量截断到 `maxNotionalUsd / markPx` 并保留方向。配置创建时要求 `maxNotionalUsd >= 10`。
- 仅处理主永续市场：过滤现货 `@...`、HIP-3 含 `:` 或 `/` 的市场与 `isDelisted` 合约；已退市但 Follower 仍有残仓时允许向 0 平仓。

### 5.2 IOC 价格、滑点与数量精度

- 订单类型固定为 IOC 限价单；买单限价 = `midPx * (1 + maxSlippage)` 向下取整（`ROUND_FLOOR`），卖单 = `midPx * (1 - maxSlippage)` 向上取整（`ROUND_CEIL`），保证不突破用户滑点边界，永不输出科学计数法。
- 价格 ≤ 5 位有效数字且小数位不超过 `max(0, 6 - szDecimals)`；当价格 ≥ 100000 时直接输出整数价格。`midPx` 缺失时回退 `markPx`，行情仍不可用时跳过该币种。
- 数量按 `szDecimals` 截断并去除尾随零。

### 5.3 最小下单额（10 USD）与全平豁免

- 正常开/加/减仓若 `|Δ_c| × markPx < 10`，跳过并记录 `skipped / below_min_notional`。
- 目标仓位为 0 且 Follower 仍有仓位时，豁免 10 USD 门槛，按全部剩余数量下 `reduceOnly: true` 的 IOC 平仓单。

### 5.4 杠杆与保证金模式

- 在首次开仓、加仓前或反手第二腿前，读取 Leader 该币种的杠杆与全仓/逐仓模式，设置 Follower 为 `min(leaderLeverage, task.maxLeverage, assetMeta.maxLeverage)` 并尽量同步保证金模式。
- 若因手动挂单等原因切换全仓/逐仓被拒，记录错误并回退为仅更新当前模式下的杠杆；仍失败时跳过该开仓腿，由后续对账重试。

### 5.5 反手（两步法）

- 当 `F_c` 与 `T_c` 异号时拆成两条 leg：
  1. `flip_close`：`reduceOnly: true` IOC 单平掉旧方向仓位，独立记日志；
  2. 确认旧仓清零后，`syncLeverage` 设置杠杆/保证金模式；
  3. `flip_open`：按新方向开 `|T_c|`，独立记日志与 `cloid`。
- 若反手后的新方向名义金额低于 10 USD，仅完成平仓并记录跳过开仓原因。

### 5.6 锁定、跟随集合与防误平

- `sync` 模式：Leader 非零主永续币种进入 `followed_coins`（由对账维护）；Leader 归零且 Follower 也为零时移除。
- `new_only` 模式：
  - 显式从 `stopped → running` 启动时，用服务器时间作为基准拍快照：Leader 当前非零主永续币种写入 `locked_coins` 并记录 `lock_baseline_ts`；Leader 持仓拉取失败则拒绝启动。
  - `paused → running` 恢复不重新锁定；启动恢复不重新锁定。
  - WS 增量成交同步检查解锁：忽略 `isSnapshot` 消息、忽略成交时间早于基线的历史成交，仅当 `startPosition + signedSize == 0` 时删除锁定（持仓翻向不解锁）。
  - 定时对账发现 Leader 某锁定币种仓位为 0 时权威解锁；停机期间「平仓又重开」的币种重启后保持锁定（已知限制）。
- `stop(closePositions: true)` 只遍历 `followed_coins`，不会触碰 Follower 手动持有的非跟随币种。

### 5.7 控制面 / 数据面互斥与同钱包调度

- 每个任务的生命周期操作（`start / pause / resume / stop / PATCH`）通过 `TaskLifecycleService` 的 per-task 串行链执行，避免双击启动或启停交错。
- `TaskRunner` 自身对同一任务的对账轮次串行执行；`ReconcileCoordinator` 把高频触发合并为微批。
- `WalletScheduler`：
  - Phase A：所有减仓/平仓/反手第一腿（`reduceOnly`）优先执行并等待落定；
  - Phase B：开/加仓/反手第二腿按钱包门控逐个执行，每次提交前 `replanIncrease` 重读最新状态；
  - 运行中若出现新的减仓 leg，进入「减仓快车道」并丢弃尚未发送的加仓计划；
  - 不同钱包之间互不阻塞。
- 持久化 `order_intents` 上建有活动状态 `(wallet_id, coin)` 部分唯一索引（`prepared / submitting / acked / uncertain`），由数据库兜底保证同钱包同币种同时最多一笔在途订单。

### 5.8 订单意图、`cloid` 与未知状态

- 每次下单前生成 128 位十六进制 `cloid` 并先落库意图（`prepared → submitting → acked / uncertain / rejected → settled`）。
- 交易所回执：
  - 比较 `totalSz` 与请求数量 `qty` 判定 `filled` / `partial`；
  - 业务错误按 `auth / duplicate_cloid / rate_limit / transport / api / unexpected` 分类；重复 `cloid` 视为 `uncertain`，鉴权拒单视为 `rejected + auth`；
  - `uncertain` 使用买方用户地址 + `cloid` 调用 `orderStatus` 查证；若返回 `unknownOid`，**不视为未下单**。
- **默认禁止自动重放**（`allowCloidReplay = false`）：未知状态保持 `uncertain` 等待查证/人工处理，绝不自动重发；启动时 `StartupService` 恢复并结算/查证非终态意图。
- 延迟以 `max(0, submitTs - firstFillTs)` 计算，避免时钟漂移产生负值。

### 5.9 失败退避与读取失败安全

- 退避只作用于**增加风险的腿**（开/加仓/反手开仓），减仓与平仓永久豁免退避。
- 仅确定性拒单（`api` / `auth`）进入指数退避：`30s → 60s → 120s → 300s → 600s`；`auth` 直接使用最大窗口。`uncertain / transport / rate_limit / IOC 未成交` 不进入长退避，由下轮定时对账重试；成交后清零。
- 参数变更（`param_change`）、启动恢复与停止平仓可绕过退避（`bypassBackoff`）。
- Leader / Follower 数据读取失败、超时、签名器不可用或币种集合失败都会中止本轮并落日志，不会误平仓。

### 5.10 状态机与平仓收尾

#### 跟单任务生命周期状态机

```mermaid
stateDiagram-v2
    direction LR

    [*] --> stopped : 创建任务

    stopped --> running : start
    stopped --> stopped : PATCH 全量参数

    running --> running : PATCH 热更新或重启恢复
    running --> paused : pause
    running --> stopped : stop 保留仓位
    running --> closing : stop 并平仓或回撤熔断

    paused --> running : resume 不重锁
    paused --> stopped : stop 保留仓位
    paused --> closing : stop 并平仓

    closing --> stopped : 跟随仓位全部清零
    closing --> closing : 失败保持 closing 下次启动继续平仓

    note right of stopped
        仅此状态可改 leader 与 mode
        启动与成功停止均清空回撤高水位
    end note

    note right of closing
        先等待未决订单意图落定
        每币最多 3 次 IOC 补平重试
    end note
```

#### 单币种锁定与跟随状态机

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Untracked

    Untracked --> Locked : new_only 启动时 Leader 持仓非零
    Locked --> Untracked : WS 归零解锁或对账发现为零

    Untracked --> Followed : sync 或新开仓纳入跟随
    Followed --> Followed : 加减仓与偏差修复
    Followed --> Closing : Leader 归零或任务进入 closing

    Closing --> Closing : 部分成交等待补平
    Closing --> Untracked : Leader 与 Follower 均确认清零
```

#### 订单意图状态机（`order_intents`）

```mermaid
stateDiagram-v2
    direction LR

    [*] --> prepared : createIntent 写入唯一活动意图

    prepared --> submitting : submitPrepared 抢占发送
    submitting --> acked : 回执 filled 或 partial
    submitting --> rejected : 确定性拒单 auth 或 api
    submitting --> uncertain : 超时或重复 cloid 或未知回执

    acked --> settled : Follower 仓位已反映成交
    uncertain --> acked : orderStatus 查证已成交或部分成交
    uncertain --> rejected : orderStatus 查证终态未成交
    uncertain --> uncertain : unknownOid 或查证失败 默认不重放

    settled --> [*]
    rejected --> [*]
```

- 任务状态：`stopped ↔ running ↔ paused`，停止并平仓进入 `closing`，所有跟随币种归零后转为 `stopped`；失败时保持 `closing` 并记录 `close_error`，下次启动由 `StartupService` 自动继续平仓。
- `closing` 流程先等待该任务未决订单意图结算/查证，再对 `followed_coins` 逐币执行最多 3 次 `reduceOnly` IOC 平仓重试（默认间隔 500ms），确认仓位归零后清理币种集合并置为 `stopped`。
- 修改 Leader、修改模式、修改钱包地址/私钥、删除钱包等要求任务处于 `stopped`、无活动订单意图且无非零跟随仓位（服务端返回 409/明确错误）。
- 平仓失败（含熔断触发后的自动平仓失败）会写入 `close_error` 并投递 `close_error:<taskId>` 告警；重试语义保持不变。

### 5.11 V2 风控门控（默认关闭/兼容 V1）

- **默认旁路**：旧任务与未传 V2 字段的新任务均为 `sizingMode=fixed_ratio`、总敞口/币种名单/防追高/回撤阈值全部 NULL，行为与 V1 一致；V1 数据库启动时幂等补列（`migrateCopyTaskColumns`）。
- **净值比例（`equity_ratio`）**：有效比例 = `(Follower 账户净值 / Leader 账户净值) × ratio`（`ratio` 作为风险系数）；任一方净值缺失或非正时安全中止本轮并记录 `equity_unavailable`，不下单不平仓；`ComparisonService` 同样标记 `targetReason=equity_unavailable` 并展示当前有效比例。
- **币种白/黑名单**：黑名单优先；被过滤币种只允许 `reduceOnly` 减仓腿，开/加/反手开新仓跳过并记录 `coin_filtered`；名单大小写归一化、去重，上限 100 项。
- **单钱包总敞口上限**：在 `replanIncrease` 提交每条增加风险腿前重读账户并按最新标记价重算钱包全部永续仓位总名义，`当前总名义 + 本腿名义 > maxTotalNotionalUsd` 则跳过并记录 `max_total_notional`；任一已有仓位行情/估值不可得则保守跳过 `max_total_notional_unknown`；减仓/平仓/反手平旧仓永不受限，同轮减仓释放额度后加仓可放行。
- **防追高**：买入不利偏移 `(midPx - refPx) / refPx`，卖出为 `(refPx - midPx) / refPx`；`refPx` 优先取 WS `userFills` 的最近成交价（`PriceReferenceStore` 由 Runtime 写入、TaskRunner 读取），缺失时回退 Leader 持仓 `entryPx`，均无则放行；超过 `maxPriceDriftPct` 仅跳过开/加/反手开新仓并记录 `price_drift_exceeded`（阈值边界相等允许），减仓永不受限。
- 风控配置均支持运行中热更新；修改 `maxDrawdownPct` 时会重置该任务高水位（随后对账会用当前净值重新初始化）。

### 5.12 回撤熔断与全局紧急全停

- **高水位**：仅当任务配置了 `maxDrawdownPct` 时，每轮读取 Follower 账户后持久化/上调 `peak_equity_usd`；任务 `start` 与成功 `stop` 清空峰值（新运行周期重新初始化），`pause/resume` 保留同一周期高水位。
- **熔断**：回撤 `(peak - currentEquity) / peak >= maxDrawdownPct` 时中止本轮所有普通调仓（禁止加仓），写入 `trigger_source=risk_breaker`、`coin=*`、`reason=max_drawdown_breaker` 审计日志并投递告警，同时异步触发 `stop(taskId, { closePositions: true })`；平仓失败保持 `closing` 与 `close_error` 与峰值，下次启动继续重试。
- **全局 Kill Switch**：`POST /api/emergency/kill-all` 对全部 `running` / `paused` 任务并行发起停止并平仓；单任务抛错不阻断其他任务；返回 `{ results: [{ taskId, status, closeError, error? }], total, succeeded, failed }`；`succeeded` 仅统计最终 `stopped` 且无 `closeError` 的任务；无活跃任务时返回成功空摘要且不改动任何数据。
- 控制台顶栏与任务页均提供「紧急全停」入口，点击后弹出二次确认对话框，确认后展示成功/部分失败摘要与逐任务失败原因。

### 5.13 质量评估、告警与运维

- **质量聚合**：`QualityService` 聚合任务全部 `execution_logs`：`orderAttempts` 仅计有 `order_qty` 且 `result ∈ filled/partial/failed` 的日志；`fillRate = (filled + partial) / orderAttempts`（无下单样本为 `null`）；`avgSlippageBps` 仅统计非空 `slippage_bps`；延迟分位数对非空 `latency_ms` 使用最近秩法 `ceil(p × n) - 1` 并取整；同时返回 `sampleSize`/`skippedCount`/时间窗口与 `updatedAt`。控制台「质量」页签每 8 秒刷新，样本 <10 显示仅供参考提示，刷新失败保留上次成功数据并显示错误。
- **告警通道**：Telegram（需同时配置 token 与 chat id）和/或 Webhook；同 key 在 `ALERT_THROTTLE_MS` 内只发送一次，发送超时/非 2xx/异常仅记脱敏警告日志、绝不抛出到交易路径；载荷与日志对 token、完整 webhook URL、私钥及 64 位十六进制串做脱敏，不记录签名。
- **关键事件**：`max_drawdown_breaker:<taskId>`、`order_rejected:<taskId>:<coin>:<auth|api>`、`deviation_persistent:<taskId>:<coin>`（目标与 Follower 偏差持续 >90s 发一次，修复后清除；仅 auth/api 拒单与 >90s 偏差告警，`rate_limit/transport` 等不触发拒单告警）、`close_error:<taskId>`、`agent_expiry:<walletId>`（API Wallet 授权有效期为 48h 内或已过期；主私钥/所有者自身不告警；读取失败仅记录非致命警告继续处理其他钱包）、`SYSTEM_STALL`（周期 tick 实际墙钟间隔 >45s，强制重连 WS 并对全部活跃任务补漏对账）、`WS_DISCONNECTED`（有活跃订阅且 WS 持续未连接 >60s 告警一次，恢复连接后重置断连计时）。
- **SQLite 热备**：`BackupService` 使用 `VACUUM INTO` 写入 `app-YYYYMMDD-HHmmss.db.tmp`（单引号转义路径）→ `chmod 0600` → 原子 `rename` 为 `app-YYYYMMDD-HHmmss.db`；目录默认 `data/backups` 权限 `0700`；启动时不存在备份或最新备份超过 24h 立即补备，此后按 `BACKUP_INTERVAL_MS` 检查；仅清理匹配命名且超过 `BACKUP_RETENTION_DAYS` 的过期备份，备份失败只记脱敏日志且不破坏旧备份。
- **密钥分离提示**：未显式提供 `ENCRYPTION_KEY`（使用本地主密钥文件）或未设置 `ACCESS_PASSWORD` 时启动日志输出脱敏警告（不含任何密钥字符）；生产环境应显式注入 `ENCRYPTION_KEY` 并离线备份，同时启用 `ACCESS_PASSWORD`。

---

## 6. HTTP API 与访问控制

所有接口前缀 `/api`，响应为 JSON，错误体统一为：

```json
{ "error": { "code": "ERROR_CODE", "message": "Readable message", "details": {} } }
```

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /api/health` | 健康检查 `{ status: "ok" }` |
| `GET/POST /api/wallets` | 钱包列表 / 新增钱包（`name, address, privateKey`） |
| `GET/PATCH/DELETE /api/wallets/:id` | 钱包详情 / 编辑（名称、地址、私钥可选）/ 删除（同步移除关联任务与币种集合，保留历史日志） |
| `GET /api/wallets/:id/dashboard` | 钱包看板核心数据（4s 缓存；上游失败时在已有缓存下返回 stale + warning） |
| `GET /api/wallets/:id/fills` | 成交历史（8s 缓存），查询参数 `page, pageSize, startTime, endTime`（毫秒时间戳） |
| `GET/POST /api/tasks` | 任务列表 / 创建任务（`walletId, leaderAddress, mode, ratio, maxNotionalUsd, maxLeverage, maxSlippage`，可选 V2 字段 `sizingMode, maxTotalNotionalUsd, coinWhitelist, coinBlacklist, maxPriceDriftPct, maxDrawdownPct`） |
| `GET/PATCH /api/tasks/:id` | 任务详情 / 更新配置（运行中可热更新比例/上限/杠杆/滑点及全部 V2 风控参数并触发 `param_change` 对账；切换 Leader 或模式要求 stopped） |
| `POST /api/tasks/:id/{start,pause,resume,stop}` | 生命周期操作；`stop` 可带 `{ "closePositions": true }` 进入平仓；启动/成功停止清空回撤高水位，暂停/恢复保留 |
| `GET /api/tasks/:id/comparison` | 跟单对比行（含锁定标记，`targetReason: ok / locked / market_unavailable / equity_unavailable`，并返回 `sizingMode` 与 `effectiveRatio`） |
| `GET /api/tasks/:id/quality` | 跟单质量聚合（`orderAttempts`、`filledCount`、`partialCount`、`failedCount`、`skippedCount`、`fillRate`、`avgSlippageBps`、`avgLatencyMs`、`p50LatencyMs`、`p95LatencyMs`、`sampleSize`、`windowStart/windowEnd`、`updatedAt`）；任务不存在 404 |
| `GET /api/logs` | 执行日志分页，筛选参数 `taskId, walletId, coin, result, triggerSource, page, pageSize` |
| `POST /api/emergency/kill-all` | 紧急全停：并行停止所有 `running` / `paused` 任务并平仓，返回 `{ results, total, succeeded, failed }`（受认证与写请求安全防护约束） |

**安全中间件（`server/src/http/security.ts`）**：

- 可选 HTTP Basic Auth；密码比较对两侧做 SHA-256 摘要后 `timingSafeEqual`，避免长度侧信道。
- 认证失败按 IP 渐进限速：窗口内累计 5 次失败后返回 `429` + `Retry-After`（首次 30 秒，后续翻倍，上限 300 秒），封禁期间即使密码正确也返回 429。
- 所有请求校验 `Host` 白名单（仅回环与显式配置的监听主机）；写接口进一步校验 `Origin` 同源、拒绝 `Origin: null` 与 `Sec-Fetch-Site: cross-site`。
- 写接口若携带请求体只接受 `application/json`（否则 `415`），无请求体的生命周期操作允许空体。
- 全站响应设置 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`。
- 静态资源与页面由服务端从 `web/dist` 同源托管，同样受上述认证与 Host 校验保护。

---

## 7. 持久化与安全设计

### 7.1 SQLite 表

数据库文件位于 `/app/data/app.db`（本地运行时在进程工作目录 `data/`），启动时设置 WAL、`synchronous=FULL`、`busy_timeout=5000`；应用层通过嵌套 savepoint 的 `transaction()` 保证原子性。

> 下图连线为**应用层维护的逻辑关系**（未启用数据库级外键级联删除，以保留只追加审计日志 `execution_logs`）。

```mermaid
erDiagram
    WALLETS {
        integer id PK
        text name
        text address UK "Master or SubAccount"
        integer is_subaccount "1 injects vaultAddress"
        text encrypted_private_key "AES-256-GCM"
        text iv "12B random IV"
        text auth_tag "16B GCM tag"
        integer created_at
        integer updated_at
    }

    COPY_TASKS {
        integer id PK
        integer wallet_id UK "Ref wallets.id"
        text leader_address "Leader 0x address"
        text mode "sync or new_only"
        text ratio "Decimal string"
        text max_notional_usd "Per-coin cap"
        integer max_leverage "Max leverage"
        text max_slippage "Slippage ratio"
        text sizing_mode "fixed_ratio or equity_ratio"
        text max_total_notional_usd "Optional total cap"
        text coin_whitelist "Optional JSON list"
        text coin_blacklist "Optional JSON list"
        text max_price_drift_pct "Optional anti-chase"
        text max_drawdown_pct "Optional HWM breaker"
        text peak_equity_usd "Tracked peak equity"
        text status "stopped, running, paused, closing"
        integer lock_baseline_ts "new_only baseline ms"
        text close_error "Last close failure"
        integer created_at
        integer updated_at
    }

    LOCKED_COINS {
        integer task_id PK "Ref copy_tasks.id"
        text coin PK "Perp symbol"
        integer locked_at
    }

    FOLLOWED_COINS {
        integer task_id PK "Ref copy_tasks.id"
        text coin PK "Perp symbol"
        integer added_at
    }

    ORDER_INTENTS {
        integer id PK
        integer task_id "Ref copy_tasks.id"
        integer wallet_id "Ref wallets.id"
        text coin "Active unique with wallet_id"
        text cloid UK "128-bit hex ID"
        text kind "open, add, reduce, close, flip"
        text trigger_source "Trigger source"
        text side "buy or sell"
        text qty "Unsigned decimal"
        text limit_px "Limit price"
        integer reduce_only "0 or 1"
        text expected_before "Signed decimal"
        text target_pos "Signed decimal"
        text status "prepared to settled or rejected"
        integer attempts
        text last_error "Optional error"
        text failure_kind "Optional error class"
        integer last_probe_at "Last query ms"
        integer order_id "HL oid"
        text filled_qty "Filled decimal"
        text avg_fill_px "Average fill px"
        integer created_at
        integer submitted_at
        integer resolved_at
    }

    EXECUTION_LOGS {
        integer id PK
        integer task_id "Immutable ref"
        integer wallet_id "Immutable ref"
        text wallet_name "Snapshot"
        text trigger_source "Trigger source"
        text coin
        text pos_before "Signed decimal"
        text target_pos "Signed decimal"
        text side "buy or sell"
        text order_qty "Unsigned decimal"
        text result "filled, partial, failed, skipped"
        text reason "Error or skip reason"
        text leader_px "Leader ref px"
        text avg_fill_px "Follower avgPx"
        text slippage_bps "Slippage in bps"
        integer latency_ms "Submit minus fill ms"
        text cloid "128-bit hex ID"
        integer created_at
    }

    WALLETS ||--o| COPY_TASKS : "1 to 1 app tx"
    COPY_TASKS ||--o{ LOCKED_COINS : "1 to N app tx"
    COPY_TASKS ||--o{ FOLLOWED_COINS : "1 to N app tx"
    COPY_TASKS ||--o{ ORDER_INTENTS : "1 to N active mutex"
    WALLETS ||--o{ ORDER_INTENTS : "1 to N active mutex"
    WALLETS ||--o{ EXECUTION_LOGS : "1 to N audit"
    COPY_TASKS ||--o{ EXECUTION_LOGS : "1 to N audit"
```

| 表 | 用途与关键约束 |
| :--- | :--- |
| `wallets` | Follower 钱包：`UNIQUE(address)`、`is_subaccount`、AES-256-GCM 密文 `encrypted_private_key` / `iv` / `auth_tag` |
| `copy_tasks` | 每钱包一个任务（`UNIQUE(wallet_id)`）；配置、状态（`stopped/running/paused/closing`）、`lock_baseline_ts`、`close_error`，以及 V2 风控列 `sizing_mode, max_total_notional_usd, coin_whitelist, coin_blacklist, max_price_drift_pct, max_drawdown_pct, peak_equity_usd`（启动时幂等补列） |
| `locked_coins` | `(task_id, coin)` 主键；`new_only` 锁定币种与 `locked_at` |
| `followed_coins` | `(task_id, coin)` 主键；已跟随币种与 `added_at` |
| `order_intents` | 订单意图状态机与持久化 `cloid`；活动状态 `(wallet_id, coin)` 部分唯一索引保证互斥；`failure_kind` 记录失败分类 |
| `execution_logs` | 只追加执行日志（含 `wallet_name` 快照，删钱包不删日志）；`task_id/wallet_id/created_at` 索引 |

### 7.2 私钥与日志保护

- 私钥使用 AES-256-GCM（每行随机 12 字节 IV + 认证标签）加密；主密钥来自 `ENCRYPTION_KEY` 或首次启动自动生成到 `.master.key`（临时文件 + 原子 rename，权限 `0600`），并以 `.master-key-check.json` 做启动自检，密钥不匹配直接失败退出。
- 私钥仅在构造签名器的瞬间于内存解密；API 响应使用显式白名单，绝不返回密文或明文。
- Pino 日志与错误消息统一脱敏（敏感键名、64 位十六进制串、Bearer / Basic 头）；钱包服务会清洗上游错误中的私钥文本。
- `.gitignore` 与 `.dockerignore` 排除 `.env`、`data/`、`*.db*`、`*.key` 等敏感文件。

### 7.3 运维备份、密钥分离与告警脱敏

- 启动时若使用自动本地主密钥文件（未显式设置 `ENCRYPTION_KEY`）或未设置 `ACCESS_PASSWORD`，结构化日志输出脱敏警告（不含任何密钥字符），见 `collectStartupWarnings`。
- SQLite 热备默认写入数据目录下 `backups/`（`app-YYYYMMDD-HHmmss.db`，权限 `0600`），目录默认 `0700`；备份文件与主库一致可读，超过 `BACKUP_RETENTION_DAYS` 的匹配备份被清理，文件名/临时文件/失败日志均不含密钥或告警 token。
- 告警内容对 Telegram token、完整 Webhook URL、敏感键名、私钥/64 位十六进制串与 Bearer/Basic 头做清洗；发送失败只记录 channel/key/错误摘要的脱敏警告，不记录请求 URL 或完整 payload。

---

## 8. 测试与验证

```bash
npm run typecheck
npm test
npm run build
```

当前自动化结果：**36 个测试文件、247 个用例全部通过**（全离线，使用假交易所、假时钟、内存 SQLite）。

**需求到测试覆盖清单（单命令 `npm test` 覆盖）**：

| 覆盖项 | 测试文件 | 关键断言 |
| :--- | :--- | :--- |
| 计算器 / 跟单规则 | `calculator.test.ts` | 比例目标、向零取整、单币种上限、最小金额与全平豁免、IOC 滑点边界、两步反手拆腿、价格/数量精度 |
| 加密与主密钥 | `crypto.test.ts` | AES-256-GCM 加解密、随机 IV、篡改检测、主密钥 0600/自检 |
| Nonce 与限频 | `rateLimiter.test.ts` | 同毫秒并发严格递增 Nonce、按 Signer 隔离、交易优先令牌桶 |
| 同币种互斥与意图状态机 | `orderIntents.test.ts`、`db.test.ts`、`orderExecution.test.ts` | 活动意图部分唯一索引、`prepared→submitting→acked/uncertain/rejected→settled`、重复 `cloid`/鉴权分类、`orderStatus`/`unknownOid` 查证、默认禁止重放 |
| 锁定与解锁 | `coinSets.test.ts` | `new_only` 启动快照与基线时间、WS 丢弃 snapshot、历史成交不解锁、`startPosition+signedSize==0` 解锁、翻向不解锁、跟随集合维护 |
| 调度与并发 | `walletScheduler.test.ts`、`reconcileCoordinator.test.ts` | 200ms 防抖 / 600ms 上限、减仓 Phase A 先行、加仓 Phase B 逐个重算、新减仓快车道丢弃未发加仓 |
| 退避与失败安全 | `orderBackoff.test.ts`、`taskRunner.test.ts` | 减仓免退避、仅 `api/auth` 退避、读取失败中止不误平、反手两腿与权益仓位确认 |
| 生命周期与启动恢复 | `taskLifecycle.test.ts`、`startup.test.ts`、`runtime.test.ts` | 启停/暂停/恢复/`closing` 继续平仓与失败保持、启动先恢复意图再对账、WS 触发与 25s 定时/重连；Runtime 周期卡顿 >45s 强重连补漏与 WS 断连 >60s 告警/恢复重置 |
| 交易所适配 | `hlAdapter.test.ts`、`marketCache.test.ts`、`leaderHub.test.ts`、`latency.test.ts` | 角色校验/子账户 `vaultAddress`、授权 Agent 到期时间（含过期/未找到/所有者自身）、统一账户余额、行情缓存与主永续过滤、共享 WS 心跳重连/最新成交价查询、延迟非负 |
| HTTP / 看板 / 日志口径 | `walletRoutes.test.ts`、`taskRoutes.test.ts`、`dashboardRoutes.test.ts`、`comparisonLogs.test.ts`、`security.test.ts`、`app.test.ts` | 钱包/任务 CRUD 与 409/400 映射、余额四类口径与统一账户去重、成交排序分页去重、对比并集与锁定行、日志筛选/去噪、认证/限速/CSRF 防护与静态资源 |
| 配置与日志脱敏 | `config.test.ts`、`logger.test.ts`、`startupWarnings.test.ts` | 环境变量校验不回显密钥、V2 告警/备份默认值、敏感键/十六进制密钥/Bearer/Basic 脱敏、自动主密钥/无访问密码启动警告 |
| V2 迁移与任务风控配置 | `v2Migration.test.ts`、`v2TaskConfig.test.ts` | V1 库幂等补列与默认值、CHECK 约束、V2 字段校验/清除/热更新与峰值重置 |
| V2 风控门控与熔断 | `v2EquitySizing.test.ts`、`v2RiskControls.test.ts` | 净值比例与净值不可用安全中止、币种白/黑名单与减仓豁免、总敞口上限与减仓释放额度/行情缺失保守跳过、防追高买卖方向/边界/entryPx 回退/无参考价放行、峰值初始化/更新/触发熔断平仓与失败保持 closing、关键事件告警（拒绝/偏差 >90s/回撤/平仓失败） |
| V2 紧急全停与质量 | `emergency.test.ts`、`quality.test.ts` | 并行停止 running/paused、失败隔离与汇总、无活跃任务空结果、认证/跨站/Content-Type 防护；质量聚合计数、跳过不计分母、空样本 null、最近秩分位数、404 |
| V2 告警、临期与备份 | `alertNotifier.test.ts`、`walletHealthMonitor.test.ts`、`backupService.test.ts` | Telegram/Webhook payload 与密钥/URL/私钥脱敏、节流（含失败后仍节流）、超时与通道失败隔离；Agent 48h 临期/过期告警、所有者不告警、读取失败隔离；`VACUUM INTO` 可读备份/ `0600` 权限、24h 补备、7 天清理、不可写失败保护旧备份 |

**UI 手工验证（模拟 API + ego-browser）**：在 390×844（DPR 2）与 1280×900 视口验证了钱包新增后 DOM/HTML 不含私钥、任务创建→启动→暂停→恢复→停止并平仓、V2 风控字段（仓位模式/总敞口/白黑名单/防追高/回撤阈值）创建与展示、看板时间筛选与分页、对比锁定行及净值不可用展示、日志筛选/分页与两腿反手/拒单/风控原因可读；测量了主文本/按钮/卡片对比度（≥ 6.89:1）与移动端无页面级横向溢出。V2 补充验证（390×844）：顶栏与任务页「紧急全停」入口打开二次确认弹窗（宽 358px，左右边距 16px，焦点自动落在「取消」），确认后分别展示成功/部分失败摘要与逐任务错误；「质量」页签展示低样本提示、指标切换与失败时保留旧数据并提示重试；6 个页签全部在视口内可见，`document.documentElement.scrollWidth === innerWidth === 390`。

---

## 9. 已知限制、验收进度与未实现项

### 9.1 实现边界与已知限制

1. **Follower 手动操作**：非跟随币种不会被触碰；跟随币种上手动加减仓会在下一轮对账（≤ 25 秒）被纠正回目标仓位。
2. **运行中限制**：切换 Leader 或 `mode` 需先停止任务；修改钱包地址/私钥、删除钱包要求任务 stopped、无活动意图且无非零跟随仓位。
3. **停机期间「平仓再重开」**：`new_only` 锁定币种若在停机期间被 Leader 平仓归零并重新开仓，重启后按 Leader 当前非零仓位保持锁定（不误解锁）。
4. **`closing` 失败恢复**：停止并平仓失败会保持 `closing` 状态与 `close_error`；当前没有单独的 HTTP 重试端点，按设计在下次启动时由 `StartupService` 自动继续尝试。
5. **未知订单不自动重放**：`orderStatus` 返回 `unknownOid` 等情况保持 `uncertain`，默认 `allowCloidReplay = false`，等待查证或人工处理；测试网 `cloid` 探针（任务 1.1）尚未完成，因此未开启同参重放宽限。
6. **单机边界**：SQLite + 进程内锁，仅面向单用户单容器；未实现多实例高可用，告警与备份为单机本地能力。
7. **UI 与刷新**：看板与对比 5 秒轮询（≤ 10 秒要求），日志 8 秒轮询，质量页 8 秒轮询；上游失败时保留上次缓存/数据并显示 stale/warning，限流时看板降级不影响交易通道。
8. **V2 风控与运维边界**：风控参数默认全部关闭/不限以保持 V1 行为；质量统计聚合任务全量历史（不提供时间范围筛选）；持续偏差跟踪状态保存在进程内，重启后计时重置（偏差仍存在时会重新累计 90s）；告警通道未配置时为静默 no-op；备份目录不可写只记录错误日志而不影响交易，旧备份保持完整；`/api/emergency/kill-all` 仅停 running/paused 任务（`closing` 任务仍按原恢复语义处理）。

### 9.2 V2 实盘增强（已实现，默认关闭/兼容 V1）

原 README 设计阶段规划的六项 Phase 5 / V2 增强已在 change `v2-production-risk-controls` 中完成并接入生产入口：

1. 净值比例跟单（`sizingMode=equity_ratio`，净值缺失安全中止）；
2. 单钱包总敞口上限、币种白/黑名单、防追高价格偏离保护；
3. 高水位最大回撤自动熔断与全局一键紧急全平（Kill Switch）；
4. 成交滑点/延迟统计分析与控制台「质量」页；
5. Telegram / Webhook 主动告警、API Wallet 48h 临期/过期预警、周期循环卡顿与 WS 断连监控；
6. 主密钥显式分离启动警告与 SQLite 每日自动热备（`VACUUM INTO` + 7 天保留）。

V1 数据库启动时幂等补充新列，未配置 V2 字段的旧任务行为不变；`.env.example` 与 `docker-compose.yml` 已同步告警/备份环境变量。

### 9.3 验收进度与已记录证据

**已离线验证**：

- 计算器、加密、Nonce、互斥、意图状态机、锁定/解锁、调度、退避、启动恢复、API、安全中间件、Runtime 与全部 V2 风控/运维能力自动化测试：`npm test` → **36 个测试文件 / 247 个用例通过**。
- 构建与静态托管：`npm run typecheck`、`npm run build` 通过；构建产物由 Fastify 同源托管并受 Host / Basic Auth 保护。
- **V2 风控与运维离线证据**：`v2Migration`/`v2TaskConfig`/`v2EquitySizing`/`v2RiskControls`/`emergency`/`quality`/`alertNotifier`/`walletHealthMonitor`/`backupService`/`startupWarnings` 等测试验证了默认旁路、净值比例与净值不可用不误平、币种过滤减仓豁免、总敞口上限与同轮减仓释放、防追高方向/边界/无参考价、回撤阈值熔断与平仓失败保持 closing、并行 Kill Switch 失败隔离、质量最近秩分位数、告警脱敏/节流/超时隔离、Agent 临期/过期告警、卡顿 >45s 强重连与 WS 断连 >60s 告警重置、热备 `0600`/24h 补备/7 天清理/失败保护旧备份；UI 在 390×844 实测无横向溢出且 6 页签可见。
- **AC-01 全新 Docker 启动（2026-12-23 实测）**：
  - 命令：`cp .env.example .env && docker compose up -d --build`；
  - 结果：`docker compose up -d --build` 返回 0，构建耗时 **46s**；容器 `case-study-app-1` 健康状态 `healthy`；`GET /api/health` → `200 {"status":"ok"}`；`GET /` → `200`，标题 `<title>Hyperliquid 跟单控制台</title>`，静态 CSS 资源 `200`；响应头 `Cache-Control: no-store`；伪造 Host 请求 → `403`。
  - 开启 `ACCESS_PASSWORD` 后重新 `docker compose up -d`：容器 `HEALTHCHECK` 仍为 `healthy`（健康检查自动携带 Basic 凭据），未认证访问 `/api/health` 与 `/` → `401`，携带正确凭据 → `200`。
  - 测试完成后已删除临时 `.env` 并 `docker compose down`。
- **V2 Docker 重建启动实测（2026-12-23，含既有数据卷）**：
  - 命令：`docker compose up -d --build` → 返回码 0，镜像 `hl-copy-trader:local` 重建后容器 `case-study-app-1` 为 `Up (healthy)`，端口仍仅绑定 `127.0.0.1:3000`。
  - 接口验证：`GET /api/health` → `200 {"status":"ok"}`；`GET /` → `200`，标题 `<title>Hyperliquid 跟单控制台</title>`；`POST /api/emergency/kill-all`（空体）→ `200 {"results":[],"total":0,"succeeded":0,"failed":0}`；`GET /api/tasks/1/quality` → `404 TASK_NOT_FOUND`；响应含 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`。
  - 启动日志（脱敏检查）：出现 `Master key separation warning`（`masterKeySource=file`，无任何密钥字符）与 `ACCESS_PASSWORD is not set` 警告；`database backup created` 输出备份文件名但不含敏感内容；`alertsEnabled:false`；`copy runtime started` 与 `server listening`。
  - 热备验证：容器内 `/app/data/backups` 权限 `drwx------`（`0700`），生成 `app-20261223-151456.db` 权限 `-rw-------`（`0600`）。
  - 浏览器手工验证（模拟 API + ego-browser，390×844 DPR 2）：新建任务表单展示并成功提交 V2 字段（净值比例、总敞口 2,500 USD、币种白/黑名单、防追高 2%、回撤熔断 15%），任务卡片正确展示风险摘要，`scrollWidth === innerWidth === 390`；质量页低样本提示/切换/失败保留旧数据、紧急全停二次确认及成功/失败结果均已验证。
- **AC-20 私钥零泄露（离线与模拟 API 范围实测）**：
  - 自动化测试 `walletRoutes.test.ts`：新增/编辑/失败错误响应不含私钥明文、裸 64 位串、密文或 IV 字段；数据库行中 `encrypted_private_key` 不含明文私钥；上游错误中夹带私钥时返回给客户端的错误已清洗。`logger.test.ts`：Pino 日志对私钥、密码、Token 与 Authorization 头脱敏。
  - 浏览器手工验证（模拟 API）：私钥输入框为 `type=password`，保存后输入框即从 DOM 移除；保存后的页面文本与完整 HTML 均不含输入的测试私钥；后端响应白名单也不返回私钥。
  - 构建产物页面与静态资源不含任何运行时注入的私钥数据。

**待完成（受资金/测试钱包条件阻塞）**：

- **任务 1.1 测试网 `cloid` / `orderStatus` 探针**：测试网账户调用 `/drip` 返回原始错误 `Cannot claim drip because user ... does not exist on mainnet.`；尝试通过 API Wallet 授权时返回 `Must deposit before performing actions`。HL 主网充值最低门槛为 5 USDC，当前按约定不充值真实资金，因此探针未执行。
- **任务 8.3 测试网端到端冒烟**：依赖任务 1.1 的可用测试网资金账户，尚未执行（未以模拟结果冒充测试网结果）。
- **任务 8.4 AC-01～AC-20 全量逐条验收**：AC-01 与 AC-20 的离线/容器范围已验证并记录于上；其余涉及真实链上账户、真实行情与真实下单的 AC-02～AC-19 需在测试网/主网资金环境逐条验收，暂未执行，亦未将离线测试作为主网资金验收结论。

---

## 10. 实际投入时间

> 记录截至当前 V2 离线实现与验证阶段（AI 辅助开发；不包含等待真实资金/测试网充值时间）。

| 阶段 | 实际耗时（约） |
| :--- | :---: |
| 需求梳理、OpenSpec 设计与架构约定 | 0.5h |
| 工程骨架、配置、加密、SQLite、日志与 Docker | 0.6h |
| 交易所适配、行情缓存、WS 中枢与意图/调度/恢复引擎 | 1.6h |
| REST API、看板/对比/日志服务与安全中间件 | 0.6h |
| React 控制台（F1–F5）与响应式界面验证 | 0.7h |
| 自动化测试补充与 README 文档 | 0.4h |
| V2 风控/运维后端、控制台页签、告警备份与验证 | 2.1h |
| **合计（离线实现与验证）** | **约 6.7h** |

> 剩余实盘验收（测试网/主网 AC-01～AC-20）需在获得可用测试钱包与真实资金环境后补记耗时与证据。

---

## 11. 安全披露与许可

- 漏洞报告请使用 GitHub **Security → Report a vulnerability** 私密渠道，不要公开披露敏感细节或粘贴密钥：见 [SECURITY.md](SECURITY.md)。
- 密钥与敏感数据约定、访问控制与依赖供应链说明见 [SECURITY.md](SECURITY.md) 与本 README 第 7 节。
- 本项目以 [MIT License](LICENSE) 发布。
