# Hyperliquid 个人版跟单系统（Hyperliquid Copy Trader）

单用户使用的 Hyperliquid（HL）永续合约多钱包比例跟单 Web 应用。支持多个自有钱包并行跟随任意 HL 地址的主永续合约交易，通过 `docker compose` 一键启动并持久化运行。

---

## 1. 需求分析（这是干什么的需求？）

### 1.1 一句话定位

这是一个**个人自托管的 Hyperliquid “自动抄作业”网页工具**。  
你在 Hyperliquid 上看中了某个交易高手（Leader），只需在网页里配置好你自己的多个钱包（Follower）、跟单比例和风控上限，系统就会 **7×24 小时自动盯着高手的永续合约成交**，把你每个钱包的仓位同步成「高手仓位 × 你的比例」。

### 1.2 要解决什么问题（真实场景）

| 痛点 | 本系统怎么解决 |
| :--- | :--- |
| **手动跟单来不及**：高手半夜开仓、反手或止损，人盯盘根本跟不上 10 秒内的行情 | 通过 WebSocket 实时监听高手成交，10 秒内（通常 1–2 秒）自动下 IOC 单跟随 |
| **多钱包策略不同**：大号想按 10% 把高手**已有仓位**全复制过来；小号只想按 20% 等高手**新开仓**再跟，甚至跟另一个高手 | 支持同时管理多个自有钱包，每个钱包独立配置跟单对象、模式（`仓位同步` / `只跟新单`）、比例、上限和杠杆 |
| **滑点、部分成交、手动干预导致仓位对不上** | 每 25 秒自动定时对账一次，发现偏差自动补齐；自己手动平掉一半跟随仓位也会被纠正回目标值 |
| **不想把私钥交给第三方托管平台** | 全程本地/自有容器自托管，推荐只授权 **API Wallet 私钥**（只能下单不能提现），且落库加密、永不回显 |
| **事后查不清跟没跟上、为什么没下单** | 提供实时钱包看板（余额/仓位/挂单/成交）、跟单对比页（偏差/是否锁定）和全量执行日志（结果/原因/延迟） |

### 1.3 五大核心功能（F1–F5）

| 编号 | 模块 | 用户能干什么（大白话） |
| :--- | :--- | :--- |
| **F1** | **钱包管理** | 添加、修改、删除多个自己的跟单钱包（至少 2 个能同时跑）；保存后私钥绝不再显示 |
| **F2** | **跟单任务** | 给每个钱包绑定一个 Leader、选模式（仓位同步 / 只跟新单）、设比例/单币上限/最大杠杆/滑点；支持启动、暂停、恢复、停止（可选保留或全平跟随仓位），改参数后立即调仓 |
| **F3** | **钱包看板** | 看自己每个钱包的 4 类数据：余额、当前仓位、当前挂单、历史成交（支持分页/按时间筛选），刷新间隔 ≤ 10 秒，且与官方前端一致 |
| **F4** | **跟单对比** | 按币种把账摆清楚：高手持仓多少、我应该持仓多少、我实际持仓多少、差多少、这个币是不是被锁定了 |
| **F5** | **执行日志** | 每次动作都留底：时间、为什么触发、哪个币、调仓前/目标仓位、下了什么单、成功/部分成交/失败/跳过、失败或跳过原因、跟单延迟 |

### 1.4 范围边界（做什么 vs 不做什么）

- **必做范围**：单用户本地使用、HL **主永续合约**跟单（BTC/ETH/SOL 等主力币种）、多钱包并行、主网验收。
- **明确不做**：注册登录与多用户体系、充值/提现/划转、现货与 HIP-3 市场跟单、生产级 K8s/CI/CD/监控平台。

### 1.5 四条硬性底线（验收一票否决项核心）

1. **跟得准、跟得快**：新成交 ≤ 10 秒跟随，偏差修复 ≤ 60 秒；误差不超过 1 个最小数量单位；挂单未成交绝不乱跟。
2. **绝不乱平仓、绝不重下单**：读高手数据失败/超时必须跳过（绝不能当成高手空仓去平仓）；同钱包同币种同一时刻只能有一笔在途调仓；停机重启后自动恢复状态、解锁已归零币种。
3. **私钥零泄露**：API 响应、前端页面、日志、数据库文件里都找不到任何私钥明文。
4. **一键启动零手工**：全新机器只装了 Docker，执行 `cp .env.example .env && docker compose up -d --build` 后 3 分钟内页面可用，不需要手工建表或跑脚本。

---

## 2. 核心名词解释（零基础速查）

> 下面按“先懂交易，再懂钱包安全，最后懂接口细节”的顺序整理了文档中高频出现的术语。

