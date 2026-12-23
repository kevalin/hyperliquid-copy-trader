## Context

当前仓库只有题目、README 方案与 OpenSpec 配置，没有业务代码。验收运行在 Hyperliquid 主网，硬性约束是 10 秒内跟随新成交、60 秒内修复偏差、同钱包同币种不重复下单、读取 leader 失败不误平仓、重启可恢复、私钥零泄露，以及只装 Docker 的机器 3 分钟内一键启动。具体行为契约见 `specs/`，动机见 `proposal.md`。

## Goals / Non-Goals

**Goals:**

- 用一条幂等的状态收敛路径覆盖 WS 成交、定时对账、参数变更、启动恢复与停止平仓。
- 把“订单结果未知”作为持久状态处理，而不是异常分支，保证同一钱包同一币种不会同时存在两笔活动订单意图。
- 同钱包多币种调仓具备确定的先平后开顺序，同时让新到达的风险减仓绕过开仓队列。
- 控制面状态与未决订单解耦：暂停/停止可立即拒绝新意图，停止平仓可跨重启继续。
- 单容器自托管：Node.js 服务同源托管前端与 SQLite，无外部数据库或消息队列。

**Non-Goals:**

- 不实现 README Phase 5（净值比例、总敞口、回撤熔断、白黑名单、告警、自动备份等）。
- 不实现多用户、充值提现、现货与 HIP-3 跟单、挂单镜像、一钱包多 leader、移动端适配。
- 不引入 PostgreSQL、Redis、消息队列或分布式锁；单用户部署下进程内协调 + SQLite 约束足够。
- 不承诺把交易所无法保证的 exactly-once 变成数学保证；通过持久意图、`cloid` 与查询把重复风险收敛到可证明范围。

## Decisions

### 1. 技术栈与运行形态

选择 Node.js 24 LTS、Fastify 5、React 19 + Vite + Tailwind、`node:sqlite`、`decimal.js`、`@nktkas/hyperliquid` + `viem`、Vitest。

- `node:sqlite` 避免原生编译依赖，多阶段构建后可在 `node:24-alpine` 运行；采用 WAL、`synchronous=FULL`、`busy_timeout`，SIGTERM 时停止循环并 checkpoint/close。
- 金额与数量用十进制字符串落库，计算统一用 `decimal.js`；不使用 JS 浮点做目标仓位或价格取整。
- 选择单体同源托管而非前后端独立服务，减少 Docker 服务、端口、CORS 与启动步骤。

替代方案：Python/FastAPI + Postgres 生态更成熟，但需要额外数据库服务，损害 3 分钟一键启动与单容器约束。

### 2. 状态收敛与钱包级调度

触发源不直接“复制一笔成交”，而是标记脏数据并唤醒同一对账路径。每个钱包由一个 `ReconcileCoordinator` 调度，钱包之间并行。

```text
WS fill / 25s timer / patch / startup / resume / closing
                         |
                         v
              per-wallet inbox + 200ms debounce
              (maxWait 600ms, 保留最早 leader 成交时间)
                         |
                         v
              per-wallet ReconcileCoordinator
                1. 一行读取 leader / follower / market 真相
                2. 规划所有待处理币种
                3. Phase A: 所有 reduceOnly 立即提交并等待落定
                4. Phase B: 开/加仓逐个提交，提交前重读仓位与 mid
                         |
                         v
              order_intents（持久约束 + cloid）
```

- Phase B 等待 Phase A 落定后才提交；新到达的减仓走风险快车道，不等开/加仓队列。
- 尚未发送的加仓计划在暂停/停止或新减仓到达时可直接丢弃，恢复时重新计算，不持久化为订单意图。
- 替代方案：每币种独立 worker + 资金门控。实现更简单，但无法保证“先平后开”，保证金紧张时开仓可能先被拒，10 秒 SLA 失效，因此不采用。

### 3. 持久化订单意图与结果未知处理

新增 `order_intents` 操作表，与只追加的 `execution_logs` 分离。

核心字段：归属（task/wallet/coin）、`cloid` 唯一、订单种类与触发来源、提交时的精确订单参数（side、qty、limitPx、reduceOnly）、预期调仓前仓位、目标仓位、状态、尝试次数、最后错误、回执 filledQty/avgPx/orderId、时间戳。

状态机：

```text
prepared --send--> submitting --明确拒单--> rejected（终态）
                      |
                      +-- filled / partial --> acked --仓位确认--> settled（终态）
                      |
                      +-- 超时 / 响应丢失 / 崩溃 --> uncertain
                                                       |
                                           按 cloid 查询 orderStatus
                                             /                 \
                                          found              unknownOid
                                        -> acked/rejected      -> 宽限后重查；
                                                                  仅当探针证明同 cloid
                                                                  去重时同参重放
```

