# Hyperliquid 个人版跟单控制台：UI 优化设计规格

> 来源：designer 子代理（interface-design / impeccable），基于 `390×844 DPR2` 与 `1280×900` 基线截图与计算样式证据。  
> 适用模式：**Operate**（本地交易风险控制台，不是营销页 / 通用 SaaS 仪表盘）。

## 1. Intent / 产品世界

- **Who**：自托管、管理多个 Follower 钱包的单一交易者；核心任务是盯风险、确认状态、定位异常并快速止血。
- **Domain**：Leader 信号、Follower 钱包、目标仓位、实际仓位、对账偏差、盘口滑点、reduceOnly 平仓、高水位回撤、币种锁定。
- **Color world**：石墨黑（终端底色）、深蓝灰（行情工作区）、青绿（执行/选中）、绿（多头/正向）、珊瑚红（空头/拒单/危险）、琥珀（暂停/锁定/阈值）、浅蓝（处理中/上下文）。颜色只承担状态语义，不做装饰。
- **Signature：对账刻度线。** 跟单对比行内把 `Leader → 目标 → Follower` 三个已有仓位值排成一条三点刻度，偏差另列；装饰性刻度 `aria-hidden`，保留可读字段名和值。
- **替换默认**：
  1. 单个大圆角卡片包住整页 → 画布上按任务/指标/表格分段，卡片只承载真实关联数据或操作。
  2. 所有指标同权卡片、所有风控堆 chips → 按账户总价值/执行质量/已启用风险分层，风险配置用成组字段。
  3. 移动端把桌面表格缩小后横向滚动 → 390px 下记录转为带字段标签的纵向记录，保留全部字段。
- **方向**：延续深色终端基调，从“通用卡片仪表盘”转为“冷静的对账工作台”。青绿只突出主要操作与当前导航；CRAP：对比建立焦点、重复同类状态样式、统一对齐基线、相关数据靠近。

## 2. Design tokens（`web/src/styles.css :root`）

```css
:root {
  --bg: #0b0f14;
  --surface: #111922;
  --surface-2: #151f29;
  --surface-3: #0c131a;
  --surface-hover: #1a2631;

  --border: #263544;
  --border-soft: rgba(152, 176, 194, 0.13);
  --border-strong: #405364;
  --control-border: #596b7a;

  --text: #e8eef4;
  --text-soft: #c5d0da;
  --muted: #9cabb8;
  --faint: #8798a8;

  --accent: #5ed8c4;
  --accent-hover: #7ae5d4;
  --accent-ink: #07211c;
  --focus: #8be8d9;

  --success: #74d69a;
  --danger: #ff9696;
  --danger-solid: #c93840;
  --warning: #f0b45a;
  --info: #8dc2f2;

  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;

  --radius-control: 6px;
  --radius-chip: 6px;
  --radius-card: 9px;
  --radius-dialog: 12px;
}
```

- 保留系统字体与 `--mono`；数值使用 `font-variant-numeric: tabular-nums`，仅地址/ID 用等宽。
- 三层：画布 → 内容分区 → 记录/控件；深色下用表面明度与细边框，不用卡片投影。
- 间距基数 4px，常用 8/12/16/24px；同类控件/卡片/弹窗半径统一。
- 对比度：普通文字及 12px 标签 ≥ 4.5:1（WCAG AA）；大文字 ≥ 3:1；控件边界/焦点指示 ≥ 3:1，以实际计算样式核验。

## 3. 逐区域规格

### P0 顶栏、导航与紧急全停
- 桌面（1280）：品牌、六页签、健康状态、唯一紧急全停入口保持单行；保留 sticky。
- 移动（390）：两行：第一行品牌 + 紧急全停 + 健康状态；第二行六个等宽页签。副标题隐藏，六项全部可见。
- 移除 `TasksPanel.tsx` 重复的「紧急全停」按钮；入口保持红色描边，红色实心仅用于弹窗最终确认。
- `nav-tab-active`：克制选中底色 + 2px 青绿底线。
- 落点：`App.tsx` `.topbar-*` / `.nav`；`TasksPanel.tsx`；`styles.css @media (max-width:720px)`。

