# Hyperliquid 个人版跟单控制台 — Linear 风格设计规格

> **用户显式偏好**：用户明确否定上一版「青绿/蓝灰冷静对账工作台」审美，要求参考 Linear。  
> 本规格**替代**早期版本，作为当前唯一有效 UI 设计规格。  
> 验收视口：桌面 `1280×900`，移动 `390×844 DPR 2`。

## 1. Intent / Linear 参考拆解

### 方向

单用户、自托管的永续跟单控制台：用户打开页面后，需要迅速判断服务、任务和账户状态，并追查一笔跟单差异或异常。采用 Linear 参考中的近黑画布、紧凑导航、发丝边界、清晰文字层级和克制的 indigo 强调色；不把交易工具伪装成营销页，也不把所有数据平铺成同等重要的仪表盘卡片。

**使用 Linear 的组件语法，不仿制 Linear 的品牌**：不复制 logo、产品文案、品牌图形或 marketing hero；保留中文领域字段、现有功能和本产品自己的对账结构。继续使用系统字体栈，不访问网络字体，也不引入 UI 或图标依赖。

### 产品世界与替代项

- **领域事实**：Leader 信号、Follower 钱包、目标仓位、实际仓位、仓位偏差、滑点、reduceOnly 平仓、回撤熔断、币种锁定、成交日志。
- **颜色来源**：近黑工作画布对应 Linear 参考；indigo 用于选择、焦点和主操作；绿／红保留成交方向和业务结果的语义；琥珀仅标记锁定、警告或不可用状态。颜色不承担唯一说明职责，状态仍须有文字。
- **拒绝的三个默认**：
  1. 不用四格同权指标卡替代账户信息层级。
  2. 不用整页大卡片包住所有内容，也不靠厚阴影制造层级。
  3. 不把桌面表格缩小后塞进移动端横向滚动区。
- **CRAP 底线**：主要操作与普通操作要有对比；同类状态和控件保持重复一致；内容对齐到统一网格；相关字段靠近呈现。每个页面只保留一个视觉主焦点，先删除装饰，再考虑新增元素。

### Signature：对账刻度线

保留 `Leader → 目标 → Follower 实际` 三点对账刻度，作为产品自己的识别点，而非装饰性图表：

- Leader 和 Follower 用空心点；**目标点用 indigo 实心点**，仅在目标值有效时使用。
- 锁定行改用琥珀细线与琥珀空心目标点；不可用目标使用空心点和「不可用」文字。
- 桌面把三值排在同一条对账线中；移动端在完整记录卡内保留三点排列，并补齐字段名和值。偏差与原因仍单独列出。
- `aria-hidden` 只用于线条和点的装饰部分；每个点的业务含义须由可读标签和值表达。

这个 signature 还应通过目标 indigo 状态延伸到导航选中态、任务主操作和焦点环；但不能让所有页面都变成 indigo 装饰。

### 相对上一版的明确取舍

上一版「冷静对账工作台」采用蓝灰表面、青绿强调和较明显的工作区面板边界；本版**彻底替换这一视觉方向**：画布改为近黑中性，强调色改为 indigo，分隔线减弱，导航和按钮更紧凑，卡片统一为 8px 发丝边框。信息密度仍服务于操作，但桌面数据列表会更紧凑，移动端继续放松为完整字段纵向记录。

取舍是以细致的层级和低色度表面替代醒目的面板边界：结构更接近 Linear，但弱边界更依赖文字、对齐和一致间距。用明显可见的控件边界、文字化状态和可测焦点环抵消边界变弱的风险。**将「用户明确要求用 Linear 风格替换旧审美，以及由此接受的层级和边界取舍」记录到 README**。

---

## 2. Design tokens

在 `web/src/styles.css :root` 中使用以下 tokens；新样式全部派生自这些 tokens，不散落旧版颜色：