- 数据库部分唯一索引约束 `(wallet_id, coin)` 在 `prepared / submitting / acked / uncertain` 上唯一；进程内锁只减少竞争，不作为正确性边界。
- `acked` 不立即释放：必须重新读到 follower 仓位反映该笔成交量（容差一个最小数量单位）才进入 `settled`，防止链上状态短暂滞后触发重复补单。
- 未知订单不创建新 `cloid`、不基于旧仓位补单；`orderStatus(user, cloid)` 返回 `unknownOid` 只表示暂时查不到，需要宽限期。探针未通过前，未知状态只保查询/人工处理，不自动重放。
- 重放使用持久化的原订单参数，不重新读盘口算价。

替代方案：不建意图表，只靠 per-coin 锁 + 状态收敛。无法跨进程崩溃保持互斥，也挡不住“超时但订单已成交、仓位尚未更新”的窗口，因此不采用。

### 4. 锁定与解锁

- 显式 `stopped -> running` 且模式为 `new_only` 时，读取 leader `clearinghouseState`，用其服务器 `time` 作为锁定基线，与运行状态、非零主永续币种锁定集同一事务写入。
- 定时对账读到 `L_c = 0` 是权威解锁，覆盖停机期间平仓（AC-14）。
- WS `userFills` 丢弃 `isSnapshot`，忽略 `fill.time < 基线` 的旧成交；真实增量成交的 `startPosition + signedSz == 0` 可提前解锁。成交后仓位非零（例如一笔直接翻向）不算归零。
- 解锁只删除锁定记录，不因当前为零而加入跟随集合；leader 后续非零开仓才加入。
- 服务重启自动恢复 `running` 与暂停后恢复都不重建锁定快照。

替代方案：用本地时间 `Date.now()` 做基线或只靠 WS 解锁。前者有时间漂移风险，后者在断线/停机时漏事件；均不采用。

### 5. 控制面、`closing` 与配置变更

任务状态：`stopped`、`running`、`paused`、`closing`。控制面写操作按 task 串行化。

- 暂停/停止立即持久化目标状态，停止创建新意图；协调器队列中未发送计划丢弃。已发送订单不能撤回，允许落定并照常记录。
- `stop(close=true)` 进入持久化 `closing`：等待未决意图落定，再对 `followed_coins` 中的币种逐个以 `reduceOnly` 补平（最多 3 次即时重试），确认全部为 0 后才 `stopped` 并清理锁定/跟随。失败或未知保持 `closing` 并暴露错误。
- 启动时恢复 `running` 自动对账、继续 `closing`，其余状态保持。
- 运行中可热更新比例、上限、最大杠杆、最大滑点并触发对账；修改 leader 或模式只允许 `stopped`、无活动意图且无残留跟随仓位，切换时清空旧锁定/跟随。
- 删除钱包、修改地址同样要求任务停止、无未决意图、无跟随仓位；删除保留执行日志与钱包名称快照。

### 6. 数据模型

| 表 | 用途与关键约束 |
| --- | --- |
| `wallets` | 地址唯一、角色/子账户标记、AES-256-GCM 密文 + IV + AuthTag |
| `copy_tasks` | 每钱包唯一任务、配置、状态（含 `closing`）、锁定基线服务器时间 |
| `locked_coins` | `(task_id, coin)` 主键；只跟新单锁定集合 |
| `followed_coins` | `(task_id, coin)` 主键；仅当前被引擎管理的币种 |
| `order_intents` | 活动意图部分唯一索引、唯一 `cloid`、订单参数与生命周期状态 |
| `execution_logs` | 只追加审计，冗余钱包名快照，按 task/created_at 与筛选条件建索引 |

金额/比例/数量字段使用 TEXT 存十进制字符串。钱包、任务、锁定、跟随、意图的修改放在显式事务（`BEGIN IMMEDIATE`）中；不依赖数据库级联，删除钱包时显式清理业务表。

### 7. 交易所适配、共享与限频

- `LeaderDataHub` 用一条共享 WS 连接动态订阅所有活跃 leader，每 30 秒 ping、60 秒无响应重连，丢弃快照并触发对账补漏；定时对账兜底。
- 行情缓存共享 `metaAndAssetCtxs` 与 `allMids`，只暴露主永续市场；多个钱包跟同一 leader 不重复拉取。
- 所有请求 8–10 秒硬超时；REST 使用按优先级分配的令牌桶，交易/对账优先于看板，余量低时看板退让。
- 每签名者单例 Nonce 管理器：`max(now, last + 1)`，覆盖同毫秒并发；不按钱包重复创建导致碰撞。
- 钱包角色保存时通过 `userRole`/Agent 授权校验，子账户交易携带归属路由；API Wallet 地址误填直接拒绝。运行期鉴权失败记录原始错误并退避。