### P0 任务页与任务卡
- 页面标题/说明留在画布上，不包大卡片；「创建任务」为主要操作。
- 任务卡顺序：钱包名/任务 ID 与 Leader 地址 → 模式与状态 → 比例/单币上限/杠杆/滑点/更新时间 → 已启用风控 → 操作。
- 状态徽标保留文字：运行中/已暂停/平仓中/已停止；可用侧边线辅助，不以颜色替代文字；地址可换行不裁断。
- `.task-metrics` 桌面 5 列、窄屏 2 列，使用等宽数字；上下堆叠的指标单元标签与数值统一左对齐（CRAP Proximity/Alignment，仅左右同行或表格同列对比时使用右对齐）。
- 风控从 chip 群改为 `.risk-setting-grid`（标签+值，长名单换行）。
- 操作层级：启动/恢复主按钮；暂停、停止（保留仓位）次按钮；编辑轻按钮；停止并平仓红色描边且保留确认。已移除任务页紧急全停后，卡片内主次清晰。
- 平仓中/平仓失败在卡片内提示，失败更显著但不全屏。
- 落点：`.task-card`、`.task-card-head`、`.task-metrics`、`.risk-setting-grid`、`.task-actions`、`.confirm-box`。

### P0 创建/编辑任务表单
- 字段分组：
  1. 跟随对象：Follower 钱包、Leader 地址、跟单模式。
  2. 仓位与下单：比例/风险系数、单币名义上限、最大杠杆、最大滑点、仓位模式。
  3. 风险保护：总敞口上限、白名单、黑名单、防追高偏离、最大回撤。
- 基础组展开；风险组用原生 `<details>/<summary>` 折叠。新建默认折叠并显示已启用项数；编辑已有风控默认展开；折叠只改变呈现，不清空/不改提交值。
- 保留已有说明与单位；长说明换行限制行长，不挤压输入。
- 桌面组内 2 列；390 单列；操作放表单末尾；窄屏按钮至少 44px 高。
- 落点：`TasksPanel.tsx` `.form-panel/.form-grid` 增加分组 wrapper；沿用 `.field/.hint`，新增 `.form-actions`。

### P1 看板与指标
- 账户总价值为首要读数，总权益紧随；可提现、已用保证金、现货 USDC 作为紧凑次级指标行，细分隔线区分。桌面横排；390 为两列定义列表，不压金额。
- 仓位/挂单/成交保留分区与数量；表格统一列对齐。
- 移动端记录重排为带字段名的纵向记录，保留全部字段（币种、方向、数量、杠杆、强平价、时间、手续费等）。
- 保留刷新时间、统一账户口径与 stale/error 提示；轮询不闪烁/不做数字滚动。可删除 `withdrawable`、`totalMarginUsed` 等重复技术别名。
- 落点：`DashboardPanel.tsx` 指标区与表格；新增 `.account-summary`、`.balance-strip`、`.record-list` 类名。

### P1 对比页
- 桌面保留表格；把三列仓位值组织为三点「对账刻度线」（Leader → 目标 → Follower），数字仍是主体，偏差另列。锁定/不可用继续文字说明；锁定行保留琥珀左边线/淡底与「不适用（锁定）」。
- 390 转为记录卡：卡头币种+状态；卡体三值刻度；下方偏差与原因；不依赖横向滚动。
- 落点：`ComparisonPanel.tsx` 行结构、`.row-locked`；新增 `.alignment-rail` / `.comparison-record`；刻度 `aria-hidden`。

### P1 日志页
- 桌面筛选紧凑；移动端有标签纵向筛选；已应用筛选与空结果区分明显。
- 桌面保留完整字段，固定表头，长原因可换行，`cloid` 可换行不撑宽页面。
- 390 用审计记录卡：时间+结果 → 币种/钱包/任务 → 触发来源 → 仓位变化 → 订单/成交/滑点 → 延迟 → 原因 → cloid；不可隐藏字段。
- 落点：`LogsPanel.tsx` `.logs-filter/.logs-table`；移动记录结构带可访问字段标签。

### P2 质量页、弹窗、空/错/加载
- 质量分「执行结果」（成交率、样本数、成交/失败/跳过）与「成交质量」（滑点、平均/P50/P95 延迟）；成交率为首要读数；统计窗口与更新时间放次级说明；保留样本 <10 提示。桌面两组有共同分隔线的指标行，移动两列；不添加图表库/趋势图。
- 弹窗：保留影响任务数、不可撤销说明、取消/确认；桌面 max-width 480px，移动 16px 边距可滚动；取消次操作，最终确认唯一红色实心；错误留弹窗内；执行中禁用动作与 loading 文案；实现焦点圈闭（Tab 不落背景），Escape 关闭（执行中不可关），关闭后焦点返回触发按钮。
- 空状态沿用 `EmptyState` 无插画；初次加载占位预留空间；后台刷新保留旧数据；无旧数据错误显示重试。
- 落点：`QualityPanel.tsx`、`App.tsx`、`ui.tsx`、`styles.css`。