```css
:root {
  color-scheme: dark;

  /* Canvas / surfaces */
  --canvas: #09090b;
  --surface-1: #101113;
  --surface-2: #141518;
  --surface-3: #191a1e;
  --surface-inset: #0c0d0f;
  --surface-selected: rgba(122, 110, 255, 0.12);
  --surface-hover: #17181b;

  /* Text */
  --text-primary: #f4f4f5;
  --text-secondary: #d4d4d8;
  --text-muted: #a1a1aa;
  --text-subtle: #85858f;
  --text-disabled: #82848c;

  /* Brand / status */
  --accent: #a69cff;
  --accent-strong: #5546e8;
  --accent-hover: #6255ef;
  --accent-active: #493bcb;
  --accent-ink: #ffffff;
  --accent-soft: rgba(122, 110, 255, 0.12);
  --success: #7be0ab;
  --warning: #f2c36e;
  --danger: #ff8d92;
  --danger-solid: #c93642;
  --info: #a9b6cf;

  /* Borders / focus */
  --border-hairline: rgba(255, 255, 255, 0.07);
  --border-soft: rgba(255, 255, 255, 0.045);
  --border-emphasis: rgba(255, 255, 255, 0.15);
  --control-border: #66676f;
  --focus: #a69cff;

  /* Typography */
  --font-ui: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI",
    "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --font-mono: "SFMono-Regular", ui-monospace, Menlo, Monaco, Consolas, monospace;

  --text-micro: 11px;
  --text-meta: 12px;
  --text-body: 13px;
  --text-control: 13px;
  --text-section: 14px;
  --text-form-title: 16px;
  --text-page-title: 22px;
  --text-dialog-title: 18px;
  --text-value: 34px;

  --line-tight: 1.2;
  --line-body: 1.45;
  --line-relaxed: 1.55;
  --tracking-tight: -0.025em;
  --tracking-normal: 0;
  --tracking-label: 0.045em;

  /* Spacing */
  --space-0: 0;
  --space-1: 2px;
  --space-2: 4px;
  --space-3: 6px;
  --space-4: 8px;
  --space-5: 10px;
  --space-6: 12px;
  --space-8: 16px;
  --space-10: 20px;
  --space-12: 24px;
  --space-16: 32px;
  --space-20: 40px;
  --space-24: 48px;

  /* Geometry */
  --radius-control: 6px;
  --radius-card: 8px;
  --radius-dialog: 10px;
  --radius-pill: 999px;
  --border-width: 1px;
  --border-width-focus: 2px;

  /* Depth */
  --shadow-card: none;
  --shadow-popover: 0 12px 32px rgba(0, 0, 0, 0.38);
  --edge-highlight: inset 0 1px 0 rgba(255, 255, 255, 0.025);
  --gradient-mark: linear-gradient(135deg, #5147c8 0%, #7257d7 100%);
  --page-glow: radial-gradient(
    720px 220px at 50% 0%,
    rgba(99, 89, 255, 0.055),
    transparent 72%
  );

  /* Motion */
  --duration-fast: 120ms;
  --duration-standard: 160ms;
  --duration-overlay: 180ms;
  --ease-ui: cubic-bezier(0.22, 1, 0.36, 1);

  font-family: var(--font-ui);
  background: var(--canvas);
  color: var(--text-primary);
}
```

### 排版与对比度目标

- 主体 `13px / 1.45`；元信息 `12px / 1.45`；微标签和列表列头 `11px / 1.35`；页面标题 `20–22px / 1.2`；次级区块标题 `14px`。中文标题不要强行用大写字母或拉大 tracking。
- Linear 风格的紧凑来自字号、紧行高和 hairline，而不是压缩触控高度。数量、价格、延迟使用 `font-variant-numeric: tabular-nums`；地址、ID、`cloid` 使用 mono。
- 对比度目标（最终以渲染 computed style 复测）：
  - `#f4f4f5` 对 `#09090b` 约 **18:1**；`#d4d4d8` 对 `#101113` 约 **13:1**。
  - `#a1a1aa` 对 `#101113` 约 **7:1**；`#85858f` 对 `#101113` 约 **5:1**。正文和 12px 元信息均 ≥4.5:1。`--text-disabled` 实现上调为 `#82848c`（对 `#0f1012` 约 5.1:1），以满足 ≥4.5:1 目标。
  - 白色主按钮文字 `#fff` 对 indigo `#5546e8` 约 **6:1**；hover `#6255ef` 仍 ≥4.5:1。
  - 控件边界 `#66676f` 对输入底色 `#0c0d0f` ≥3:1；focus `#a69cff` 对深色画布有充足对比。控件边界和焦点 ≥3:1。
- 卡片 hairline `rgba(255,255,255,.07)` 是结构线，不承担控件边界 3:1；输入、select 和可操作控件使用 `--control-border`。
- 普通卡片无厚阴影；模态框可用低调遮罩和单层阴影。渐变只用于品牌 mark、页面图标 tile 和极淡顶部光晕。