| 名词 | 标准解释 | 大白话解释 + 举例 |
| :--- | :--- | :--- |
| **Hyperliquid (HL)** | 运行在自有高性能 L1 公链上的去中心化永续合约与现货交易所 | 一个“不用把钱交给公司托管、所有订单和账本都公开透明”的链上版币安/合约交易所。 |
| **主网 (Mainnet) / 测试网 (Testnet)** | 主网使用真实资产结算；测试网用于开发调试，资产无真实价值 | 主网 = 真金白银的赌场；测试网 = 发免费体验金的练手桌。本项目通过 `HL_NETWORK` 切换，默认连主网。 |
| **永续合约 (Perp)** | 没有到期交割日的衍生品合约，可加杠杆做多或做空 | 赌币价涨跌的工具，不会到期强行结算。比如你认为 BTC 会涨，用 \$100 本金加 10 倍杠杆买 \$1,000 的 BTC 合约。 |
| **现货 (Spot) / HIP-3** | 现货指直接买卖代币本身（如 `PURR/USDC`、`@107`）；HIP-3 指第三方部署的自定义永续市场（如 `xyz:XYZ100`） | 现货 = 真买 coins 放兜里；HIP-3 = 别人搭的“分店小盘口”。本项目**只跟主永续市场**（BTC/ETH/SOL 这类主力合约），其他全忽略。 |
| **Leader / Follower** | Leader 是被跟随的带单地址；Follower 是用来跟单的自有钱包 | Leader = 炒股高手（老师傅）；Follower = 你自己的账户（学徒）。老师傅买多少，你按比例跟着买。 |
| **多仓 (Long) / 空仓 (Short) 与 `szi`** | 看涨买入为多仓（`szi > 0`），看跌卖出为空仓（`szi < 0`）；`szi` 是 HL 接口返回的带符号持仓数量 | 正数表示“押涨”，负数表示“押跌”。比如 `szi = +2` 代表持有 2 个 ETH 多单，`szi = -2` 代表持有 2 个 ETH 空单，`0` 代表空仓。 |
| **名义价值 (Notional Value)** | 持仓数量 × 当前价格，代表该仓位的真实总规模 | 你实际控制了多少钱的货。例如本金 \$100 开 5 倍杠杆，名义价值就是 \$500。题目里的“单币种上限 \$100”指的就是这个总规模。 |
| **杠杆 (Leverage)** | 名义价值与所需保证金（本金）的倍数 | 借钱放大收益和风险的倍数。10x 杠杆下币价涨 1% 赚 10%，跌 1% 亏 10%；本项目取 `min(老师傅杠杆, 你设的最大杠杆)`。 |
| **全仓 (Cross) / 逐仓 (Isolated)** | 全仓共享账户全部可用余额抗亏损；逐仓只用分配给该币种的那部分保证金抗亏损 | 全仓 = 把所有钱放一个池子救火，亏穿才一起爆；逐仓 = 每个仓位单独一个小钱包，爆了只亏这一个。跟单时自动与 Leader 保持一致。 |
| **保证金 / 可提现 / 强平价** | 保证金是锁在仓位里的押金；可提现是当前还能转走的余额；强平价是触发系统强制平仓的价格 | 押金 = 压在桌上的筹码；可提现 = 桌上没压进去、随时能揣兜里走人的钱；强平价 = 赔光押金、被系统踢出牌桌的临界价。 |
| **开仓均价 / 标记价 / 中间价** | 开仓均价是你买入的平均成本；标记价（`markPx`）是用于算盈亏和风控的公允价；中间价（`midPx`）是买一和卖一的平均值 | 成本价 = 你花多少钱买的；标记价 = 官方用来算你赚没赚/爆没爆的参考价（防插针）；中间价 = 盘口此刻买卖双方的中间价，用来算下单价。 |
| **未实现盈亏 / 已实现盈亏** | 未实现盈亏是持仓中的浮动账面盈亏；已实现盈亏是平仓落袋后的实际盈亏 | 未实现 = 股票没卖前的账面浮盈浮亏；已实现 = 真正卖掉后锁进钱包的赚亏（扣过手续费）。 |
| **IOC 限价单** | Immediate-or-Cancel（立即成交否则取消）：以限定价格立刻撮合，吃不到的部分马上撤销，不会挂在盘口等待 | 类似“拿 \$105 以内立刻去买包子，现在有几个买几个，没货就算了，绝不站在门口排队等”。HL 下市价单本质就是用带滑点保护的 IOC 限价单模拟。 |
| **滑点 (Slippage)** | 预期成交价（中间价）与可接受最差成交价之间的偏差比例 | 为了保证能立刻买到，愿意多出一点价。例如 SOL 中间价 \$100、最大滑点 1%，买单限价就设为 \$101（卖单设 \$99），宁可贵 1% 也要秒成交，超过 1% 就不买。 |
| **`reduceOnly`（只减仓）** | 仅允许减少现有持仓的订单标志，不会意外把仓位反方向开多 | “安全刹车片”。比如你只有 1 个 ETH 多单，想平仓但怕网速慢发了两单，加上 `reduceOnly` 后第一单平完，第二单会自动作废，绝不会误开成 1 个空单。 |
| **反手 (Flip)** | 从多仓直接变成空仓，或从空仓直接变成多仓 | 原本押涨，突然改成押跌。例如 Leader 把 +10 SOL 一笔改成 -10 SOL；本系统采用**两步法**：先平掉旧仓释放押金，再开新方向。 |
| **`szDecimals` 与 5 位有效数字** | HL 的数量/价格精度规则：数量小数位不超过 `szDecimals`；非整数价格最多 5 位有效数字且小数位 ≤ `6 - szDecimals` | 交易所的“最小刻度”。就像买鸡蛋不能买 0.37 个、定价不能写 \$100.123456。如果不按规矩裁好小数位，交易所会直接拒单。 |
| **最小下单金额（\$10）** | HL 规定普通下单的名义价值至少为 \$10 | 交易所的“最低消费”。低于 \$10 的小碎单会被跳过（**唯一例外**：Leader 全部平仓时，就算你只剩 \$3 残仓也会强行全平清零）。 |
| **主账户地址 vs API Wallet** | 主账户地址（Master）是存钱和持仓的公开地址；API Wallet（Agent）是主账户授权的子密钥，**只能下单交易、不能提现** | 主账户 = 你的银行卡号（用来查余额和账单）；API Wallet = 你发给交易员的“代客下单副卡”（能帮你买卖，但绝不能把钱转走）。 |
| **私钥 & EIP-712 签名** | 私钥是一串 64 位十六进制密钥，用于按以太坊 EIP-712 标准对下单数据做加密签名证明身份 | 私钥 = 绝对不能外泄的“印章/密码”；签名 = 盖个防伪电子章告诉交易所“这笔单真是我发的”，但不会把私钥本身发出去。 |
| **Nonce** | 每笔签名请求附带的唯一递增数字（通常取毫秒时间戳），用于防止请求被重放 | 给每张支票编的“唯一流水号”。HL 会记住最近最大的 100 个编号，同毫秒发两张单如果撞号就会被拒，所以系统用单例计数器确保永远 +1 不重复。 |
| **`cloid`** | Client Order ID，客户端生成的 128 位十六进制自定义订单号 | 你自己给订单贴的“快递跟踪号”。就算下单请求网络抖动，也能凭这个编号核对和追踪到底有没有下成功。 |
| **统一账户 / 投资组合保证金** | HL 的账户抽象模式（`userAbstraction`）：标准模式下现货和合约分开记账；统一账户下现货 USDC 等资产直接共享作合约抵押品 | 标准模式 = 饭卡和公交卡分开充；统一账户 = 一张总卡通用。查询余额时必须先看账户模式，否则会出现“显示余额为 0”或“重复计算两遍”的显示 Bug。 |

---

## 3. 快速启动（与验收步骤完全一致）

> 前置条件：宿主机仅需安装 Docker 与 Docker Compose，无需安装 Node.js 或任何数据库。

```bash
cp .env.example .env
docker compose up -d --build
```

启动完成后（通常 1 分钟内），在浏览器访问：

- **Web 控制台**：`http://127.0.0.1:3000`
- **健康检查**：`http://127.0.0.1:3000/api/health`
- **查看结构化日志**：`docker compose logs -f`

