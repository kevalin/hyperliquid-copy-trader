## Purpose

定义 V2 实盘风控能力：净值比例跟单、单钱包总敞口上限、币种过滤、防追高价格偏离保护、高水位最大回撤熔断与全局一键紧急全平。所有增强默认关闭或保持 V1 行为，不得破坏既有状态收敛主链路与订单意图安全。

## ADDED Requirements

### Requirement: 净值比例跟单

任务 MUST 支持 `sizingMode`（`fixed_ratio` | `equity_ratio`，默认 `fixed_ratio`）。`equity_ratio` 模式下系统 MUST 使用当轮读取的 `Follower 账户净值 / Leader 账户净值 × ratio(风险系数)` 作为有效比例计算目标仓位；任一净值缺失、非有限或 ≤ 0 时 MUST 安全跳过该轮，不得按 0 清仓或下新单。任务响应 MUST 返回 `sizingMode`，且既有任务默认值保持 `fixed_ratio`。

#### Scenario: 动态净值比例
- **WHEN** 任务启用 `equity_ratio`，Leader 净值 100000、Follower 净值 10000、`ratio` 为 1，Leader BTC 持仓 2
- **THEN** 本轮有效比例为 0.1，目标 BTC 仓位为 0.2（按 `szDecimals` 截断并受既有单币种上限约束）

#### Scenario: 净值不可用安全跳过
- **WHEN** `equity_ratio` 模式下 Leader 净值缺失或为 0
- **THEN** 本轮记录跳过/中止原因，Follower 已有仓位不被错误平仓，不产生新订单

#### Scenario: Leader 净值大增避免被动加杠杆
- **WHEN** Leader 充值后净值翻倍但持仓数量不变，其他参数不变
- **THEN** 有效跟单比例下降，Follower 目标仓位相应降低而不会维持原高倍敞口

### Requirement: 单钱包总敞口上限

任务 MUST 支持可选 `maxTotalNotionalUsd`。配置非空时，系统 MUST 在任何非减仓 leg（开仓/加仓/反手开新仓）提交前按最新 Follower 账户状态与行情重算钱包全部永续仓位总名义价值；若 `当前总名义 + 本腿名义 > 上限` MUST 跳过该腿并记录原因 `max_total_notional`。减仓、平仓与反手平旧仓 MUST 永远允许，不受该上限阻塞。

#### Scenario: 总敞口触顶阻止新开仓
- **WHEN** 钱包已有 BTC 名义 $900，总敞口上限 $1000，Leader 新开 ETH 目标名义 $200
- **THEN** ETH 开仓 leg 被跳过并记录 `max_total_notional`，BTC 仓位不受影响

#### Scenario: 减仓释放额度后再允许开仓
- **WHEN** 同轮先完成 BTC 减仓 $300 释放额度，之后 ETH 开仓 $200 使总名义不超过 $1000
- **THEN** BTC 减仓正常执行，ETH 开仓按重算后的最新敞口获准提交

#### Scenario: 超限时仍允许减仓
- **WHEN** 当前总名义已超过上限，Leader 减少某币种持仓
- **THEN** 对应 reduceOnly 减仓 leg 仍正常提交执行

### Requirement: 币种白名单与黑名单

任务 MUST 支持可选 `coinWhitelist` 与 `coinBlacklist`（规范化大写数组）。白名单非空时仅允许白名单币种；黑名单中的币种 MUST 被排除，且黑名单优先于白名单。被过滤币种 MUST 不执行开仓/加仓/反手开新仓，但已有仓位的 reduceOnly 减仓/平仓 MUST 仍可执行；跳过 MUST 记录原因 `coin_filtered`。配置校验 MUST 拒绝非法类型/空元素，并通过接口与任务视图返回规范化数组或 null。

#### Scenario: 只跟随白名单币种
- **WHEN** 白名单为 `["btc","eth"]`，Leader 持有 BTC、SOL，Follower 均无持仓
- **THEN** 仅对 BTC 生成/执行调仓计划，SOL 不新开仓并记录过滤原因

#### Scenario: 黑名单优先
- **WHEN** 白名单与黑名单同时包含 ETH
- **THEN** ETH 被视为被过滤，不新增 ETH 风险敞口