---

## 3. 逐区域详细规格

### P0 — App shell、顶栏和六页签

**DOM 建议：**

```text
header.topbar
  .topbar-inner
    .brand
    nav.nav[role=tablist]
    .topbar-actions
      button.topbar-emergency
      .health[role=status]
```

可调整 `App.tsx` 子元素顺序让桌面页签真正居中；保留现有 tab 的 `role`、`aria-selected`、`aria-controls` 和稳定 ID。六个 tab 顺序：钱包、任务、看板、对比、质量、日志。

- **桌面**：单行 sticky，高约 56px。`topbar-inner` 最大宽约 1240px，采用 `minmax(0,1fr) auto minmax(0,1fr)` 或等效布局：品牌左、紧凑 pill 页签居中、状态与危险入口右。页签约 30–32px 高，外层不使用大块圆角容器。
- **移动**：两行。第一行品牌、`紧急全停`、健康状态；第二行六个页签，390px 宽时全部可见。六个触控区 ≥44×44px；≤360px 时允许只在 nav 内水平滚动，不得页面级横向溢出。
- `.brand-mark`：约 26px indigo–violet 几何渐变方 tile；内置两条不对称汇聚线和一个节点，表达一对多跟随；**不要使用 Linear 的斜纹圆形标记或品牌字样**。
- `.nav`：透明或近透明；`.nav-tab` 用 12–13px、细边界和 6px 圆角。选中项用低饱和 surface + indigo 1px 内高光或底边；hover 轻微提亮，不做青色底线。
- `.topbar-emergency`：唯一危险入口，安静的红色文字／描边次级样式，不是实心红。服务状态保留文字「服务在线／服务离线／检查中」，点只作辅助。
- 主容器 `.main` 最大宽 1240px，桌面水平内边距 20px，移动 14–16px；单页纵向滚动。用近黑画布和淡顶部 radial glow；不要把 `.panel`、标题或整个页面再包进大卡片。

### P0 — 页面标题结构与六个页面图标

所有面板采用共同标题结构：

```text
section.panel
  .panel-header
    .panel-heading
      .panel-icon-tile[aria-hidden=true] > inline SVG
      .panel-heading-copy
        h1.panel-title
        p.panel-subtitle
    .header-controls
```

- 图标 tile 24–28px indigo/violet 低饱和渐变方块，线条图标 14–16px，`stroke="currentColor"`、无外部库；桌面标题 20–22px semibold，副标题 12.5–13px muted。
- 六个图标分别为：钱包外框、清单勾选、账户柱形／格线、三点连线、质量脉冲／靶点、日志列表／时序线。图形保持简单、线性、语义清楚，不用 emoji 或品牌图案。
- 标题区浮在画布上；标题与说明依赖字号和间距，而不是大容器底色。
- 窄屏 header controls 可换到标题下方；不得挤压标题、副标题或造成页面溢出。

### P0 — 钱包页

- 保留现有 `wallet-list > .wallet-row` 和操作逻辑。桌面用轻量列表行／网格，不做沉重卡片：左侧名称和主／子账户 badge，中间完整地址与更新时间，右侧编辑／删除。行间 hairline，hover 轻微提亮。
- 移动端每个 `.wallet-row` 为 8px 发丝边框记录卡，地址完整换行；角色、更新时间、编辑和删除均保留。操作可换行，按钮触控区 ≥44px。
- `.form-panel` 是 8px 发丝边框、深色 inset 字段的轻表单面，不升级为大卡片。字段标签 12px；说明 12px 且对比度达标。错误沿用现有 `Alert`。
- 私钥字段保持 `type="password"`，输入从不回显到列表、地址、日志或 success 文案；保存后立即清空。不得把私钥写进 placeholder、说明、DOM 标题或复制功能。编辑时空白仍表示保持不变；原字段 ID 不改。
- 保留「添加钱包」「保存钱包」「删除钱包」等现有文案、空状态、加载状态和错误语义；不新增私钥可见性切换或新业务流程。

### P0 — 任务页与任务表单

**任务卡 `.task-card`：**

```text
.task-card
  .task-card-head (钱包名/任务ID、Leader 地址、模式、状态)
  .task-metrics (比例、名义上限、杠杆、滑点、更新时间)
  .risk-setting-grid (仅有已设置的 V2 风控项)
  closing/error Alert (仅相关状态)
  .task-actions (主操作 / 次操作 / 编辑与危险动作)
```

