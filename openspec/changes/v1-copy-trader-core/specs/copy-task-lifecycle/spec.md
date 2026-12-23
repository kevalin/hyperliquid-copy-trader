## Purpose

定义每个 follower 钱包的跟单任务配置、启动、暂停、恢复、停止、停止并平仓以及运行中参数变更的可观察生命周期行为。

## ADDED Requirements

### Requirement: 任务配置与一对一约束

系统 SHALL 为每个 follower 钱包维护一个跟单任务。任务 MUST 包含 leader 地址、跟单模式（仓位同步或只跟新单）、跟单比例、单币种最大名义价值、最大杠杆和最大滑点，默认最大滑点为 1%。比例 MUST 大于 0，单币种最大名义价值 MUST 不小于 10 USD。系统 MUST 拒绝将 leader 设置为系统中任一 follower 钱包地址，防止自跟单或循环跟单。

#### Scenario: 创建任务
- **WHEN** 用户为没有任务的钱包提交合法 leader、模式、比例与上限
- **THEN** 系统创建初始状态为 `stopped` 的任务，并返回完整配置

#### Scenario: 非法比例或上限
- **WHEN** 用户提交比例小于等于 0 或单币种最大名义价值小于 10 USD
- **THEN** 系统返回校验错误且不创建或修改任务

#### Scenario: 禁止自跟单
- **WHEN** 任务 leader 地址等于任一已保存钱包地址
- **THEN** 系统拒绝保存并返回明确原因，原任务配置保持不变

### Requirement: 启动与锁定快照

任务 MUST 只能通过显式启动从 `stopped` 进入 `running`。模式为只跟新单时，启动 MUST 先读取 leader 当前主永续仓位；读取失败 MUST 拒绝启动并保持 `stopped`。读取成功时 MUST 用 Hyperliquid 返回的服务器时间作为基线，在同一事务中保存运行状态与所有 leader 非零主永续币种的锁定记录。

#### Scenario: 仓位同步启动
- **WHEN** 用户在仓位同步模式下启动任务
- **THEN** 任务进入 `running` 并对 leader 现有非零主永续仓位立即发起一次对账，不创建锁定记录

#### Scenario: 只跟新单启动
- **WHEN** 用户在只跟新单模式下启动任务，且 leader 当前持有 BTC 多仓与 ETH 空仓
- **THEN** 任务进入 `running`，BTC 与 ETH 写入持久化锁定记录，启动后不对其开仓或调仓

#### Scenario: 启动时 leader 读取失败
- **WHEN** 只跟新单启动时读取 leader 状态超时或失败
- **THEN** 系统返回失败原因，任务保持 `stopped` 且不写入半成品锁定记录

### Requirement: 暂停与恢复

运行中的任务 MUST 可以暂停为 `paused`；暂停后系统 MUST 停止创建新订单意图并丢弃尚未发送的调仓计划，已发送订单允许落定并如实记录。暂停 MUST NOT 平掉持仓。恢复时 MUST 从 `paused` 进入 `running` 并立即触发对账，且 MUST NOT 重新生成锁定快照或重新锁定已解锁币种。

#### Scenario: 暂停期间不跟单
- **WHEN** 任务暂停后 leader 继续成交
- **THEN** 系统不为该任务创建新订单，恢复后按最新链上仓位与现有模式对账一次

#### Scenario: 恢复不重新锁定
- **WHEN** 只跟新单任务暂停期间某锁定币种曾被 leader 平仓并重新开仓，随后用户恢复任务
- **THEN** 恢复不重建锁定快照，也不重新锁定该币种

### Requirement: 停止保留仓位与停止并平仓

停止任务 MUST 支持两种明确选择。选择保留仓位时，任务进入 `stopped`，不再创建新订单，已发送订单允许落定，持仓保留。选择平仓时，任务 MUST 先进入持久化的 `closing` 状态：等待已有未决订单落定，再仅对当前跟随币种提交 `reduceOnly` 全平单并确认仓位归零；全部归零后才进入 `stopped` 并清空跟随与锁定记录。存在平仓失败或结果未知时 MUST 保持 `closing` 并暴露原因，不得报告为已停止干净。

#### Scenario: 停止并保留仓位
- **WHEN** 用户停止运行中的任务并选择保留仓位
- **THEN** 任务状态变为 `stopped`，跟随仓位保持不变，后续 leader 成交不再触发订单

#### Scenario: 停止并平仓
- **WHEN** 用户停止任务并选择平仓，且跟随币种为 SOL 与 ETH
- **THEN** 系统等待未决订单后以只减仓方式平掉 SOL 与 ETH，确认两币仓位为 0 后任务变为 `stopped`

#### Scenario: 非跟随币种不受停止平仓影响
- **WHEN** follower 钱包在 BTC 上有用户自行建立且从未跟随的仓位，用户执行停止并平仓
- **THEN** 停止平仓只处理跟随币种，BTC 仓位保持不变

#### Scenario: 停止平仓期间进程崩溃
- **WHEN** 任务处于 `closing` 时服务停止，之后重新启动
- **THEN** 服务恢复后继续完成剩余的跟随币种平仓，不因任务曾请求停止而遗留半平仓位

#### Scenario: 平仓失败保持 closing
- **WHEN** 停止平仓过程中交易所持续拒单或结果无法确认
- **THEN** 任务保持 `closing`，返回并记录原始错误，不将任务标记为 `stopped`

### Requirement: 参数热更新与 leader/模式切换

任务运行中修改跟单比例、单币种上限、最大杠杆或最大滑点 MUST 立即触发一次对账。修改 leader 地址或跟单模式 MUST 仅在任务为 `stopped`、无活动订单意图且不存在非零跟随仓位时允许；否则 MUST 返回 409 并提示先停止并平仓。允许切换时 MUST 清空旧锁定与旧跟随记录。

#### Scenario: 运行中调整比例
- **WHEN** 仓位同步任务运行中将比例从 0.1 改为 0.2
- **THEN** 系统立即触发对账，在 60 秒内把所有跟随币种仓位调整到新目标

#### Scenario: 带仓切换 leader 被拒绝
- **WHEN** 已停止的任务仍持有跟随仓位时用户尝试修改 leader 地址
- **THEN** 系统返回 409，不修改 leader、模式或跟踪记录

### Requirement: 生命周期操作互斥与非法转换

针对同一任务的生命周期与配置写操作 MUST 串行生效；并发或重复请求 MUST NOT 产生重复订单、重复快照或部分状态。对 `closing` 发起启动、暂停或恢复，或从非法当前状态执行转换，MUST 返回 409 且不改变状态。

#### Scenario: 并发双击启动
- **WHEN** 用户几乎同时对同一 `stopped` 任务发起两次启动
- **THEN** 只有一次启动生效，任务只建立一个锁定快照，第二次请求被拒绝或返回同一最终状态，不产生重复订单

#### Scenario: closing 中恢复被拒绝
- **WHEN** 任务正在 `closing`，用户请求恢复为 `running`
- **THEN** 系统返回 409，任务保持 `closing`