### 8. 安全、容器与 API

- 私钥 AES-256-GCM 加密；主密钥来自环境变量，缺省时首次启动原子生成 `/app/data/.master.key`（`0600`），不匹配启动即失败。日志脱敏、关闭请求体打印、响应白名单、`Cache-Control: no-store`；非法私钥只报通用错误。
- 容器多阶段构建，运行用户 `node`，预创建并授权 `/app/data`；不把 `.env`、数据库或密钥打入镜像。端口默认 `127.0.0.1:3000`，可选 Basic Auth（摘要后恒定时间比较），写接口校验 `Origin`/`Host`/JSON 类型。
- 看板按 `userAbstraction` 适配统一账户口径；成交历史统一归一化为时间倒序后分页；不提供任何“返回全部原始账户对象”的接口。
- F4 对比中锁定币种返回 leader 仓位与实际 follower 仓位，`isLocked=true`，目标与偏差为不适用（不伪造“有效目标=当前 leader”）；UI 高亮锁定且不暗示即将调仓。

### 9. 验证策略

- 纯逻辑、订单意图、调度、恢复、加密、Nonce 与模拟交易所测试全部离线运行，`npm test` 一条命令。
- 真实验证分两层：先用测试网探针验证 `cloid` 去重与 `orderStatus` 行为；再按 AC-01～AC-20 在主网逐条验收。
- WebSocket、限频、对手续费率等实现依赖通过 SDK 类型与测试网探针核对，不凭训练记忆写死。

## Risks / Trade-offs

- **[未知订单阻塞某个币种]** → 这是安全优先的取舍；通过 `orderStatus` 查询、宽限重试和明确 UI 暴露减少影响，绝不自动换新 `cloid` 补单。
- **[HL 对 `cloid` 的去重范围不确定]** → 以测试网探针为门禁；未证明则禁用自动重放，最坏情况由查询/人工处理未决订单。
- **[停机期间平仓又重开无法解锁]** → 与“当前仓位判断归零”一致，作为 V1 已知限制记录在 README；后续若要覆盖需回放 `userFillsByTime`。
- **[10 秒 SLA 与网络超时/限频冲突]** → 共享数据、防抖 maxWait、减仓快车道、请求超时与限频优先级共同降低风险；仍可能受交易所网络本身影响，日志保留延迟用于定位。
- **[同钱包多币种调度单点复杂]** → 协调器只做内存调度不单独建表，配合活动意图唯一索引兜底；用模拟交易所覆盖先后顺序与减仓抢占场景。
- **[SQLite 单写者与进程内状态]** → 仅支持单容器单用户，不横向扩展；重启恢复通过持久意图与状态完成。
- **[`node:sqlite` API 演进]** → 固定 Node 24 镜像版本并在 Docker 构建/启动阶段做冒烟测试；若不可用，替换存储适配层成本受限于 repo 边界。
- **[子账户/统一账户口径差异]** → 保存角色与查询账户抽象均以链上返回值判断，不靠地址形状猜测；测试覆盖子账户与统一账户响应。

## Migration Plan

绿地项目，无历史数据迁移。

1. 先运行测试网 `cloid` 探针并记录结果，确定 `uncertain` 是否允许同 `cloid` 重放。
2. 搭建项目骨架、配置、SQLite 迁移/仓库、加密与 Docker 启动链路。
3. 实现纯计算器与单元测试，再实现 `order_intents` 状态机与模拟交易所。
4. 接入共享 WS/行情/限频/Nonce，完成钱包 `ReconcileCoordinator` 与任务生命周期（含 `closing`）。
5. 完成 REST API、控制台与执行日志。
6. 按 AC-01～AC-20 做测试网/主网验收，记录实际耗时与已知限制。

回滚：开发期无真实资金，可重置本地 volume；一旦接入实盘，先停止任务并确认跟随仓位清零，再回滚镜像，不删除含订单意图与日志的数据卷。

## Open Questions

- 测试网探针返回的 `cloid` 去重范围与 `unknownOid` 时序决定 `uncertain` 的宽限窗口与是否启用自动同 `cloid` 重放；在结果出来前按“禁止自动换新单/仅查询”实现，分支不改变架构或任务拆分。
- 具体 UI 视觉风格不属于本设计；按功能型桌面控制台实现，但字段、刷新与隐私约束以 `monitoring-console` spec 为准。