- 桌面任务卡 `#101113`、1px hairline、8px 圆角，可有极淡 edge highlight；不做厚阴影或大块彩色状态侧边栏。
- 第一层：钱包名／任务 ID、Leader 地址、模式和有文字的状态徽标；第二层：对账参数；第三层：V2 风控组。数值 tabular；长地址 wrap 不截断。
- `task-metrics` 桌面 5 列；窄屏两列。`.risk-setting-grid` 标签和值分组，白名单／黑名单长名单换行；关闭项不需要伪造成 chip。
- 状态徽标保留「运行中／已暂停／平仓中／已停止」等文字；颜色只作辅助。平仓中、平仓失败沿用现有 `Alert` 说明和错误内容。
- 操作优先级：启动／恢复为 indigo primary；暂停、停止（保留仓位）为灰色次级；编辑为 ghost；「停止并平仓」为红色描边危险操作。卡片内确认保持现有 `role="group"` 和确认语义，不改成实心红。全局紧急全停只有最终确认按钮使用实心红。
- `.task-actions` 将相关按钮聚组，不把所有操作做成同权实心按钮。移动端可分两行呈现，不横向挤出屏幕。

**创建／编辑表单：**

- `.form-panel` 内保留三组 fieldset：**跟随对象、仓位与下单、风险保护**；桌面字段两列，390px 单列。
- 风险组保留原生 `<details>/<summary>`：新建默认折叠并显示「已启用 N 项」；编辑已有配置默认展开。只折叠呈现，不能清除或变更任何值。
- field 继续使用已有 id、label、帮助文本与单位；input/select 深 inset 底色、可见控件边界、6px 圆角。桌面控件约 34px 高，移动至少 44px。
- `.hint`、错误和帮助文本可换行；不用灰到低于 4.5:1 的字色。提交中保留现有 disabled 和「创建中／保存中」状态。
- 不新增表单校验业务逻辑、不改 API payload、不改风险字段。

### P1 — 看板

- 保留当前账户选择、刷新、更新时间、账户口径和 stale/error 状态。
- `.account-summary` 改成 Linear properties／summary 行：**账户总价值是唯一主读数**，约 34px；总权益紧随其后。可提现、已用保证金、现货 USDC 位于下方或右侧 `.balance-strip`，细分隔线分开，不做四张相同大小的指标卡。
- 桌面 summary 横向排布；移动端总价值先显示，次级余额两列定义列表，金额不得被挤压或省略。
- 持仓、挂单、成交历史保留现有分区标题、条数、完整字段和筛选／分页。桌面表格 11px muted 表头、细行线、轻 hover；不加粗重网格。移动端每条记录是 8px 发丝卡，字段标签和值纵向排列。
- 字段完整：仓位保留币种、方向、数量、开仓均价、标记价、名义价值、未实现盈亏、杠杆、强平价；挂单保留币种、方向、价格、数量、类型、下单时间；成交保留时间、币种、方向、价格、数量、手续费、已实现盈亏。**不为移动端删字段。**
- 多空和盈亏颜色保留语义，同时保留文字／符号与数值；不以红绿作为唯一信息。

### P1 — 对比页

- 保留当前任务选择器、任务上下文、最近更新时间、锁定说明、刷新失败状态和桌面表。
- 桌面 `.comparison-table` 按币种、Leader 仓位、目标仓位、Follower 实际仓位、偏差、状态／标记排列。三点刻度轨道为 1px 线，Leader 与 Follower 空心点，目标有效时为 indigo 实心点；数值是主信息。
- 锁定行 `.row-locked` 用淡琥珀背景、左侧 1px 线、琥珀空心目标点，文字仍明确「锁定 · 不执行调仓」／「不适用（锁定）」。行情或净值不可用也保留明确文字。
- 移动端使用现有 `.comparison-records`，卡头显示币种和完整状态；刻度保留三点和值标签；底部保留偏差、状态／标记及当前已有原因字段。不能横向滚表格。
- 装饰轨道 `aria-hidden`；三点组和字段标签保留可访问名称。色彩变化不能替代文字。

### P1 — 质量页

