## 1. 数据库迁移与配置基础

- [x] 1.1 扩展 `SCHEMA_SQL` 与 `AppDatabase` 幂等迁移：`copy_tasks` 新增 `sizing_mode`、`max_total_notional_usd`、`coin_whitelist`、`coin_blacklist`、`max_price_drift_pct`、`max_drawdown_pct`、`peak_equity_usd` 列；单测验证旧库升级、默认值、重复打开幂等（`v2Migration.test.ts`：V1 旧表升级默认值、重启幂等与非法 sizing_mode CHECK）
- [x] 1.2 扩展 `config.ts` / `.env.example` 解析告警、备份环境变量（默认关闭/空值/合理默认），并补充配置单测（含非法数值、不打印敏感值）（新增 Telegram/Webhook/超时/节流与备份目录/保留/间隔配置，错误不回显 token/webhook）

## 2. 任务风控配置 API

- [x] 2.1 扩展 `TaskService` / `routes/tasks.ts` / `TaskView`：新增 `sizingMode`、`maxTotalNotionalUsd`、`coinWhitelist`、`coinBlacklist`、`maxPriceDriftPct`、`maxDrawdownPct` 创建/更新校验、默认值与热更新参数检测、响应白名单序列化；单测覆盖默认兼容、非法值 400、数组规范化、null 清空与热更新触发对账（`v2TaskConfig.test.ts`，变更回撤配置时重置峰值）
- [x] 2.2 更新控制台任务表单/任务卡片展示/编辑 V2 风控字段（sizing mode 选项、总敞口、白/黑名单、追高与回撤阈值），并保持 V1 字段布局与移动端响应式（表单新增字段与提示，任务卡片风控 chips；`npm run typecheck` 通过）

## 3. 净值比例跟单

- [x] 3.1 扩展交易所契约与 `HLAdapter`：`LeaderPositionSnapshot` 增加可选 `accountValue` 与 `entryPrices`，解析 `marginSummary.accountValue` 与各仓位 `entryPx`；单测覆盖缺失/格式错误安全返回（`hlAdapter.test.ts`）
- [x] 3.2 实现 `computeEffectiveRatio` 纯函数并在 `TaskRunner`（含 `replanIncrease`）与 `ComparisonService` 接入：净值缺失/非正安全中止并记录 `equity_unavailable`，比较行支持 `targetReason="equity_unavailable"`；单测覆盖动态比例、Leader 充值降杠杆、Follower/Leader 净值异常不误平仓（`v2EquitySizing.test.ts`，前端对比展示当前有效比例/净值异常）

## 4. 总敞口、币种过滤与防追高

- [x] 4.1 实现币种白/黑名单过滤（黑名单优先）：拦截非 reduceOnly legs、允许减仓、写 `coin_filtered` 事件日志；单测覆盖白名单、黑名单优先、已有仓位仅减仓与运行中热更新（`riskConfig.ts` + `v2RiskControls.test.ts`）
- [x] 4.2 实现单钱包总敞口上限：`TaskRunner` 增加总名义计算与提交前门控（含 `replanIncrease` 最新账户与标记价重算）、日志 `max_total_notional`；单测覆盖触顶跳过、减仓释放额度后允许、超限仍可减仓、行情缺失保守阻止
- [x] 4.3 实现防追高：`LeaderFill` 解析 `px`，`LeaderDataHub` 维护/查询最近成交参考价（供 runtime 使用）；新增共享 `PriceReferenceStore` 接入 runtime/TaskRunner，支持 `entryPx` 回退与无参考价放行；单测覆盖买卖方向不利偏移、阈值边界、减仓豁免与无参考价

## 5. 回撤熔断与紧急全平

- [ ] 5.1 实现高水位回撤追踪与熔断：`TaskRunner` 保存/更新 `peak_equity_usd`、触发阈值时跳过普通调仓、写 `risk_breaker` 审计日志并回调生命周期异步 `stop(closePositions:true)`；生命周期在 start/stop 清理峰值、pause/resume 保留；单测覆盖初始化、未触发、触发平仓、失败保持 closing
- [ ] 5.2 实现 `EmergencyService` 与 `POST /api/emergency/kill-all`：并行停止所有 running/paused 任务、失败隔离、返回结果摘要；路由测试覆盖多任务成功/部分失败、无任务、未认证/跨站拒绝
- [ ] 5.3 控制台新增紧急全停按钮与二次确认、结果提示（错误/成功），并在任务页/顶栏可访问；移动端布局验证

## 6. 质量评估

- [ ] 6.1 实现 `QualityService` 聚合（成交率、平均滑点、avg/P50/P95 延迟、计数、样本数）与 `GET /api/tasks/:id/quality`；单测覆盖混合结果、跳过样本、无样本、分位数算法与 404
- [ ] 6.2 控制台新增「质量」页签（任务选择、指标卡片、样本不足提示、失败降级/刷新）与 API 客户端类型；构建与模拟 API 手工验证

## 7. 告警、临期、卡顿与 WS 监控

- [ ] 7.1 实现 `AlertNotifier`（Telegram/Webhook、超时、节流失效隔离、脱敏、未配置 no-op、`flush` 测试支持）接入 context；单测用注入 fetch 验证 payload/节流/失败/超时/无敏感泄露
- [ ] 7.2 接入关键事件告警：TaskRunner 拒单（auth/api）、持续偏差 >90s 跟踪、回撤熔断已接；TaskLifecycle 平仓失败；日志/测试验证
- [ ] 7.3 实现 API Wallet 临期监控（ExchangePort 可选 `getAgentExpiry` + HLAdapter 实现 + `WalletHealthMonitor` 周期检查 48h/已过期告警）；单测覆盖主私钥不告警、临期/过期、读取失败隔离
- [ ] 7.4 实现 Runtime 卡顿与 WS 断连监控：`periodicTick` 记录实际间隔，>45s 触发 `SYSTEM_STALL` + `hub.forceReconnect()` + 全量补漏；`LeaderDataHub.isConnected` + 断连 >60s 告警；单测用假时钟/假 WS 覆盖阈值、重连、恢复重置

## 8. 备份与密钥分离提示

- [ ] 8.1 实现 `BackupService`：`VACUUM INTO` 临时文件原子重命名、0600、启动补备、周期检查、7 天清理、失败隔离；单测用临时 SQLite 验证备份可读、保留策略、权限与不可写失败不影响旧备份
- [ ] 8.2 生产入口接入 BackupService、WalletHealthMonitor、AlertNotifier、Runtime 共享价格引用与告警回调；启动时对自动生成主密钥/未设置访问密码记录脱敏告警；配置/启动单测

## 9. 文档与最终验证

- [ ] 9.1 更新 README：V2 功能/配置/架构变更/运维（告警、备份、密钥分离、风控语义）、默认旁路说明与测试清单；更新 `.env.example` 注释
- [ ] 9.2 全量验证：`npm run typecheck`、`npm test`、`npm run build`、Docker 重建启动健康检查、浏览器手工验证新表单/质量页/紧急全停；记录结果与未解决项