### Requirement: 防追高价格偏离保护

任务 MUST 支持可选 `maxPriceDriftPct`（`[0, 1)`，如 `0.01` 表示 1%）。配置非空时，系统 MUST 使用 Leader 最近时效成交参考价（WS `userFills` 的 `px`，缺失时可回退 Leader 持仓 `entryPx`）与当前可成交参考 `midPx` 比较：买单不利偏移 `(midPx - refPx) / refPx`，卖单不利偏移 `(refPx - midPx) / refPx`；超过阈值时 MUST 跳过开/加仓/反手开新仓 leg 并记录 `price_drift_exceeded`。减仓与平仓 MUST 不受该保护阻止；无任何参考价时 MUST NOT 误阻止正常对账。

#### Scenario: 插针追高被拒绝
- **WHEN** Leader 最近 BTC 买入成交价 100000，当前买盘 midPx 103000，阈值 1%
- **THEN** 买单开/加仓 leg 被跳过并记录 `price_drift_exceeded`，已有仓位与减仓不受影响

#### Scenario: 卖单反向偏离保护
- **WHEN** Leader 最近卖出参考价 100，当前 midPx 98，阈值 1%
- **THEN** 卖单开仓 leg 被视为不利偏移 2% 并跳过

### Requirement: 高水位最大回撤熔断

任务 MUST 支持可选 `maxDrawdownPct`（`(0, 1)`）。运行期间系统 MUST 持久化/跟踪账户净值高水位 `peak_equity_usd`；当回撤 `(peak - currentEquity) / peak >= maxDrawdownPct` 时 MUST 触发熔断：中止本轮普通调仓（尤其禁止加仓）、写入审计日志与告警、并调用停止并平仓流程（沿用最多 3 次 reduceOnly 重试与 `closing` 失败保持语义）。停止成功后 MUST 清空高水位；暂停恢复保留同一运行周期高水位；新启动周期初始化。

#### Scenario: 回撤触发自动平仓
- **WHEN** 峰值净值 10000，当前净值 8400，`maxDrawdownPct` 为 0.15
- **THEN** 触发熔断，本轮不加仓，调用停止并平仓，发出带任务与回撤数值的告警

#### Scenario: 未达阈值继续跟单
- **WHEN** 峰值净值 10000，当前 9000，阈值 0.15
- **THEN** 不触发熔断，继续正常对账，峰值保持 10000

### Requirement: 全局紧急全停并全平

系统 MUST 提供需要认证与 JSON/Origin/Host 防护的 `POST /api/emergency/kill-all`。调用时 MUST 对所有 `running` 或 `paused` 任务并行发起停止并平仓流程，单任务失败 MUST NOT 阻断其他任务，并返回每个任务的 `taskId`、最终状态与错误摘要及汇总计数。控制台 MUST 提供带二次确认的紧急全停入口并展示结果。

#### Scenario: 多钱包一键切断
- **WHEN** 两个任务处于 running，用户确认紧急全停
- **THEN** 两个任务并行进入平仓/停止流程，接口返回各自结果；一个钱包平仓失败时另一个仍完成

#### Scenario: 无活跃任务调用
- **WHEN** 没有 running/paused 任务时调用
- **THEN** 返回成功空结果，不改变 stopped/paused 以外状态与既有数据

### Requirement: 风控配置与兼容

新任务字段 MUST 可创建与热更新（参数变更触发对账）；未传或显式 null 时 MUST 保持默认关闭/不限；非法值 MUST 返回 400 校验错误。V1 数据库 MUST 在启动时幂等迁移新增列，既有任务读取为默认值且行为不变。

#### Scenario: 旧数据库无缝升级
- **WHEN** 使用 V1 数据库文件启动 V2 服务
- **THEN** 自动新增列，既有任务 `sizing_mode='fixed_ratio'`、新增可选风控字段为 null，既有测试/对账行为不变

#### Scenario: 非法阈值被拒绝
- **WHEN** 提交 `maxDrawdownPct=1.2` 或 `maxPriceDriftPct=-0.1`
- **THEN** 接口返回 400，配置不落库