### 环境变量说明（`.env`）

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HL_NETWORK` | `mainnet` | 网络切换：`mainnet`（主网）或 `testnet`（测试网） |
| `PORT` | `3000` | 容器对外映射端口（默认仅绑定 `127.0.0.1`） |
| `ENCRYPTION_KEY` | *(空)* | 32 字节（64 位十六进制）AES-256 主密钥；留空时首次启动自动生成真随机密钥并持久化到卷内 `/app/data/.master.key`（权限 `0600`）。**个人实盘生产建议显式注入并离线备份**，使密钥与数据库卷物理分离 |
| `ACCESS_PASSWORD` | *(空)* | 可选访问密码；配置后对所有页面与 `/api/*` 启用 HTTP Basic Auth（含失败渐进限速）。**个人实盘生产强烈建议开启** |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | *(空)* | 可选实盘无人值守告警配置（或通用 `ALERT_WEBHOOK_URL`）；留空静默，配置后对拒单、回撤熔断、偏差超 90s、API Wallet 临期、宿主机休眠卡顿实时推送 |

> **提示**：`.env.example` 不包含任何真实私钥或硬编码密钥。测试网与主网切换只需修改 `HL_NETWORK` 后执行 `docker compose up -d`。

---

## 4. 技术栈与系统架构

### 4.1 技术选型

| 层级 | 选型 | 说明 |
| :--- | :--- | :--- |
| **运行时** | Node.js 24 LTS (`node:24-alpine`) | 长期支持版本；内置全局 `WebSocket` 与 `node:sqlite`，零 C++ 原生编译依赖 |
| **后端框架** | Fastify 5 + `@fastify/static` + Zod | 同源托管前端静态资源；内置 Pino 结构化 JSON 日志（stdout）与脱敏；全量 Schema 校验 |
| **数据库** | 内置 `node:sqlite` (`DatabaseSync`) | 单容器嵌入式 WAL 数据库，挂载目录卷 `/app/data`，零外部 DB 依赖、秒级启动 |
| **精度计算** | `decimal.js` | 全链路高精度十进制运算，避免 IEEE-754 浮点精度误差 |
| **交易所适配** | `@nktkas/hyperliquid` + `viem` | 完整封装 HL `Info` / `Exchange` / `WebSocket` 客户端与 EIP-712 签名 |
| **前端** | Vite + React 19 + Tailwind CSS | 桌面端极简功能型看板（遵循 Less is More 与 CRAP 原则），5 秒自动刷新 |
| **测试** | Vitest | 一条命令 `npm test` 运行全部纯逻辑与引擎模拟测试 |

### 4.2 系统分层拓扑架构（Layered Architecture）

本系统采用**状态收敛型（Level-Triggered Desired-State Reconciler）**架构，而非按成交增量转发。所有触发源（WebSocket 成交、定时对账、参数变更、启动恢复、停止平仓）统一收敛到同一条幂等对账路径，使 IOC 未成交、部分成交、漏事件、手动干预和停机恢复天然自愈。

```mermaid
flowchart LR
    subgraph Client["前端控制台"]
        UI["React 19 SPA"]
    end

    subgraph Web["接入与安全层"]
        API["Fastify 5 API"]
        Guard["CSRF + Zod + Auth"]
    end

    subgraph Core["核心跟单引擎"]
        Ctrl["任务生命周期锁"]
        Rec["Reconciler 对账器"]
        Mutex["单币种锁 + 钱包资金门控"]
        Calc["Pure Calculator"]
    end

    subgraph Infra["持久化与密钥卷"]
        Repo["SQLite WAL Repo"]
        Crypto["AES-256-GCM"]
        Vol[("Docker Volume /app/data")]
    end

    subgraph Adapt["交易所适配层"]
        Hub["LeaderDataHub 共享WS"]
        Mkt["MarketDataCache"]
        Adp["HLAdapter + Nonce单例"]
        Lim["优先级权重令牌桶"]
    end

    HL(("Hyperliquid L1"))

    UI -->|"同源 HTTP"| API --> Guard
    Guard --> Ctrl --> Rec
    Guard --> Repo
    Rec --> Mutex --> Calc
    Rec --> Repo
    Repo --> Crypto --> Vol

    Hub -->|"防抖唤醒"| Rec
    Rec --> Mkt
    Rec -->|"直连状态与下单"| Adp
    API -->|"看板与对比"| Adp

    Hub & Mkt & Adp --> Lim
    Lim <-->|"WS + REST"| HL
```

### 4.3 模块边界与接口解耦（Clean Architecture 类图）

跟单引擎（`Reconciler` / `Calculator`）仅依赖抽象接口 `ExchangePort`，与 Hyperliquid SDK 彻底解耦，既便于全量 Mock 单元测试，也能在答辩现场 10 分钟内安全扩展新风控策略：

```mermaid
classDiagram
    direction LR

    class Reconciler {
        +reconcileTask(taskId, trigger)
        +reconcileCoin(task, coin, trigger)
        +emergencyKillAll()
    }

    class Calculator {
        +computeTarget(leaderPos, task, meta)
        +planOrder(ctx)
        +formatHLPrice(px, szDec, side)
    }

    class ConcurrencyGuard {
        +withTaskLock(taskId, fn)
        +withCoinMutex(walletId, coin, fn)
        +withWalletMarginGate(walletId, fn)
    }

    class ExchangePort {
        <<interface>>
        +verifyWalletRole(address, signer)
        +getLeaderState(leaderAddr)
        +getFollowerState(walletAddr)
        +updateLeverage(wallet, asset, isCross, lev)
        +placeIocOrder(wallet, orderReq)
    }

    class HLAdapter {
        +verifyWalletRole(address, signer)
        +getFollowerState(walletAddr)
        +updateLeverage(wallet, asset, isCross, lev)
        +placeIocOrder(wallet, orderReq)
    }

    class LeaderDataHub {
        +subscribe(leaderAddr)
        +unsubscribe(leaderAddr)
        +invalidate(leaderAddr)
        +getLeaderState(leaderAddr)
    }

    class NonceManager {
        +nextNonce(signerAddr)
    }

    class PriorityRateLimiter {
        +scheduleTrading(weight, fn)
        +scheduleDashboard(weight, fn)
    }

    Reconciler --> Calculator : 调用纯函数算单
    Reconciler --> ConcurrencyGuard : 控制面与数据面互斥
    Reconciler --> ExchangePort : 依赖抽象端口
    HLAdapter ..|> ExchangePort : 实现
    HLAdapter --> LeaderDataHub : 共享Leader订阅与缓存
    HLAdapter --> NonceManager : 单例单调Nonce
    HLAdapter --> PriorityRateLimiter : 交易优先限流
```

**核心组件职责说明：**

- **`engine/calculator.ts`（纯函数核心）**：零 I/O 副作用，负责目标仓位计算（固定比例 / 净值比例）、向零取整、上限截断、最小金额过滤、严格滑点边界内的 5 位有效数字价格格式化和两步法反手拆单规划。
- **`engine/reconciler.ts`（对账编排器）**：统一编排 WS 成交唤醒、25 秒定时对账、参数热更新、启动自动恢复、回撤熔断与停止平仓；控制面用 **per-`taskId` 锁**串行化启停/改参，数据面用 **per-`(walletId, coin)` 锁 + 先平后开钱包门控**保护资金确定性。
- **`exchange/leaderHub.ts`（Leader 共享中枢）**：复用 **1 条共享 WebSocket 连接**多路订阅所有活跃 `leaderAddress`（忽略 `isSnapshot: true`，30s `ping` + 60s 看门狗重连补漏）；原始成交先同步解锁归零币种，再做 **200ms 防抖（600ms `maxWait`）**，触发时同时清空已完成缓存与在途 `inFlight` 指针。
- **`exchange/marketCache.ts`（行情缓存）**：缓存主永续元数据 `metaAndAssetCtxs`（20s TTL）与 `allMids`（3s TTL，缺失回退 `markPx`），过滤现货 `@N`、HIP-3 `dex:COIN` 及 `isDelisted` 退市币。
- **`exchange/hlAdapter.ts`（交易所适配层）**：`userRole` 四态账户校验（支持主账户与 `subAccount` `vaultAddress` 路由）、`userAbstraction` 统一账户兼容、按需解密注入单例 `NonceManager` 与 `cloid`、优先级令牌桶（交易 > 看板）及 8–10 秒硬超时。

### 4.4 项目目录与核心 API 契约

```text
hl-copy-trader/
├── Dockerfile                  # 多阶段构建 (web + server -> node:24-alpine, chown node:node /app/data)
├── .dockerignore               # 排除 node_modules, .git, .env, data, *.db*, *.key 严防敏感文件打入镜像
├── .gitignore                  # 排除 node_modules, dist, .env, data/, *.db*, *.key
├── docker-compose.yml          # 单服务 127.0.0.1:3000:3000，命名卷 hl-data:/app/data
├── .env.example                # 默认 HL_NETWORK=mainnet，无任何硬编码密钥
├── server/
│   ├── src/
│   │   ├── index.ts            # 启动编排：配置 -> 主密钥自检 -> SQLite -> 自动恢复任务 -> Fastify -> SIGTERM
│   │   ├── crypto.ts           # 原子写入 .master.key (tmp + rename 0600) + AES-256-GCM
│   │   ├── db/                 # node:sqlite 初始化 (WAL/FULL) + withTransaction + 5 表仓储
│   │   ├── exchange/           # types(抽象接口), nonceManager, rateLimiter, marketCache, leaderHub, hlAdapter
│   │   ├── engine/             # calculator(纯函数, 预留策略扩展点), mutex(控制面+数据面锁), backoff, reconciler
│   │   └── api/                # Fastify 路由 (wallets, tasks, logs, health) + 安全中间件
│   └── tests/                  # Vitest 单元测试 (calculator, crypto, nonce, mutex, reconciler)
└── web/                        # Vite + React 19 + Tailwind (F1~F5 四标签单页控制台)
```

| 模块 | 接口路由 | 核心行为与边界契约 |
| :---: | :--- | :--- |
| **F1** | `GET / POST /api/wallets`<br/>`PATCH / DELETE /api/wallets/:id` | 钱包增删改查：调 `userRole(address)` 自动识别主账户（`user`）、子账户（`subAccount`，自动记录 `vaultAddress` 路由）并拦截误填 API Wallet 地址（`agent` 直接 `400` 提示）；仅任务 `stopped` 时允许改 `address`/`privateKey`；响应严格白名单脱敏 |
| **F2** | `GET / POST /api/tasks`<br/>`PATCH /api/tasks/:id`<br/>`POST /api/tasks/:id/{start,pause,resume,stop}`<br/>`POST /api/emergency/kill-all` | 跟单任务管理与**全局一键紧急熔断全平**：兼容必做参数与可选实盘风控参数（净值比例模式、单钱包总敞口上限、最大回撤熔断、币种白/黑名单、防追高滑点保护，默认均为关闭/不限以 100% 兼容标准验收）；`stop(closePositions: true)` 内置 3 次即时补平重试 |
| **F3** | `GET /api/wallets/:id/dashboard`<br/>`GET /api/wallets/:id/fills` | 钱包看板（4s 缓存，合并 `markPx` 与 `userAbstraction`）与成交历史（8s 缓存，无时间筛选走 `userFills`、带时间范围走 `userFillsByTime`，统一归一化按 `time DESC` 倒序分页） |
| **F4** | `GET /api/tasks/:id/comparison` | 对比集合严格取 `union(leader 主永续持仓, followed_coins, locked_coins)`（不混入非跟随手动币种），输出 `leaderPos`、`targetPos`、`followerPos`、`delta`、`isLocked` |
| **F5** | `GET /api/logs` | 执行日志分页筛选（`?taskId=&walletId=&coin=&result=&page=&pageSize=`），UI 映射题目标准中文标签 |

---

## 5. 跟单规则与关键机制实现

### 5.1 实时跟单与幂等对账时序图（Sequence Diagram）

下图展示一次 Leader 成交唤醒（或 25s 定时/改参触发）从信号合并、互斥锁获取、最新链上状态拉取、纯函数算单，到「减仓快车道 vs 开加仓门控」下单与审计落库的完整时序：

```mermaid
sequenceDiagram
    autonumber
    participant HL as Hyperliquid L1
    participant Hub as LeaderDataHub
    participant Rec as Reconciler
    participant Calc as Calculator
    participant Adp as HLAdapter
    participant DB as SQLite WAL

    HL-->>Hub: WS userFills 增量推送 (首行丢弃 isSnapshot)
    Hub->>DB: 若成交后仓位归零且 time >= locked_at 立即删除 locked_coins
    Note over Hub: 200ms 微批防抖 (600ms maxWait) + 清空 cache 与 inFlight
    Hub->>Rec: 唤醒 reconcileCoin (或由 25s 定时 / 改参 / 启动触发)

    Rec->>Rec: 获取 (walletId, coin) 锁 (若忙则置 pendingDirty 合并返回)
    par 并行拉取最新链上真相
        Rec->>Hub: Single-Flight 拉取最新 Leader 仓位 (失败则直接中止本轮)
        Rec->>Adp: 直连 /info 拉取最新 Follower 仓位与净值 (绕过看板缓存)
    end
    Rec->>DB: 二次核验任务仍为 running 并更新 locked / followed_coins

    Rec->>Calc: planOrder(L_c, F_c, taskParams, meta, midPx)
    Calc-->>Rec: 返回调仓计划 (noop / skip / reduceOnly平减仓 / 开加仓 / 两步反手)

    alt Phase A 风险退出快车道 (reduceOnly 平仓 / 减仓 / 反手第 1 腿)
        Note over Rec,Adp: 永久豁免失败退避与资金排队，立即释放保证金
        Rec->>Adp: 提交 reduceOnly IOC 单 (单例 Nonce + cloid)
        Adp->>HL: POST /exchange order
        HL-->>Adp: 返回成交回执 (filled / partial)
    else Phase B 风险增加通道 (新开仓 / 加仓 / 反手第 2 腿)
        Note over Rec,Adp: 检查退避窗口 + 获取 per-walletId 资金门控串行提交
        opt 首次开仓或反手换向
            Rec->>Adp: updateLeverage (同步全逐仓与 min 杠杆)
        end
        Rec->>Adp: 提交 IOC 限价单 (买 FLOOR / 卖 CEIL + cloid)
        Adp->>HL: POST /exchange order
        HL-->>Adp: 返回 filled / partial 或业务拒单原始错误
    end

    Rec->>DB: 写入 execution_logs (含延迟、滑点 bps、cloid) 并更新退避状态
    Note over Rec: 释放锁，若 pendingDirty 为真则缓冲 200ms 重跑一轮
```

### 5.2 各规则实现细节

1. **目标仓位、向零取整（`trunc_sz`）与退市/异常行情防护**
   - 过滤 `meta.universe` 中 `isDelisted === true` 的退市合约（但若 follower 仍有历史残仓且目标为 `0` 则允许平仓），并校验 `markPx > 0`（防止极端异常行情除零）。
   - 全部使用 `decimal.js` 计算：$T_c = \operatorname{trunc}_{sz}(L_c \times r)$，舍入模式为 `Decimal.ROUND_DOWN`（严格向零截断），避免放大敞口。
   - **单币种名义价值上限**：若 $|T_c| \times \text{markPx} > \text{maxNotionalUsd}$，将数量截断至 $\operatorname{trunc}_{sz}(\text{maxNotionalUsd} / \text{markPx})$ 并保留原方向符号，同时在执行日志 `reason` 中记录截断前后的目标值。

2. **IOC 价格与数量精度（严格滑点边界舍入 + 大额整数价格防科学计数法）**
   - 买入限价上限 = `midPx * (1 + maxSlippage)`，卖出限价下限 = `midPx * (1 - maxSlippage)`（若 `allMids` 缺失该币种则回退 `markPx`，两者皆无则安全跳过），订单类型 `tif: "Ioc"`。
   - **价格格式化（严禁使用 JS `.toPrecision()` 防止输出 `"1.05e+5"` 科学计数法导致拒单）**：
     - 当价格 `>= 100000`（如 BTC > \$100,000）时：5 位有效数字无法容纳小数，而 HL 规定**任意位数的整数价格总是合法**，因此直接按买单 `ROUND_FLOOR`、卖单 `ROUND_CEIL` 取整为纯整数字符串（如 `"106486"`），既合法又保留最高精度。
     - 当价格 `< 100000` 时：允许小数位 `decimals = max(0, min(6 - szDecimals, 5 - floor(log10(price)) - 1))`，使用 `Decimal.toFixed(decimals, ROUND_FLOOR | ROUND_CEIL)`（买单向下 `ROUND_FLOOR`、卖单向上 `ROUND_CEIL`，绝对不突破用户设定的最大滑点边界），最后去除小数尾随零（如 `"95000.50"` -> `"95000.5"`）。
   - 数量按 `szDecimals` 向零截断（`Decimal.toFixed(szDecimals, ROUND_DOWN)`）并去尾随零。

3. **最小下单金额（\$10 门槛与全平豁免）**
   - 任务配置校验要求 `maxNotionalUsd >= 10`（避免配置低于协议最小下单额导致永久跳过）。
   - 正常开/加/减仓时，若 $|\Delta_c| \times \text{markPx} < 10$，跳过下单并在执行日志记录 `skipped (below_min_notional)`。
   - **例外（全平不留残仓）**：当目标仓位 $T_c = 0$ 且 follower 当前持仓 $F_c \neq 0$ 时，豁免 \$10 门槛，按 $|F_c|$ 全额下 `reduceOnly: true` IOC 单平净。

4. **反手策略：选择「先平后开（Two-Step）」与分腿日志**
   - 当 $F_c$ 与 $T_c$ 异号（多翻空或空翻多）时，采用**两步法**：
     1. Leg 1：下 `reduceOnly: true` IOC 单全平 $|F_c|$，释放原有保证金，独立记一条执行日志（`flip_leg1_close`）。
     2. 校验 Leg 1 成交回执确认旧仓清零（剩余误差 $\le 10^{-\text{szDecimals}}$）后，按 leader 新方向更新杠杆与保证金模式，再下 Leg 2 开出 $|T_c|$ 并独立记第二条执行日志（`flip_leg2_open`；若 $|T_c| \times \text{markPx} < 10$ 则仅完成平仓并记 `skipped`）。
   - **取舍理由**：相比一笔穿越零点，两步法仅多 ~200–300ms 延迟（远低于 10s 要求），但能避免保证金紧张或杠杆变更时整单被拒导致旧方向残仓未平的问题，且分腿记录保留每笔订单独立的 `cloid` 与成交状态。

5. **杠杆与保证金模式**
   - 在某币种首次开仓前（$F_c = 0$ 且即将开仓，含两步法反手 Leg 2 前），读取 leader 该币种的杠杆倍数和保证金模式（全仓/逐仓），设置 follower 为 `min(leaderLev, task.maxLeverage, assetMeta.maxLeverage)` 且保证金模式与 leader 一致。
   - **手动挂单冲突容错**：若 follower 在该币种存在手动未成交挂单导致 HL 拒绝切换全仓/逐仓模式，记录 HL 原始警告并回退仅更新当前模式下的杠杆倍数（或安全记入日志交由下轮重试），不中断整个对账循环。

6. **锁定与解锁（`locked_coins`）+ 跟随币种隔离（`followed_coins`）+ 防环路校验**
   - **防自跟单与循环跟单**：创建/编辑任务或钱包时强制校验 `leaderAddress` 不得等于系统中任何 follower 钱包地址，防止自己跟自己（`A -> A`）或交叉循环（`A -> B -> A`）引发仓位死循环放大爆仓。
   - **锁定快照**：任务在 `stopped -> running` 转换时，若为「只跟新单（`new_only`）」模式，先拉取 leader 当前持仓（拉取失败则拒绝启动），并在同一 SQLite 事务中将 leader 非零主永续币种写入 `locked_coins`。`paused -> running`（恢复）不会重新锁定。F4 跟单对比页对锁定币种显示有效目标为当前持仓（偏差为 `0`）并高亮标记「已锁定」。
   - **防快照误解锁 + 防抖前同步解锁**：WS `userFills` 回调**第一行强制丢弃 `data.isSnapshot === true` 的历史快照消息**（包括首次连接与每次断线重连后的快照重推，严防几天前的历史平仓记录误解锁当前锁定币种）；对真实增量成交，**在进入 200ms 防抖器之前**结合 `fill.time >= locked_at` 同步检查 `startPosition + signedFillSz === 0`，一旦归零即刻删除 `locked_coins`，确保 100ms 内「平仓并立刻重开」也不漏解锁（AC-11）；停机重启后 `startup` 对账见 `L_c === 0` 同样自动解锁（AC-14）。
   - **非跟随币种保护**：持久化维护 `followed_coins(task_id, coin)`。仅当非锁定币种 $L_c \neq 0$ 时加入 `followed_coins`，仅当 $L_c = 0$ 且 $F_c = 0$ 时移除。因此 follower 钱包上自己手动持有的非跟随币种永远不会被误平，同时 `stop(closePositions: true)` 也能精确只平跟随币种。

7. **控制面/数据面互斥、同钱包「先平后开」资金调度与竞态防护**
   - **控制面 Per-`taskId` 生命周期锁**：串行化同一任务的 `start / pause / resume / stop / patch / deleteWallet` API 操作，消除异步拉取 leader 快照期间双击启动或「启动与停止并发交错」导致的状态覆盖。
   - **WS 200ms 微批防抖 + 600ms `maxWait` 上限**：按 `(leaderAddress, coin)` 做 200ms 尾沿防抖合并拆单，同时设置 **600ms 最大等待上限（`maxWait`）**——即使 leader 连续十几秒高频扫单，也不会把防抖计时器无限推迟超过 10 秒时限（AC-05），并保留本批次首笔成交时间戳计算真实跟单延迟。
   - **数据面 Per-`(walletId, coin)` 互斥锁 + `pendingDirty`**：同一钱包同一币种在途调仓时，新触发仅置 `pendingDirty = true`；若本轮发生真实成交且需重跑，缓冲 **200ms** 后直连 `/info`（严禁读看板缓存，且下单后主动失效该钱包看板缓存）再跑一轮，杜绝因读到旧仓位而重复下单。
   - **同钱包多币种资金调度（「先释放、后占用」+ 开加仓串行门控）**：
     - 当同一钱包多币种同时触发调仓（如启动同步、修改比例、定时全量对账或多币种并发成交）时，**第一阶段优先并发执行所有 `reduceOnly` 减仓/平仓单**（走风控快车道，零排队立即释放保证金）；**第二阶段对占用新保证金的开仓/加仓单通过轻量级 `per-walletId` 资金门控串行提交**（单笔仅 ~150ms，不同钱包 A/B/C 之间仍完全并行）。
     - 这一设计既彻底消除了「同钱包多币种同时读到同一份可用余额并发抢占保证金、或新开仓跑在旧平仓前面误报余额不足」的竞态，又保留了真实余额不足时由 HL 链上原子拒单并返回原始错误触发 AC-18 退避的准确性。
   - **Single-Flight 缓存与在途指针同时失效**：WS 成交触发 `leaderHub.invalidate(leaderAddress)` 时，同时清空已完成缓存与正在飞行中的 `inFlight` 指针，防止误复用成交前发出的过期在途请求。
   - **双重状态核验**：`reconcileCoin` 在拿到互斥锁并完成异步行情拉取后，再次从 SQLite 核验钱包仍存在且 `task.status === 'running'`（非 `stop_close`），杜绝「点击停止平仓瞬间在途开仓单落单」的竞态。

8. **主账户/子账户/API Wallet 四态校验、账户抽象兼容、单例 Nonce 与幂等键（`cloid`）**
   - **主账户 / 子账户 / API Wallet 链上四态防呆校验**：保存钱包时先调 `/info` `userRole(address)`：
     1. 若 `role === 'agent'`：用户误将 **API Wallet 地址**填入了主地址栏，直接 `400` 明确提示改填主账户或子账户地址（拦截最常见的新手配置错误）。
     2. 若 `role === 'subAccount'`（HL 子账户无独立私钥，归属 `data.master`）：核验签名私钥属于 `data.master` 或其未过期授权 Agent（`extraAgents.validUntil > now`），并自动标记该钱包在 `/exchange` 下单与改杠杆时附带 `vaultAddress: wallet.address`。
     3. 若 `role === 'user'`（标准主账户）：核验签名私钥等于主账户自身或其未过期授权 Agent，`vaultAddress` 留空。
     4. 若运行期 API Wallet 过期或被用户在官方前端吊销（HL 返回 `does not exist`），立即记入明确鉴权错误日志并进最大退避。
   - **账户抽象口径兼容（AC-02）**：查询看板时结合 `/info` `userAbstraction` 判断账户模式（`default` 标准隔离账户 vs `unifiedAccount` / `portfolioMargin` 统一保证金账户），按对应模式读取 `clearinghouseState` 与 `spotClearinghouseState`，避免统一账户下重复累加或漏计现货 USDC 抵押品；成交历史对 `userFills`（倒序）与 `userFillsByTime`（正序）统一归一化为 `time DESC` 排序后再分页。
   - **进程级单例 Per-Signer 单调 Nonce**：Hyperliquid 按签名地址维护最近 100 个最大 Nonce 的滑动窗口。每次下单按需构建 `ExchangeClient` 时，强制注入进程级单例 `NonceManager`（按 `signerAddress` 维护 `nextNonce = Math.max(Date.now(), lastNonce + 1)`），确保同钱包多币种（或同主账户下多子账户共享同一 API Wallet）并发下单零 Nonce 碰撞。
   - **客户端幂等键（`cloid`）**：每笔下单生成 128-bit 十六进制 `cloid` 传给 HL 并落入执行日志，便于链上回溯与防重。

9. **回执精细判定、减仓豁免退避、强平/停止平仓兜底与日志去噪**
   - **成交 vs 部分成交精确判定与延迟防负值（F5）**：HL 对 IOC 完全成交与部分成交均返回 `{ filled: { totalSz, ... } }`，代码显式比对 `Decimal(totalSz) < Decimal(requestedQty)` 区分记录 `partial` 与 `filled`；延迟统一取 `Math.max(0, submitTs - firstFillTs)`，消除容器与交易所微小时间漂移产生的负数毫秒。
   - **Leader 强平与 ADL 覆盖（3.5 节）**：标准订单簿强平直接推送 `userFills` 秒级跟随平仓；即使触发 HL Backstop Liquidation（直接划转 HLP 清算金库而无常规撮合成交推送）或自动减仓（ADL），25 秒定时对账通过 `clearinghouseState` 与 `followed_coins` 比对也会自动将 follower 同步平仓。
   - **停止并平仓（`stop(closePositions: true)`）即时重试兜底（AC-15）**：任务切为 `stopped` 后不再参与定时对账，为防止单次 IOC 因瞬时插针部分成交留残仓，`stop` 流程对每个 `followed_coins` 内置最多 **3 次即时补平重试**（间隔 500ms 刷新最新仓位与中间价），确认 `F_c === 0` 后清理并返回平仓明细。
   - **Leader 读取失败绝不误平仓**：所有外部 HTTP 请求均设 **8–10 秒硬超时（`AbortSignal.timeout`）**；拉取 leader 状态超时或异常时，直接中止本轮并记录 `skipped (leader_fetch_failed)`，绝不将失败视作 `L_c = 0`。
   - **单 WS 连接多路复用 + 心跳看门狗**：所有活跃 leader 共享 **1 条** WebSocket 连接动态增删 `userFills` 订阅（活跃不同 leader 地址上限校验 ≤ 10）；每 30 秒发送 `{"method":"ping"}`，60 秒无响应强制断开重连并触发全量对账补漏。
   - **优先级权重限流（Token Bucket）**：针对 HL `1200 weight/min` 限频，进程内按**交易/对账 > 看板查询**分配配额；剩余配额低于 20% 时看板自动降级读缓存，死保交易链路不触发 429。
   - **减仓/平仓永久豁免退避 + 分级错误退避 + 定时跳过日志去噪**：
     - **风控铁律（减仓永不退避）**：退避检查置于 `calculator.planOrder` 之后——**凡是 `reduceOnly: true`（减仓、全平、反手 Leg 1 平仓）的风控退出单，无条件豁免失败退避**！绝不因先前「保证金不足加仓失败」的退避锁，阻断后续行情暴跌时的跟随止损/平仓。
     - **分级退避**：IOC 未吃单或瞬时网络超时**不进长退避**（下轮 25s 定时对账立即补齐）；确定性开/加仓拒单（如 `Insufficient margin`，AC-18）进入 `30s -> 60s -> 120s -> 300s -> 600s` 指数退避，参数变更或停止平仓时绕过退避，成交后清零。
     - **日志去噪（AC-19）**：事件触发（`ws_fill / param_change / startup / stop_close`）的每次跳过均完整落库；而 25 秒定时对账遇到状态完全未变的重复跳过（如同一 `< $10` 微小偏差或同一退避窗口内）按指纹去重，既完整保留每次真实触发记录又防止每小时刷出上百条重复噪音。

### 5.3 核心状态机（State Diagrams）

#### 跟单任务生命周期状态机

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Stopped : 创建任务

    Stopped --> Running : POST /start
    Stopped --> Stopped : PATCH 全量参数

    Running --> Running : PATCH 热更新比例或风控
    Running --> Running : 容器重启自动恢复
    Running --> Paused : POST /pause
    Running --> Stopped : POST /stop 或回撤熔断

    Paused --> Running : POST /resume
    Paused --> Stopped : POST /stop

    note right of Stopped
        允许修改 leader 与 mode
        stop 可选 3 次重试全平跟随仓位
    end note

    note right of Running
        启动时 new_only 拍锁定快照
        resume 恢复时不重新锁定
    end note
```

#### 单币种锁定与跟随状态机

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Untracked

    Untracked --> Locked : new_only 启动时已有仓位
    Locked --> Untracked : Leader 仓位归零解锁

    Untracked --> Followed : sync 启动或新开仓
    Followed --> Followed : 正常加减仓与偏差修复
    Followed --> Closing : Leader 归零或任务停止平仓

    Closing --> Closing : 部分成交等待补平
    Closing --> Untracked : Follower 确认清零移除
```

---

## 6. 数据持久化、表结构与安全设计

### 6.1 SQLite 持久化与事务策略

- **启动参数（每次打开连接自动执行）**：`PRAGMA journal_mode = WAL`、`PRAGMA synchronous = FULL`、`PRAGMA busy_timeout = 5000`。
- **目录级挂载与优雅关闭**：`docker-compose.yml` 挂载完整目录卷 `/app/data`（确保 `app.db`、`app.db-wal`、`app.db-shm` 一致落盘），监听 `SIGTERM`/`SIGINT` 停掉对账循环并调用 `db.close()` 触发 WAL checkpoint。
- **无外键约束 + 显式应用层事务**：不开启数据库级 `ON DELETE CASCADE`。删除钱包时在 `repo.ts` 的 `withTransaction`（`BEGIN IMMEDIATE`）中显式清理 `locked_coins`、`followed_coins`、`copy_tasks`、`wallets`；而 **`execution_logs` 作为只追加审计日志永久保留**（冗余 `wallet_name` 快照，删除钱包后历史日志依然完整可读）。

### 6.2 逻辑表关系图（ER Diagram）

> 注：下图连线为**应用层维护的逻辑关系**（非 SQLite 数据库级外键约束）。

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
        text sizing_mode "fixed_ratio or equity_ratio"
        text ratio "Decimal string"
        text max_notional_usd "Per-coin cap"
        text max_total_notional_usd "Optional wallet cap"
        text max_drawdown_pct "Optional HWM breaker"
        text max_price_drift_pct "Optional anti-chase"
        text coin_whitelist "Optional JSON list"
        text coin_blacklist "Optional JSON list"
        text peak_equity_usd "Tracked peak equity"
        integer max_leverage "Max leverage"
        text max_slippage "Default 0.01"
        text status "running, paused, stopped"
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

    EXECUTION_LOGS {
        integer id PK
        integer task_id "Immutable ref"
        integer wallet_id "Immutable ref"
        text wallet_name "Snapshot"
        text trigger_source "Trigger enum"
        text coin
        text pos_before "Signed decimal"
        text target_pos "Signed decimal"
        text side "buy, sell, null"
        text order_qty "Unsigned decimal"
        text result "Order outcome"
        text reason "Error or skip note"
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
    WALLETS ||--o{ EXECUTION_LOGS : "1 to N audit"
    COPY_TASKS ||--o{ EXECUTION_LOGS : "1 to N audit"
```

### 6.3 五张核心表结构说明

| 表名 | 主键 / 索引 | 核心用途与不变量 |
| :--- | :--- | :--- |
| **`wallets`** | `PK(id)`, `UNIQUE(address)` | 存储 follower 主账户/子账户地址、`is_subaccount` 标记（为 `1` 时下单自动注入 `vaultAddress`）与 AES-256-GCM 加密后的 API Wallet 私钥。 |
| **`copy_tasks`** | `PK(id)`, `UNIQUE(wallet_id)` | 每个 follower 钱包绑定一个跟单任务配置与运行状态（`running`/`paused`/`stopped`）；金额/比例均用 `TEXT` 存十进制字符串避免精度丢失。 |
| **`locked_coins`** | `PK(task_id, coin)` | 持久化「只跟新单」模式下启动时锁定的 leader 已有持仓币种；归零即删，停机重启不丢（AC-04 / AC-11 / AC-14）。 |
| **`followed_coins`** | `PK(task_id, coin)` | 持久化当前任务已接管跟随的币种集合；仅当 `L_c === 0` 且 `F_c === 0` 时移除，保证非跟随币种永不被误平（AC-09 / AC-15 / 3.5 节）。 |
| **`execution_logs`** | `PK(id)`, `IDX(task_id, created_at DESC)` | F5 全量执行审计日志（只追加不级联删，启动时可按最近 10,000 条滚动清理控体积）；支持按任务/钱包/币种/结果分页查询（AC-19）。 |

### 6.4 安全设计

- **私钥全链路零明文（AC-20）**：
  - 自动生成 `/app/data/.master.key` 时采用**临时文件写入（权限 `0600`）+ 原子 `rename`**，防止进程崩溃留下半截损坏密钥文件；配置 `.gitignore` 与 `.dockerignore` 强制排除 `.env`、`data/`、`*.db*`、`*.key`，杜绝本地调试密钥或数据库被误提交或打包进 Docker 镜像层。
  - 落库前使用 **AES-256-GCM**（每行独立 12 字节随机 IV + AuthTag）加密；启动时执行主密钥自检，密钥不匹配直接 Fail-Fast。
  - 私钥格式解析与 `privateKeyToAccount` 统一包裹无回显 `try/catch`（异常仅抛通用提示 `"Invalid private key format"`，严防底层库把非法输入带进 `err.message` 写入日志）。
  - 仅在下单瞬间于内存解密构建签名器，修改/删除钱包立即失效旧签名器。
  - API 返回严格白名单投影（不含任何密钥字段）并设置 `Cache-Control: no-store`；Pino 日志配置 `redact` 且关闭请求体打印。
- **网络、容器权限与本地安全防护**：
  - Dockerfile 在切换非特权 `USER node` **之前**预先创建 `mkdir -p /app/data && chown -R node:node /app/data`（确保 Docker 初始化命名卷 `hl-data` 时自动继承 `node` 属主权限，避免首次启动 `EACCES` 崩溃影响 AC-01）。
  - 端口默认绑定 `127.0.0.1:3000`；同源托管无通配符 CORS；所有写接口强制 `Content-Type: application/json`，校验 `Host` 白名单（`127.0.0.1` / `localhost`）、校验 `Origin` 同源并拦截 `Sec-Fetch-Site: cross-site` 请求，无死角防范本地 CSRF 与 DNS Rebinding 攻击（同时保持本地 `curl` 调试无阻碍）。
  - 若配置 `ACCESS_PASSWORD`，对双方做固定长度 SHA-256 摘要后执行 `crypto.timingSafeEqual` 恒定时间比对，避免密码长度侧信道泄露。

### 6.5 并发跟单下的账户资金准确性与安全控制体系

系统通过**「链上单一真相源 + 应用层五道资金护栏」**保障并发交易下的金额准确与本金安全：

1. **不在本地维护“影子余额账本”，以 HL 链上清算引擎为唯一资金真相源**：合约账户的可用保证金受实时未实现盈亏、每小时资金费率、手续费和手动操作影响时刻变化；本地数据库若自建余额扣减账本必然发生漂移。所有真实扣款与保证金充足性最终由 HL L1 撮合清算引擎按区块共识顺序原子校验，物理上杜绝双花或非法透支。
2. **总目标封顶而非单笔封顶（防并发累加超限）**：`maxNotionalUsd` 约束作用于**币种目标总持仓 $T_c$**（而非单次增量 $\Delta_c$），配合 `Per-(walletId, coin)` 锁与直连重查最新 `clearinghouseState`，无论并发触发多少次，单币种总敞口永远被硬钉在 `maxNotionalUsd` 以内（AC-17）。
3. **同钱包多币种「先平后开」+ 开加仓串行门控（防保证金并发踩踏）**：多币种并发调仓时，`reduceOnly` 减/平仓单优先并发执行释放资金，占用保证金的开/加仓单经 `per-walletId` 门控有序提交，避免多币种同毫秒读同一份余额盲目并发抢单，同时确保减仓止损通道永远零阻塞。
4. **单向保守精度与 `reduceOnly` 物理防反向**：数量计算一律 `ROUND_DOWN` 向零截断（绝不放大杠杆与敞口）；IOC 买价 `ROUND_FLOOR`、卖价 `ROUND_CEIL`（成交成本绝不越过 `maxSlippage` 上界）；所有平/减仓强制携带 `reduceOnly: true`，即使并发与手动平仓撞车，交易所底层也绝不会误开反向仓位。
5. **账户级爆炸半径隔离**：API Wallet 权限物理锁死无法提现；支持 HL 子账户（`subAccount` + `vaultAddress`）实现单跟单任务独立资金池隔离；多钱包间 `Promise.allSettled` 隔离，单钱包余额不足（AC-18）绝不波及其他钱包。

### 6.6 个人实盘生产级增强体系（「默认旁路保验收 + 实盘开启保本金」）

为满足**个人真金白银 7×24 小时无人值守跟单**的生产标准，系统在核心引擎之上内置 6 项实盘风控与运维能力。**所有扩展风控字段默认均为 `fixed_ratio` / `null`（不启用）**，确保考官按默认参数验收 AC-01 ~ AC-20 时零干扰，而在个人实盘时可按需一键开启：

1. **按资金净值比例跟单（`sizing_mode = 'equity_ratio'`，防 Leader 充钱导致跟单方被动高倍爆仓）**：
   - 固定数量比例（`fixed_ratio`）在 Leader 突然向账户大额充值并按新本金开仓时，会导致小资金跟单钱包有效杠杆暴增爆仓。
   - 开启 `equity_ratio` 后，动态计算有效比例 $r_{\text{eff}} = (\text{Follower 账户净值} / \text{Leader 账户净值}) \times \text{风险系数}$，使跟单钱包的真实杠杆风险始终与 Leader 严格对齐。
2. **单钱包总敞口上限（`max_total_notional_usd`）+ 币种白/黑名单 + 防追高保护（防小币种杀猪盘）**：
   - **总敞口硬顶**：防止单币种上限 \$1,000 合法、但 Leader 同时开 30 个币种把全仓总敞口顶到 \$30,000 爆仓；超总上限时仅允许减/平仓，禁止新开/加仓。
   - **流动性过滤与防追高（`coin_whitelist` / `coin_blacklist` / `max_price_drift_pct`）**：实盘可锁定仅跟 `BTC/ETH/SOL/HYPE` 等高流动性主力币，或开启价格偏离保护——当盘口 `midPx` 相比 Leader 成交价已恶化超过阈值（如小币种瞬间拉盘插针猎杀跟单者）时拒绝追高接盘。
3. **高水位最大回撤熔断（`max_drawdown_pct`）+ 全局一键紧急全平（Kill Switch）**：
   - 实时追踪任务运行期间账户净值高水位（`peak_equity_usd`）；一旦净值回撤触及阈值（如 `15%`），立即自动触发**硬熔断**：将任务置为 `stopped`、对全部 `followed_coins` 执行 3 次重试 `reduceOnly` 紧急清仓、写入最高优日志并推送告警。
   - 控制台顶部提供带二次确认的**「全局紧急全停并全平」**按钮（`POST /api/emergency/kill-all`），极端行情 2 秒内一键切断所有钱包敞口。
4. **跟单质量实盘监控（滑点 bps 与延迟统计，识别“不可跟的高频刷单 Leader”）**：
   - 每次成交自动记录 `leader_px`、HL 回执真实成交均价 `avg_fill_px` 与相对滑点 `slippage_bps`（基点），统计平均滑点、P50/P95 延迟与成交率。实盘跑 10–20 单即可量化判断某 Leader 是否因高频吃单手续费+滑点损耗而不适合跟随。
5. **7×24 本地无人值守看门狗与主动告警（Telegram / Webhook）**：
   - **宿主机休眠/时钟跳变检测**：在个人 Mac 上跑 Docker 最怕合盖休眠导致停跟及唤醒后虚拟机时钟漂移拒单。定时循环内置墙钟跳变检测（25s 周期实际耗时 `> 45s` 立即触发 `SYSTEM_STALL` 告警、强制重连 WS 并做全量对账校准）。
   - **API Wallet 临期预警**：周期性检查 `extraAgents.validUntil`，在签名密钥到期前 **48 小时**提前在页面横幅与 Telegram 发出续期预警，绝不等到盘中失效才发现。
   - **关键异常推送（60s 同类限频防轰炸）**：回撤熔断、余额不足/鉴权拒单、仓位偏差持续 > 90 秒未修复、WS 断连超 60 秒均即时推送手机通知。
6. **实盘密钥分离与 SQLite 每日自动热备**：
   - 个人实盘通过外部环境变量注入离线备份的 `ENCRYPTION_KEY` + 强 `ACCESS_PASSWORD`（使主密钥与 `/app/data` 数据卷物理分离）；每日自动调用 SQLite 在线备份保留最近 7 天快照（`/app/data/backups/`，权限 `0600`）。

---

## 7. 单元测试与验证命令

```bash
npm test
```

单元测试覆盖：
- `calculator.test.ts`：目标仓位与向零取整、单币种上限截断、\$10 最小下单额与 `T_c = 0` 全平豁免、加减仓 `reduceOnly` 判定、两步法反手拆单、HL 5 位有效数字 + `6 - szDecimals` 价格格式化。
- `crypto.test.ts`：AES-256-GCM 加解密闭环、随机 IV 唯一性、密文篡改校验。
- `nonce.test.ts`：同毫秒高并发下的严格单调递增 Nonce 生成。
- `mutex.test.ts`：同 `(walletId, coin)` 并发触发的互斥串行与 `pendingDirty` 合并执行。
- `reconciler.test.ts`：基于 Mock `ExchangeAdapter` 覆盖仓位同步、只跟新单锁定/解锁、Leader 接口异常不误平仓、非跟随币种不受影响、下单失败退避隔离与停机恢复。

---

## 8. 已知限制、取舍说明与未完成项

1. **手动操作行为说明**：follower 钱包上**非跟随币种**的仓位不会被引擎触碰；但在**跟随币种**上通过官方前端手动加减仓造成的偏差，会在下一轮定时对账（≤ 25 秒）被自动纠正回目标仓位。
2. **运行中切换 Leader/模式**：为避免不同 leader 的 `locked_coins` 与 `followed_coins` 状态串台，要求先停止任务再修改 `leaderAddress` 或 `mode`（运行中修改返回 `409 Conflict`）；跟单比例、上限、杠杆、滑点均支持运行中热更新并立即调仓。
3. **停机期间「平仓再重开」边界**：按题目 3.2 节规范，「只跟新单」锁定币种是否归零以当前 leader 仓位判断；若停机期间 leader 将某锁定币种平仓归零且重启前又重新开仓，重启后该币种仍保持锁定。
4. **单机部署边界与多租户演进（为什么不引入 Redis / MQ）**：
   - 本题为单用户、单容器部署，且跟单属于**状态收敛（折叠合并最新状态）**而非必须逐条消费的 FIFO 事件流；进程内互斥锁 + 200ms 防抖 + SQLite 延迟最低、零外部故障面，也保证 `docker compose up` 一键极速启动。
   - 若未来演进为多用户 SaaS（百/千级钱包水平扩展），可拆分为：`WS Ingestor` -> NATS / Redis Streams -> 按 `walletId` 一致性哈希分片的多个 `Reconciler Worker`（单写者分片，无需分布式锁）+ PostgreSQL。
5. **加分项与实盘生产级扩展规划**：
   - **核心必含（Phase 1–4 同步落地）**：WebSocket `userFills` 单连接多路复用 + 心跳看门狗重连补漏 + 定时对账兜底；`cloid` 客户端订单幂等键。
   - **实盘生产级风控包（Phase 5 模块化落地，默认旁路不干扰标准验收）**：按资金净值比例跟单（`equity_ratio`）、单钱包总敞口上限 + 币种白/黑名单 + 防追高价格偏离保护、高水位最大回撤自动熔断清仓 + 全局一键 Kill Switch、成交均价滑点（bps）与延迟质量统计、Telegram/Webhook 异常告警 + API Wallet 48h 临期预警 + 宿主机休眠卡顿检测。
   - **后续可选演进**：限价挂单镜像（同步 `openOrders` 与止盈止损）、单钱包同时跟多 leader 的同币种仓位合并与归因。
6. **UI 设计取舍**：遵循 Less is More 与 CRAP 原则实现桌面端高信息密度功能看板，优先保障数据准确性与 20 条验收用例操作效率，未做移动端小屏适配。

---

## 9. 实际投入时间

> *(待项目开发与主网验收完成后按实际耗时填写)*

| 阶段 | 预计耗时 | 实际耗时 |
| :--- | :---: | :---: |
| 架构设计与纯逻辑/单测 | 2.5h | - |
| HL 适配层、缓存与安全存储 | 3.0h | - |
| 对账引擎、并发互斥与恢复 | 3.5h | - |
| REST API 与前端看板 | 2.5h | - |
| Docker 化、主网实盘验收与文档 | 2.5h | - |
| **合计** | **14.0h** | **-** |
