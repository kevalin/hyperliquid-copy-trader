# 全栈工程师笔试题：个人版 Hyperliquid 跟单网站

Sep 30, 2026 · @Vern

## 1. 题目概述

请在 48 小时内实现一个个人版 Hyperliquid（下称 HL）跟单网站：用自己的多个钱包，按比例跟随 HL 上任意地址的永续合约交易，并能通过 `docker compose` 一键启动。验收在 HL 主网进行，核心标准是**能正确跟单和调仓**。

| 项目 | 说明 |
| --- | --- |
| 要做什么 | 单用户使用的 Web 应用：配置多个自有钱包，每个钱包跟随一个 leader 地址，并能查看自己钱包的余额、仓位、挂单和历史 |
| 时间 | 收到题目后 48 小时内提交，预计实际投入 12–16 小时；时间有限，先保证必做项和一票否决项 |
| 技术栈 | 语言、框架、数据库均不限 |
| 网络 | 验收在 HL 主网 |
| 提交方式 | 私有 Git 仓库（保留提交历史）或 zip 包，内容见第 5 节 |
| 答辩 | 提交后约 45 分钟：现场演示、代码讲解、一个小需求的现场修改 |
| AI 工具 | 允许使用，但你需要能解释每一处设计和代码 |

**术语**：leader 指被跟随的 HL 地址；follower 指你配置的、用来跟单的自有钱包。下文的仓位数量均带符号，多仓为正、空仓为负。

## 2. 功能需求（必做）

必做功能共 5 项，面向单用户，不需要注册登录。验收用例用表中的编号引用这些功能。

| 编号 | 模块 | 必须实现 |
| --- | --- | --- |
| F1 | 钱包管理 | 新增、编辑、删除多个 follower 钱包：名称、地址、签名私钥（推荐用 HL API wallet 私钥，只能交易不能提现）。至少 2 个钱包能同时跟单。私钥保存后不再回显 |
| F2 | 跟单任务 | 每个 follower 钱包配置一个跟单任务：leader 地址、跟单模式（仓位同步 / 只跟新单，见第 3 节）、跟单比例（如 0.1 表示 leader 仓位的 10%）、单币种最大名义价值（USD）、最大杠杆、最大滑点（默认 1%）。支持启动、暂停、恢复、停止，停止时可选保留仓位或平掉跟随币种。修改参数后立即按新参数调仓 |
| F3 | 钱包看板 | 每个 follower 钱包展示四类数据。余额：账户总价值、可提现、已用保证金、现货 USDC。仓位：币种、方向、数量、开仓均价、标记价、名义价值、未实现盈亏、杠杆、强平价。挂单：币种、方向、价格、数量、下单时间。成交历史：时间、币种、方向、价格、数量、手续费、已实现盈亏，支持分页或按时间筛选。数据与 HL 主网官方前端一致，刷新间隔不超过 10 秒 |
| F4 | 跟单对比 | 每个跟单任务按币种列出：leader 仓位、目标仓位、follower 实际仓位、偏差、是否锁定 |
| F5 | 执行日志 | 每次触发记一条：时间、触发来源（leader 成交 / 定时对账 / 参数变更 / 启动恢复）、币种、调仓前仓位、目标仓位、下单方向与数量、结果（成交 / 部分成交 / 失败 / 跳过）、失败或跳过原因、延迟（leader 成交到 follower 下单） |

页面不要求设计感，信息完整、准确、方便验收即可。

## 3. 跟单规则

两种模式共用一个核心：让 follower 每个跟随币种的仓位持续等于「leader 仓位 × 跟单比例」。跟单和调仓都是把实际仓位推向这个目标。

&#91;embedded content: 对账流程 · 3 种触发，2 个判断\]

IOC 未成交、部分成交或手动干预留下的偏差，都由下一轮定时对账补齐，所以跟单和调仓只需要这一条路径。

### 3.1 目标仓位

```latex
T_c = \operatorname{trunc}_{\,sz}\left(L_c \times r\right), \qquad \Delta_c = T_c - F_c
```

其中 L\_c 是 leader 在币种 c 的带符号仓位，F\_c 是 follower 当前仓位，r 是跟单比例；trunc 表示按该币种 szDecimals 向零取整，避免放大风险。|T\_c| × 标记价超过单币种上限时，截断到上限并记日志。

### 3.2 两种模式

- **仓位同步**：启动时所有币种立即纳入跟随，follower 直接建到目标仓位。
- **只跟新单**：启动时 leader 已持仓的币种标记为「锁定」，不建仓也不调仓；该币种 leader 仓位归零后解锁，此后按 3.1 跟随。锁定状态要持久化；是否归零以 leader 当前仓位判断，停机期间归零的币种重启后也要解锁。