- 保留任务选择、刷新、低样本提示、统计范围和更新时间。
- `.quality-groups` 分「执行结果」和「成交质量」，hairline／标题划分组，不把每个数字拆成同权大卡片。
- 成交率为执行结果组第一读数；样本数、成交／部分／失败／跳过为次级字段。成交质量依次展示平均滑点、平均延迟、P50、P95。
- `sampleSize < 10` 提示保留现有阈值与「仅供参考」含义，低调用信息色与完整文字，不用大块 warning 色。
- 桌面指标以连续分区行呈现；移动端保留所有字段，必要时两列指标、长说明跨列。初次加载、刷新、错误但保留上次快照、无任务空状态沿用现有状态和文案。不增加趋势图或图表依赖。

### P1 — 执行日志

- 筛选区 `.logs-filter` 桌面紧凑排列，label 与控件清晰对应；应用筛选、重置、已应用筛选、刷新失败与空结果沿用现有交互。
- 桌面 `1280×900` 必须能看见完整 **12 列**：时间、触发来源、钱包、任务、币种、结果、仓位（前 → 目标）、订单、成交均价／滑点、延迟、原因、cloid。
- `.logs-table` 使用 `width:100%; table-layout:fixed`，11px muted 列头、hairline 行分隔、hover 轻亮，数值 tabular。1240px 主内容宽度下建议列宽比例约为：`11 / 8 / 8 / 4 / 4 / 6 / 10 / 7 / 10 / 5 / 13 / 14%`。时间可自然折行，原因正常换行；`cloid` 用 10–11px mono、`overflow-wrap:anywhere`，完整显示，不用 ellipsis，也不裁切。**不要用横向滚动作为 1280 桌面验收的逃生方案。**
- 移动端完整字段纵向记录卡：时间、触发来源、钱包、任务、币种、结果、仓位（前 → 目标）、订单、成交均价／滑点（含可用滑点和 Leader 价格）、延迟、原因、cloid。字段都要有可读标签，长原因和 `cloid` 换行；不得隐藏列或只保留摘要。
- 桌面列头 `11px` muted；中文不强制大写，Latin `cloid` 可自然以大写样式展示但不改变业务值。

### P2 — 弹窗、Alert、空／加载／错误／disabled 状态

- 全局紧急全停弹窗继续使用现有 `role="dialog"`、`aria-modal`、标题和描述关联；保留受影响任务摘要、不可撤销说明、取消和最终确认文案。宽度最大约 480px，移动端左右 16px、最大高度 `calc(100dvh - 32px)` 并内部滚动。
- 弹窗近黑 overlay，低对比发丝边界和一层克制阴影；轻微 blur 可选，不增加红色大面积底色。取消为次级按钮，**最终确认按钮是唯一实心红危险确认**。
- 保留焦点初始位置、Tab／Shift+Tab 圈闭、Escape 行为（执行中不可关闭）、关闭后焦点返回触发按钮。不要为视觉重写焦点控制代码。
- 钱包删除、任务停止并平仓等既有行内确认只重绘边框、间距和按钮层级，不改为新弹窗。
- `Alert` 在文档流内显示，不引入 transient toast 系统。错误、warning、success、info 都保留状态角色、语义文案和当前重试／关闭动作。
- 空状态无插画；初次加载预留空间；后台刷新不闪烁或清空旧数据；disabled 用较弱底色和边界，但标签仍可辨认。不新增依赖或新业务状态。

---

## 4. 交互、焦点、动效与移动端规则

- 所有按钮、输入、select、summary 和可操作 tab 保留可见 `:focus-visible`：`2px solid var(--focus)`、`2px offset`。边界和焦点实测对比度 ≥3:1；焦点不能被 `overflow:hidden` 或卡片边界裁掉。
- 导航键盘访问顺序、表单标签关联、状态文本、`role=status`／`alert`、dialog 行为保持可访问。不要把状态变成「仅绿点／红点」。
- 桌面按钮约 28–32px；表单控件约 34px。移动端所有可点控件、页签和记录内操作 **至少 44×44px**。长文本、地址和 `cloid` 换行，不用 `body { overflow-x:hidden }` 掩盖布局错误。
- 仅对背景色、边框色、文字色做约 120–160ms 的具体属性过渡，使用 `cubic-bezier(.22,1,.36,1)`；不使用 `transition: all`。键盘操作不额外加弹跳或缩放反馈。
- 模态框如进场只用约 180ms 淡入和最多 4px 位移；高频轮询不闪烁，不做数字滚动、持续脉冲、页面入场或装饰动效。`prefers-reduced-motion: reduce` 下移除所有非必要 transition／animation。
- 390px 下 `.main`、header、导航、表单和表格记录均无页面级横向溢出。看板、对比、日志使用完整字段纵向记录，不引入桌面表格横向滚动。