## 4. 交互、键盘与动效
- 按钮统一 default/hover/focus-visible/active/disabled/loading；焦点 `--focus` 2px 外框 + 2px offset。
- 状态徽标必须有文字，不能只靠红/绿。
- 移动触控目标至少 44×44px；桌面操作按钮至少 36px 高；390 下不互相覆盖。
- 动效仅 hover/focus/短暂反馈约 140ms、`cubic-bezier(.2,.8,.2,1)`；无页面入场、轮询闪烁、持续呼吸/震动；`prefers-reduced-motion: reduce` 禁用过渡/动画。

## 5. 文案核对
- 不改业务含义；保留任务状态、风险参数、锁定原因、错误解释、紧急全停确认文本。
- 只移除任务页重复的「紧急全停」入口；可去掉看板中 `withdrawable`、`totalMarginUsed` 等重复技术别名，保留中文标签与数值。
- 风险分组标题只组织信息，不替换已有字段名/单位。

## 6. 实现边界与验收清单
**边界**：主要改 `styles.css`，少量改 `App.tsx`、`TasksPanel.tsx`、`DashboardPanel.tsx`、`ComparisonPanel.tsx`、`LogsPanel.tsx`、`QualityPanel.tsx` 及必要 `ui.tsx`。不改后端 API/字段/业务逻辑/依赖；钱包私钥与不回显约束不动；继续深色主题、中文界面。

**design-reviewer 验收项（390×844 DPR2 + 1280×900）**：
1. 390 顶栏两行、六页签完整可见、唯一紧急全停入口；桌面顶栏单行。
2. 两视口 `scrollWidth <= clientWidth`；390 对比/看板/日志不依赖横向滚动即可读到记录字段。
3. 任务卡区分状态/模式/配置/操作；风控为分组字段非长串 chips；危险按钮弱于弹窗最终确认。
4. 表单三组、桌面两列/390 单列；风险折叠不清值，编辑已有风控可见；按钮触控 ≥44px。
5. 看板账户总价值首要、其他余额次级；390 完整保留持仓/挂单/成交记录字段。
6. 对比出现 Leader → 目标 → Follower 三点对账刻度与偏差值；锁定/不可用有文字说明。
7. 日志桌面可读；移动卡保留时间、结果、来源、币种、仓位、订单、滑点/延迟、原因、cloid。
8. 对比度：普通文字/12px 标签 ≥4.5:1；大文字/边界/焦点 ≥3:1，记录实际颜色。
9. 键盘可达所有控件；焦点可见；弹窗焦点圈闭、Escape 行为、关闭返回触发入口；移动触控 ≥44×44px。
10. CRAP/一致性：每页一个主焦点；同类按钮/徽标/控件一致；统一网格；状态不只靠颜色。

## 7. 实施验收记录

- **实现范围**：`web/src/{App.tsx,styles.css,useMediaQuery.ts}` 与 `web/src/panels/{TasksPanel,DashboardPanel,ComparisonPanel,LogsPanel,QualityPanel,WalletsPanel}.tsx`；未改动后端 API、数据结构、依赖或业务逻辑。
- **Host 验证**：`npm run typecheck` 通过；`npm test` 36 files / 247 tests 通过；`npm run build` 通过。
- **最终设计验收**：design-reviewer 逐项核验 10 项标准与 CRAP 5 项清单，结果为 **通过（DESIGN_APPROVED）**，无 P0/P1 阻塞。
- **关键实测**：
  - 390×844 DPR2 六页签：`scrollWidth === clientWidth === 390`，可见元素越界 0，`< 44px` 交互目标 0。
  - 1280×900 日志表：`.logs-table-wrap` `clientWidth === scrollWidth === 1175`，12 个表头全部可见，34 位 `cloid` 完整显示；2 字表头「任务/币种」保持单行。
  - 弹窗：打开焦点在「取消」，Tab/Shift+Tab 在弹窗内回绕，Escape 关闭后焦点返回顶栏「紧急全停」触发按钮。
  - 表单：新建风险组默认折叠并显示 `已启用 0 项`，填值后 `已启用 1 项`，折叠/展开保留值；编辑已有风控默认展开且值完整。
  - 对比度：正文 16.44:1、12px hint 5.62:1、主按钮 9.73:1、危险描边按钮 9.14:1、输入框边框 3.22:1、summary 边框 3.39:1、焦点环 `#8be8d9` > 11:1。
- **证据位置**（本地临时目录，不随仓库提交）：最终截图 `/tmp/ui-after-mobile-*.png`、`/tmp/ui-after-desktop-*.png`；自动化测量 `/tmp/ui-after-audit.json`、`/tmp/ui-after-fixes.json`；基线 `/tmp/ui-before-*.png`、`/tmp/ui-before-*.json`。