### 3.3 触发时机

1. **leader 成交**：通过 WebSocket `userFills` 或轮询获取，10 秒内完成 follower 下单。只以成交为准，leader 挂单未成交时不动。
2. **定时对账**：至少每 60 秒对全部跟随币种比对一次，修复漏事件、IOC 未成交、部分成交和手动干预造成的偏差。
3. **参数变更、任务恢复、服务重启**：立即对账一次。

### 3.4 下单规则

- 用 IOC 限价单模拟市价：买入价 = 中间价 × (1 + 最大滑点)，卖出价 = 中间价 × (1 − 最大滑点)。
- 价格按 HL 精度处理：最多 5 位有效数字，且小数位不超过 6 − szDecimals（整数价格总是合法）；数量按 szDecimals 取整。
- |Δ\_c| × 标记价低于 $10（HL 最小下单金额）时跳过并记录原因。例外：目标为 0 时，按 follower 实际持仓数量下 reduceOnly 单全平，不留残仓。
- 减仓、平仓一律 reduceOnly。
- 反手（leader 多翻空或空翻多）：follower 最终仓位等于新目标。可以一笔穿越零点，也可以先平后开，README 写明选择。
- 杠杆：follower 在某币种首次开仓前，把杠杆设为 min(leader 该币种杠杆, 最大杠杆)，保证金模式（全仓/逐仓）与 leader 一致。
- 同一 follower 的同一币种同一时刻只允许一笔在途调仓。leader 连续多笔成交时，不得因读到旧仓位而重复下单。

### 3.5 异常与边界

- 读取 leader 状态失败或超时：跳过本轮，**不得当作 leader 空仓去平仓**。
- 下单被拒（保证金不足、价格越界等）：日志记录 HL 返回的原始错误，按退避重试，不得每轮刷单；其他钱包不受影响。
- leader 被强平：按目标仓位规则，follower 同步平仓。
- 只跟随 HL 主永续市场；leader 的现货和 HIP-3 市场成交忽略。
- follower 钱包上非跟随币种的仓位不动；跟随币种上的手动操作会在下次对账时被纠正，README 需说明。

## 4. 技术与工程要求

工程上最硬的要求是在只装了 Docker 的机器上一条命令跑起完整服务（AC-01），私钥安全同样是否决项（AC-20）。其余各项计入评分。

| 项目 | 要求 |
| --- | --- |
| 技术栈 | 语言、框架、数据库不限；前端可以是 SPA 或服务端渲染。可以用 HL 官方或社区 SDK，但需要讲清签名和 nonce 的处理 |
| 网络切换 | 用环境变量切换测试网与主网，例如 `HL_NETWORK``=``main``net`，默认主网 |
| 一键启动 | `cp .env.example .env && docker compose up -d --build` 后 3 分钟内可在浏览器访问；不需要手工建表、跑脚本，也不依赖宿主机安装的运行时 |
| 持久化 | 钱包、跟单任务、锁定状态、执行日志存数据库并挂 volume；`docker compose down` 再 `up` 后数据不丢，跟单任务自动恢复 |
| 私钥安全 | 私钥加密存储（密钥来自环境变量），或只放在 .env / 挂载文件中；API 响应、前端页面、日志里不得出现私钥明文 |
| 访问控制 | Web 端口默认只绑定 127.0.0.1，或提供一个登录密码 |
| 限频 | HL 按 IP 限制 REST 请求权重（见附录 Rate limits）。多个 follower 跟同一 leader 时共享 leader 数据，不按钱包重复拉取 |
| 日志 | 结构化日志输出到 stdout，`docker compose logs` 可查 |
| 测试 | 目标仓位计算、取整、最小金额、反手、锁定与解锁等纯逻辑要有单元测试，一条命令可运行 |

## 5. 交付物

截止前提交以下 5 项，缺少第 1–3 项中任何一项视为未完成。

1. 源代码：私有 Git 仓库邀请（保留提交历史）或 zip 包。
2. `docker-compose.yml` 与 `.env.example`，不含任何真实私钥。
3. README，至少包括：
   - 启动步骤，与验收时的操作完全一致
   - 架构说明：有哪些组件、数据怎么流动、跟单引擎怎么工作
   - 第 3 节各规则的实现方式，尤其是取整、反手、最小金额、锁定与解锁、并发下单互斥
   - 已知限制和未完成项
   - 实际投入时间
4. 单元测试及运行命令。
5. 可选：3–5 分钟演示视频，展示一次开仓跟随和一次调仓。

## 6. 验收标准

验收按下表顺序执行 20 条用例，其中 14 条是否决项，任一不过即不进入评分。