---

## 5. 文案、实现边界与不应改动项

- 除非结构重排确实需要标题位置改变，**不改业务文案含义、状态文字、字段名、单位、帮助文本、错误原因、风险说明和确认文案**；不新增承诺、交易能力或数据字段。
- 必须保留六个 tab 和现有钱包、任务、看板、对比、质量、日志功能；任务启停／暂停／恢复／停止保留仓位／停止并平仓、V2 风控、筛选、分页、刷新与错误重试均不删减。
- 私钥输入保持不回显；不可改变本地加密、API、数据结构、轮询和业务状态。
- 允许为 Linear 风格调整 `App.tsx` 顶栏 DOM 顺序、六个标题区图标结构和必要 CSS 类名；禁止改 API、任务字段、业务逻辑。
- 现有重要语义和测试锚点必须稳定：输入 `id`（包括 `wallet-private-key`、任务／日志字段 id）、已有按钮文本、tab ID／role、`role="dialog"`、`aria-labelledby` 和 focus trap 不能被样式重构破坏。新增 `panel-icon-tile` 等类仅用于视觉，不取代现有 label 和语义。
- 不新增 UI 框架、icon 库、外部字体、图表库或网络资源。简单图标使用内联 SVG。
- 实现落点：`web/src/styles.css` 完整重写 tokens、组件规则和响应式规则；少量 JSX 调整在 `App.tsx` 与六个 `web/src/panels/*.tsx`；通用 `Alert`、`EmptyState`、`StatusBadge` 样式落在对应类 CSS。`api.ts`、数据结构和 API 不在范围内。

---

## 6. 验收清单

1. **顶栏**：`1280×900` 品牌／居中六页签／状态与危险入口单行；`390×844` 两行、六个 tab 全可见、唯一紧急入口，tab 触控区 ≥44×44px。
2. **无溢出**：两视口 `document.documentElement.scrollWidth <= clientWidth`；390px 无页面横向滚动，长地址／原因／cloid 完整换行。
3. **Linear 特征**：近黑中性 canvas、极轻 hairline、8px 卡片、indigo 选中／主操作、紧凑 11–13px 数据层级实际出现；无旧版青绿主色、大圆角厚卡或厚阴影。
4. **页面标题**：六个面板均有 24–28px 简单 inline SVG 图标 tile、20–22px 标题和 muted 描述；页面不被大面板卡片包住。
5. **钱包与私钥**：桌面列表和移动记录卡完整显示名称／角色／地址／更新时间／操作；私钥 `type=password`、提交后清空且不回显。
6. **任务与表单**：任务卡层级可辨、操作主次明确、状态有文字；三组表单字段完整，风险 details 折叠不清值、新建默认折叠、编辑已有风控展开；保留平仓确认与失败说明。
7. **看板与对比**：看板账户总价值为唯一主读数；移动端持仓 9 字段、挂单 6 字段、成交 7 字段完整。对比存在 Leader → 目标 → Follower 刻度、indigo 目标点、琥珀锁定态和可读「不可用／锁定」文本。
8. **质量与日志**：质量执行结果／成交质量两组完整、低样本提示保留。桌面日志 12 列同屏可见，`cloid` 完整且无裁切；移动日志 12 个字段都能在纵向记录中读到。
9. **对比度与焦点**：实际 computed styles 验证正文和 12px 元信息 ≥4.5:1、控件边界和 focus ≥3:1、白字 indigo 主按钮 ≥4.5:1；键盘可达全部控件，焦点可见。
10. **弹窗与 CRAP**：dialog 焦点圈闭、Escape／执行中限制／关闭后焦点返回保持；实心红仅用于紧急全停最终确认。每页一个视觉主焦点、同类样式一致、统一网格、相关字段靠近，并遵守「先删后加」。

---

## 7. 给 worker 的实现顺序与风险提示