**验收环境**：我方在全新机器上按 README 启动。leader L1 由我方在 HL 主网官方前端下单，只交易 BTC、ETH、SOL 等流动性较好的币种，每笔成交名义价值不低于 $500。钱包 A 用仓位同步、比例 0.1；钱包 B 用只跟新单、比例 0.2；两者都跟随 L1。

**容差与时限**：follower 仓位与目标之差不超过该币种一个最小数量单位；新成交跟随不超过 10 秒，对账修复不超过 60 秒。

| 编号 | 场景 | 操作 | 预期结果 | 否决项 |
| --- | --- | --- | --- | --- |
| AC-01 | 一键启动 | 全新环境按 README 执行启动命令 | 3 分钟内页面可访问，没有任何手工步骤 | 是 |
| AC-02 | 钱包与看板 | 添加钱包 A、B | 两个钱包的余额、仓位、挂单、成交历史与官方前端一致；私钥不回显 | 是 |
| AC-03 | 仓位同步：复制已有仓位 | L1 预先持有 BTC 多、ETH 空；A 启动跟单 | 60 秒内 A 持有 BTC 多、ETH 空，数量为 L1 × 0.1，杠杆为 min(L1 杠杆, 上限) | 是 |
| AC-04 | 只跟新单：不复制已有仓位 | B 启动跟单 | B 不对 BTC、ETH 建仓，对比页显示两者为锁定 | 是 |
| AC-05 | 新开仓 | L1 市价开 SOL 多 | 10 秒内 A、B 开 SOL 多，数量分别为 L1 × 0.1 和 × 0.2 | 是 |
| AC-06 | 加仓 | L1 加仓 SOL | A、B 按比例加仓 | 是 |
| AC-07 | 部分减仓 | L1 减仓 SOL 50% | A、B 用 reduceOnly 单减到新目标 | 是 |
| AC-08 | 反手 | L1 一笔单把 SOL 多翻成空 | A、B 最终持有 SOL 空，数量等于新目标 | 是 |
| AC-09 | 全部平仓 | L1 平掉 SOL | A、B 的 SOL 仓位为 0，无残仓 | 是 |
| AC-10 | 挂单后成交 | L1 挂一笔不立即成交的 SOL 限价买单，随后改价使其成交 | 挂单期间 A、B 不下单；成交后 10 秒内跟随 | 否 |
| AC-11 | 锁定币种解锁 | L1 平掉 BTC，再重新开 BTC 多 | 平仓时 A 同步平仓、B 无动作；重新开仓后 A、B 都按比例跟随 | 是 |
| AC-12 | 偏差修复 | 在官方前端手动平掉 A 一半 ETH 空仓 | 60 秒内 A 调回目标，日志触发来源为定时对账 | 是 |
| AC-13 | 修改比例 | A 的比例从 0.1 改为 0.2 | 60 秒内 A 所有跟随币种调到新目标 | 是 |
| AC-14 | 停机恢复 | `docker compose stop`；L1 加仓 BTC、平掉 ETH；再 `docker compose start` | 启动后 60 秒内 A、B 调到目标，无重复订单，B 的 ETH 解锁 | 是 |
| AC-15 | 暂停与停止 | 暂停 A，L1 交易后恢复 A；停止 B 并选择平仓 | 暂停期间 A 不下单，恢复后 60 秒内调回目标；B 的跟随币种全部平仓 | 否 |
| AC-16 | 多 leader 并行 | B 改为跟随另一地址 L2 并启动，L1、L2 各自交易 | A、B 各自只跟自己的 leader，互不干扰 | 否 |
| AC-17 | 单币种上限 | A 的单币种上限设为 $100，L1 开一笔使 A 目标超过 $100 的仓位 | A 该币种名义价值不超过 $100，日志记录截断 | 否 |
| AC-18 | 下单失败 | 用余额很少的钱包 C 跟随 L1 | 失败原因可见，按退避重试不刷单，A、B 不受影响 | 否 |
| AC-19 | 执行日志 | 回看以上全部操作 | 每次触发都有日志，字段符合 F5 | 否 |
| AC-20 | 私钥安全 | 检查 API 响应、前端、日志、数据库 | 找不到私钥明文 | 是 |

## 7. 评分标准

否决项全部通过后按下表评分，总分 100，不低于 70 分进入答辩。加分项（第 8 节）最多再加 10 分，不能弥补否决项。

| 维度 | 分值 | 看什么 |
| --- | --- | --- |
| 跟单正确性 | 40 | AC-03 至 AC-18 的通过情况，以及仓位与目标的吻合程度 |
| 健壮性 | 15 | 停机恢复、幂等、同币种下单互斥、HL 接口异常时不误平仓、限频处理 |
| 代码质量与架构 | 15 | 跟单引擎与交易所适配层解耦、模块边界、错误处理、可读性 |
| 前端与数据展示 | 10 | 数据准确完整、刷新及时、操作顺手 |
| 工程化 | 10 | 一键启动、配置管理、单元测试、日志 |
| 安全 | 5 | 私钥存储、访问控制 |
| 文档与取舍 | 5 | README 清晰度，对边界情况的思考与说明 |

**答辩（45 分钟）**

1. 演示（15 分钟）：按第 6 节跑几条核心用例。
2. 代码讲解（20 分钟）：跟单引擎、并发与恢复，以及我们追问的边界情况。
3. 现场修改（10 分钟）：一个小需求变更，看代码是否好改。

## 8. 加分项与不需要做的内容

先完成必做项再考虑加分项；48 小时内做不完很正常，在 README 里写清你会怎么做即可。

**加分项**

- WebSocket 订阅 leader 成交，断线自动重连并补漏，轮询兜底
- 用 cloid（客户端订单号）做下单幂等键
- 按资金比例跟单：比例 = follower 账户价值 / leader 账户价值 × 系数
- 挂单镜像：同步 leader 的限价挂单、改单、撤单和止盈止损
- 一个钱包同时跟多个 leader，同币种仓位合并与归因
- 跟单质量统计：follower 成交均价相对 leader 的滑点、跟单延迟分布
- 风控扩展：币种白名单/黑名单、单钱包总敞口上限、回撤止损
- 告警通知（Telegram 等）：下单失败、偏差长时间未修复
- 在主网上运行的端到端测试

**不需要做**

- 注册登录、多用户体系
- 充值、提现、现货与合约间划转
- 现货和 HIP-3 市场的跟单
- 生产级部署（K8s、CI/CD、监控平台）

## 9. 附录：Hyperliquid API 速查

所有读取走 `POST /info`，所有交易走 `POST /exchange`（需签名）；测试网和主网只差域名。

| 用途 | 测试网 | 主网 |
| --- | --- | --- |
| REST | `https://api.hyperliquid-testnet.xyz` | `https://api.hyperliquid.xyz` |
| WebSocket | `wss://api.hyperliquid-testnet.xyz/ws` | `wss://api.hyperliquid.xyz/ws` |
| 官方前端 | [app.hyperliquid-testnet.xyz](https://app.hyperliquid-testnet.xyz) | [app.hyperliquid.xyz](https://app.hyperliquid.xyz) |

| 用途 | 接口 | 说明 |
| --- | --- | --- |
| 永续仓位、保证金、可提现 | `/info` `clearinghouseState` | 仓位在 `assetPositions`，数量字段 `szi` 带符号 |
| 现货余额 | `/info` `spotClearinghouseState` | — |
| 挂单 | `/info` `openOrders`、`frontendOpenOrders` | 后者带订单类型、触发价等 |
| 成交历史 | `/info` `userFills`、`userFillsByTime` | 前者最多返回最近 2000 条；后者每次最多 2000 条，只能查到最近 10000 条 |
| 订单历史 | `/info` `historicalOrders` | — |
| 市场元数据 | `/info` `meta`、`metaAndAssetCtxs` | `szDecimals`、最大杠杆、标记价 |
| 中间价 | `/info` `allMids` | — |
| 实时成交 | WS `userFills` | 首条消息 `isSnapshot: true` 是历史快照，之后是增量 |
| 订单状态 | WS `orderUpdates` | — |
| 下单、撤单、设杠杆 | `/exchange` `order`、`cancel`、`updateLeverage` | EIP-712 签名，见 Signing |

**注意事项**

- **限频**：REST 每 IP 聚合权重 1200/分钟。`clearinghouseState`、`allMids` 权重 2，其他多数 info 请求权重 20，`userFills` 等还按返回条数追加。WebSocket 每 IP 最多 10 个连接，用户类订阅最多涉及 10 个不同地址。
- **API wallet**：在官方前端的 API 页面为主账户授权一个 API wallet，它只能交易不能提现。下单用 API wallet 私钥签名，查询用主账户地址。
- **测试网领水**：同一地址需在主网充值过才能领取，所以由我方提供已充值的测试钱包。
- **SDK**：Python 官方 [hyperliquid-python-sdk](https://github.com/hyperliquid-dex/hyperliquid-python-sdk)；TypeScript 社区 [nktkas/hyperliquid](https://github.com/nktkas/hyperliquid)。

**官方文档**

- [API 总览](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api)
- [Info endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)、[Perpetuals](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals)
- [Exchange endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint)、[Signing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/signing)、[Nonces and API wallets](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/nonces-and-api-wallets)
- [WebSocket subscriptions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)
- [Tick and lot size](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size)、[Rate limits](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)
- [Testnet faucet](https://hyperliquid.gitbook.io/hyperliquid-docs/onboarding/testnet-faucet)