1. **先保存确认本规格，再实现。** 本文件已覆盖旧版；README 已记录用户显式视觉方向替换及 trade-off。
2. **先重建 CSS token 与全局骨架。** 清理旧 tokens 和冲突的后置覆盖，不要在旧规则末尾无限叠加补丁；统一 app shell、导航、表单、列表、边界和焦点。
3. **调整 App shell 与标题 JSX。** 只做顶栏重排、图标 tile 和必要 wrapper；优先沿用当前 `role`、ARIA 关联、按钮文本与状态逻辑。
4. **改钱包、任务，再改看板、对比、质量、日志。** 先确认桌面层级，再按 390px 适配；记录字段必须保留。使用现有 `record-label`、`record-value` 与 `.comparison-records` 语义，不为密度删内容。
5. **最后重绘 Alert、空状态和弹窗。** `App.tsx` 当前实现了紧急全停焦点圈闭和恢复焦点；只改视觉 CSS，避免改变 dialog 打开关闭顺序。
6. **高风险点**：CSS 重写容易意外影响 `input id`、按钮文本选择器、tab 顺序、`role=dialog`、summary 的 `<details>` 行为、移动记录标签和日志 12 列。不得为方便改动这些已有锚点，也不得用隐藏／裁切代替换行。
7. **最终复核两视口及交互状态**：默认状态外，检查任务表单展开／折叠、平仓确认、弹窗 focus trap、错误／空／加载、长地址和长 `cloid`；主 agent 采集截图与计算证据后交 design-reviewer 验收。

---

## 8. 实施验收记录

- **实现范围**：`web/src/styles.css` 整体重写为 Linear 风格设计系统；`web/src/ui.tsx` 新增共享 `PageIcon`（六个手写 inline SVG 图标）；`web/src/App.tsx` 顶栏顺序与品牌 mark 更新（焦点/trap 逻辑未动）；六个面板仅加入标题图标结构与 header controls 包装；`README.md` 记录用户显式视觉偏好与取舍。未改后端 API/数据/业务逻辑/依赖。
- **Host 验证**：`npm run typecheck` ✅；`npm test` 36 files / 247 tests ✅；`npm run build` ✅。
- **设计验收**：design-reviewer 只读验收结论 `DESIGN_APPROVED`（无 P0/P1，10 项规格验收全部 PASS；主 agent 目视复核 Linear 参考与截图确认近黑画布、发丝边界、紧凑字阶、indigo 强调与 icon tile/导航语法落地）。
- **关键实测**：
  - 390×844：六页签 `scrollWidth=clientWidth=390`，越界 0，`<44px` 交互目标 0；顶栏两行 113px，六页签 `59×44`；每页 1 个 26px 图标 tile、20px/600 页标题、8px 卡片圆角。
  - 1280×900：顶栏单行 57px，nav 中心 640px；六页签 `46×30`；日志 `.logs-table-wrap` `clientW=scrollW=1198`，12 列表头全部可见，34 位 `cloid` 完整在容器内；页面无横向溢出。
  - 表单：三组 fieldset；风险 details 新建折叠 `已启用 0 项`，填值后 `已启用 1 项`，折叠/展开保留值；编辑态展开且原值保留；正常 input 34px、文本 17.69:1、边框 3.46:1；disabled input 5.1:1。
  - 焦点与弹窗：真实 Tab 焦点 `:focus-visible=true`，2px solid `#a69cff` offset 2px；dialog 初始焦点「取消」、Tab/Shift+Tab 圈闭、Escape 关闭并返回「紧急全停」触发按钮；唯一实心红确认按钮 `#c93642`。
  - 移动记录完整字段：持仓 2×9、挂单 2×6、成交 20×7；日志 20×12；对比 4 条三点刻度（有效目标 indigo 实心、锁定琥珀空心、不可用空心警告）。
  - 对比度：正文 18.1:1、subtitle 7.76:1、hint 5.17:1、表单 label 12.78:1、主按钮 6.13:1、危险描边 8.98:1、nav active 16.27:1、task label 7.37:1、input border 3.46:1、focus `#a69cff` >11:1。
- **证据位置**（本地临时目录，不随仓库提交）：`/tmp/linear-ref-{desktop,mobile}.png`；旧版基线 `/tmp/linear-before-*`；最终截图 `/tmp/linear-after-mobile-*.png`、`/tmp/linear-after-desktop-*.png`；测量 `/tmp/linear-after-audit-mobile.json`、`/tmp/linear-after-audit-desktop.json`、`/tmp/linear-after-extra.json`、`/tmp/linear-final-check.log`。
