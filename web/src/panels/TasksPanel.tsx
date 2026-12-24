import { useState, type FormEvent } from "react";

import {
  api,
  friendlyError,
  type CopyTask,
  type TaskMode,
  type TaskSizingMode,
  type UpdateTaskInput,
  type Wallet,
} from "../api";
import {
  formatDateTime,
  formatUsd,
  shortenText,
  sidebarModeLabel,
} from "../format";
import { Alert, EmptyState, PageIcon, StatusBadge } from "../ui";

interface TasksPanelProps {
  readonly wallets: Wallet[];
  readonly tasks: CopyTask[];
  readonly loading: boolean;
  readonly refreshReference: () => Promise<void>;
  readonly onGoToWallets: () => void;
}

type FormMode = "create" | "edit" | null;

function statusLabel(status: CopyTask["status"]): string {
  switch (status) {
    case "running":
      return "运行中";
    case "paused":
      return "已暂停";
    case "closing":
      return "平仓中";
    default:
      return "已停止";
  }
}

function statusTone(
  status: CopyTask["status"],
): "running" | "paused" | "stopped" | "closing" {
  return status;
}

function formatSlippage(raw: string): string {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return raw;
  }
  return `${(parsed * 100).toFixed(2).replace(/\.?0+$/, "")}%`;
}

function formatOptionalPct(raw: string | null): string {
  if (raw === null || raw === "") {
    return "关闭";
  }
  return formatSlippage(raw);
}

function parseCoinListInput(value: string): string[] | null {
  const items = value
    .split(/[\s,，]+/)
    .map((item) => item.trim().toUpperCase())
    .filter((item) => item.length > 0);
  if (items.length === 0) {
    return null;
  }
  return [...new Set(items)];
}

function formatCoinList(value: string[] | null): string {
  return value && value.length > 0 ? value.join(", ") : "不限";
}

function formatOptionalThresholdInput(raw: string | null): string {
  return raw ?? "";
}

export function TasksPanel({
  wallets,
  tasks,
  loading,
  refreshReference,
  onGoToWallets,
}: TasksPanelProps) {
  const [formMode, setFormMode] = useState<FormMode>(null);
  const [editing, setEditing] = useState<CopyTask | null>(null);
  const [walletId, setWalletId] = useState("");
  const [leaderAddress, setLeaderAddress] = useState("");
  const [mode, setMode] = useState<TaskMode>("sync");
  const [ratio, setRatio] = useState("1");
  const [maxNotionalUsd, setMaxNotionalUsd] = useState("1000");
  const [maxLeverage, setMaxLeverage] = useState("5");
  const [maxSlippage, setMaxSlippage] = useState("0.01");
  const [sizingMode, setSizingMode] = useState<TaskSizingMode>("fixed_ratio");
  const [maxTotalNotionalUsd, setMaxTotalNotionalUsd] = useState("");
  const [coinWhitelist, setCoinWhitelist] = useState("");
  const [coinBlacklist, setCoinBlacklist] = useState("");
  const [maxPriceDriftPct, setMaxPriceDriftPct] = useState("");
  const [maxDrawdownPct, setMaxDrawdownPct] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmCloseId, setConfirmCloseId] = useState<number | null>(null);
  const [riskOpen, setRiskOpen] = useState(false);

  const walletsWithoutTask = wallets.filter(
    (wallet) => !tasks.some((task) => task.walletId === wallet.id),
  );

  function openCreate() {
    setFormMode("create");
    setEditing(null);
    const firstAvailable = walletsWithoutTask[0] ?? wallets[0];
    setWalletId(firstAvailable ? String(firstAvailable.id) : "");
    setLeaderAddress("");
    setMode("sync");
    setRatio("1");
    setMaxNotionalUsd("1000");
    setMaxLeverage("5");
    setMaxSlippage("0.01");
    setSizingMode("fixed_ratio");
    setMaxTotalNotionalUsd("");
    setCoinWhitelist("");
    setCoinBlacklist("");
    setMaxPriceDriftPct("");
    setMaxDrawdownPct("");
    setRiskOpen(false);
    setError(null);
    setNotice(null);
    setConfirmCloseId(null);
  }

  function openEdit(task: CopyTask) {
    setFormMode("edit");
    setEditing(task);
    setWalletId(String(task.walletId));
    setLeaderAddress(task.leaderAddress);
    setMode(task.mode);
    setRatio(task.ratio);
    setMaxNotionalUsd(task.maxNotionalUsd);
    setMaxLeverage(String(task.maxLeverage));
    setMaxSlippage(task.maxSlippage);
    setSizingMode(task.sizingMode);
    setMaxTotalNotionalUsd(task.maxTotalNotionalUsd ?? "");
    setCoinWhitelist(task.coinWhitelist?.join(", ") ?? "");
    setCoinBlacklist(task.coinBlacklist?.join(", ") ?? "");
    setMaxPriceDriftPct(formatOptionalThresholdInput(task.maxPriceDriftPct));
    setMaxDrawdownPct(formatOptionalThresholdInput(task.maxDrawdownPct));
    setRiskOpen(true);
    setError(null);
    setNotice(null);
    setConfirmCloseId(null);
  }

  function closeForm() {
    setFormMode(null);
    setEditing(null);
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    if (formMode === "create" && !walletId) {
      setError("请选择用于跟单的钱包。");
      return;
    }
    if (!leaderAddress.trim()) {
      setError("请输入 Leader 地址。");
      return;
    }
    setBusy(true);
    try {
      const riskFields = {
        sizingMode,
        maxTotalNotionalUsd: maxTotalNotionalUsd.trim() || null,
        coinWhitelist: parseCoinListInput(coinWhitelist),
        coinBlacklist: parseCoinListInput(coinBlacklist),
        maxPriceDriftPct: maxPriceDriftPct.trim() || null,
        maxDrawdownPct: maxDrawdownPct.trim() || null,
      };
      if (formMode === "create") {
        await api.createTask({
          walletId: Number(walletId),
          leaderAddress: leaderAddress.trim(),
          mode,
          ratio: ratio.trim(),
          maxNotionalUsd: maxNotionalUsd.trim(),
          maxLeverage: maxLeverage.trim(),
          maxSlippage: maxSlippage.trim(),
          ...riskFields,
        });
        setNotice("跟单任务已创建，当前为停止状态，可点击「启动」开始跟单。");
      } else if (editing) {
        const payload: UpdateTaskInput = {
          leaderAddress: leaderAddress.trim(),
          mode,
          ratio: ratio.trim(),
          maxNotionalUsd: maxNotionalUsd.trim(),
          maxLeverage: maxLeverage.trim(),
          maxSlippage: maxSlippage.trim(),
          ...riskFields,
        };
        await api.updateTask(editing.id, payload);
        setNotice(
          editing.status === "running"
            ? "任务参数已更新，运行中的参数变更会立即触发一次对账。"
            : "任务配置已保存。",
        );
      }
      setFormMode(null);
      setEditing(null);
      await refreshReference();
    } catch (caught) {
      setError(friendlyError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function runAction(
    task: CopyTask,
    action: "start" | "pause" | "resume" | "stop-keep" | "stop-close",
  ) {
    setError(null);
    setNotice(null);
    setBusyKey(`${task.id}:${action}`);
    try {
      let updated: CopyTask;
      if (action === "start") {
        updated = await api.startTask(task.id);
        setNotice(`任务 #${task.id} 已启动。`);
      } else if (action === "pause") {
        updated = await api.pauseTask(task.id);
        setNotice(`任务 #${task.id} 已暂停。`);
      } else if (action === "resume") {
        updated = await api.resumeTask(task.id);
        setNotice(`任务 #${task.id} 已恢复。`);
      } else {
        updated = await api.stopTask(task.id, action === "stop-close");
        setConfirmCloseId(null);
        if (action === "stop-close") {
          setNotice(
            updated.status === "stopped"
              ? `任务 #${task.id} 已停止并完成平仓。`
              : `任务 #${task.id} 正在平仓中，进度见下方提示。`,
          );
        } else {
          setNotice(`任务 #${task.id} 已停止，仓位保持不变。`);
        }
      }
      await refreshReference();
    } catch (caught) {
      setError(friendlyError(caught));
    } finally {
      setBusyKey(null);
    }
  }

  const anyBusy = busyKey !== null;
  const riskEnabledCount = [
    maxTotalNotionalUsd,
    coinWhitelist,
    coinBlacklist,
    maxPriceDriftPct,
    maxDrawdownPct,
  ].filter((value) => value.trim() !== "").length;

  return (
    <section className="panel" aria-labelledby="tasks-heading">
      <div className="panel-header">
        <div className="panel-heading">
          <PageIcon name="tasks" />
          <div className="panel-heading-copy">
            <h1 id="tasks-heading" className="panel-title">
              跟单任务
            </h1>
            <p className="panel-subtitle">
              每个钱包最多配置一个任务。启动后按最新 Leader 仓位对账，停止并平仓只处理跟随币种。
            </p>
          </div>
        </div>
        <div className="header-controls">
          <button
            type="button"
            className="btn btn-primary"
            onClick={openCreate}
            disabled={wallets.length === 0}
          >
            创建任务
          </button>
        </div>
      </div>

      {wallets.length === 0 ? (
        <EmptyState
          title="请先添加钱包"
          hint="跟单任务需要绑定一个 follower 钱包。"
          action={
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onGoToWallets}
            >
              去添加钱包
            </button>
          }
        />
      ) : null}

      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {error && formMode === null ? <Alert tone="error">{error}</Alert> : null}

      {formMode !== null ? (
        <form className="form-panel" onSubmit={handleSubmit}>
          <div className="form-heading">
            <h2 className="form-title">
              {formMode === "create" ? "创建跟单任务" : `编辑任务 #${editing?.id ?? ""}`}
            </h2>
            {formMode === "edit" ? (
              <span className="form-note">
                运行中可热更新比例、上限、杠杆与滑点；切换 Leader 或模式需先停止任务
              </span>
            ) : null}
          </div>
          <fieldset className="form-section">
            <legend className="form-section-title">跟随对象</legend>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="task-wallet">Follower 钱包</label>
                {formMode === "edit" && editing ? (
                  <input
                    id="task-wallet"
                    value={`${editing.walletName}（${shortenText(editing.walletAddress, 18)}）`}
                    disabled
                  />
                ) : (
                  <select
                    id="task-wallet"
                    name="walletId"
                    value={walletId}
                    onChange={(event) => setWalletId(event.target.value)}
                    disabled={busy}
                    required
                  >
                    <option value="">请选择钱包</option>
                    {wallets.map((wallet) => (
                      <option key={wallet.id} value={wallet.id}>
                        {wallet.name}
                        {walletsWithoutTask.some((item) => item.id === wallet.id)
                          ? ""
                          : "（已有任务）"}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="field">
                <label htmlFor="task-leader">Leader 地址</label>
                <input
                  id="task-leader"
                  name="leaderAddress"
                  className="mono"
                  value={leaderAddress}
                  onChange={(event) => setLeaderAddress(event.target.value)}
                  placeholder="0x…"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="task-mode">跟单模式</label>
                <select
                  id="task-mode"
                  name="mode"
                  value={mode}
                  onChange={(event) => setMode(event.target.value as TaskMode)}
                  disabled={busy}
                >
                  <option value="sync">同步持仓（sync）</option>
                  <option value="new_only">只跟新单（new_only）</option>
                </select>
                <span className="hint">
                  只跟新单：启动时锁定 Leader 已有持仓，只跟随之后的新开仓。
                </span>
              </div>
            </div>
          </fieldset>

          <fieldset className="form-section">
            <legend className="form-section-title">仓位与下单</legend>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="task-ratio">跟单比例</label>
                <input
                  id="task-ratio"
                  name="ratio"
                  inputMode="decimal"
                  value={ratio}
                  onChange={(event) => setRatio(event.target.value)}
                  disabled={busy}
                  required
                />
                <span className="hint">
                  {sizingMode === "equity_ratio"
                    ? "净值比例模式的风险系数，必须大于 0；实际比例随两类账户净值变化。"
                    : "必须大于 0，例如 1 表示 1:1。"}
                </span>
              </div>
              <div className="field">
                <label htmlFor="task-notional">单币种名义上限 (USD)</label>
                <input
                  id="task-notional"
                  name="maxNotionalUsd"
                  inputMode="decimal"
                  value={maxNotionalUsd}
                  onChange={(event) => setMaxNotionalUsd(event.target.value)}
                  disabled={busy}
                  required
                />
                <span className="hint">不能低于 10 USD。</span>
              </div>
              <div className="field">
                <label htmlFor="task-leverage">最大杠杆</label>
                <input
                  id="task-leverage"
                  name="maxLeverage"
                  inputMode="numeric"
                  value={maxLeverage}
                  onChange={(event) => setMaxLeverage(event.target.value)}
                  disabled={busy}
                  required
                />
                <span className="hint">1–100 的整数，与 Leader 实际杠杆取较小值。</span>
              </div>
              <div className="field">
                <label htmlFor="task-slippage">最大滑点</label>
                <input
                  id="task-slippage"
                  name="maxSlippage"
                  inputMode="decimal"
                  value={maxSlippage}
                  onChange={(event) => setMaxSlippage(event.target.value)}
                  disabled={busy}
                  required
                />
                <span className="hint">[0, 1) 之间的小数，0.01 表示 1%。</span>
              </div>
              <div className="field">
                <label htmlFor="task-sizing-mode">仓位模式</label>
                <select
                  id="task-sizing-mode"
                  name="sizingMode"
                  value={sizingMode}
                  onChange={(event) =>
                    setSizingMode(event.target.value as TaskSizingMode)
                  }
                  disabled={busy}
                >
                  <option value="fixed_ratio">固定比例（fixed_ratio）</option>
                  <option value="equity_ratio">按净值比例（equity_ratio）</option>
                </select>
                <span className="hint">
                  净值比例模式用 Follower/Leader 净值 × 风险系数动态算比例。
                </span>
              </div>
            </div>
          </fieldset>

          <fieldset className="form-section">
            <legend className="sr-only">风险保护</legend>
            <details
              className="risk-details"
              open={riskOpen}
              onToggle={(event) => setRiskOpen(event.currentTarget.open)}
            >
              <summary className="risk-toggle">
                <span className="risk-toggle-title">风险保护</span>
                <span className="risk-toggle-meta">
                  <span className="risk-count">已启用 {riskEnabledCount} 项</span>
                  <span className="risk-caret" aria-hidden="true">
                    ▾
                  </span>
                </span>
              </summary>
              <div className="form-grid risk-grid">
                <div className="field">
                  <label htmlFor="task-total-notional">单钱包总敞口上限 (USD)</label>
                  <input
                    id="task-total-notional"
                    name="maxTotalNotionalUsd"
                    inputMode="decimal"
                    value={maxTotalNotionalUsd}
                    onChange={(event) => setMaxTotalNotionalUsd(event.target.value)}
                    placeholder="留空表示不限"
                    disabled={busy}
                  />
                  <span className="hint">低于 10 USD 或非法数值会被拒绝；减仓不受限。</span>
                </div>
                <div className="field">
                  <label htmlFor="task-coin-whitelist">币种白名单</label>
                  <input
                    id="task-coin-whitelist"
                    name="coinWhitelist"
                    className="mono"
                    value={coinWhitelist}
                    onChange={(event) => setCoinWhitelist(event.target.value)}
                    placeholder="例如 BTC, ETH（留空不限）"
                    disabled={busy}
                  />
                  <span className="hint">仅允许这些币种开/加仓，逗号或空格分隔。</span>
                </div>
                <div className="field">
                  <label htmlFor="task-coin-blacklist">币种黑名单</label>
                  <input
                    id="task-coin-blacklist"
                    name="coinBlacklist"
                    className="mono"
                    value={coinBlacklist}
                    onChange={(event) => setCoinBlacklist(event.target.value)}
                    placeholder="例如 SOL（黑名单优先）"
                    disabled={busy}
                  />
                  <span className="hint">被排除币种只允许减仓/平仓，不新开仓。</span>
                </div>
                <div className="field">
                  <label htmlFor="task-price-drift">防追高偏离阈值</label>
                  <input
                    id="task-price-drift"
                    name="maxPriceDriftPct"
                    inputMode="decimal"
                    value={maxPriceDriftPct}
                    onChange={(event) => setMaxPriceDriftPct(event.target.value)}
                    placeholder="例如 0.01 表示 1%"
                    disabled={busy}
                  />
                  <span className="hint">[0, 1) 小数；留空关闭。盘口中价相对 Leader 成交价不利偏移超阈值时跳过增加风险单。</span>
                </div>
                <div className="field">
                  <label htmlFor="task-max-drawdown">最大回撤熔断阈值</label>
                  <input
                    id="task-max-drawdown"
                    name="maxDrawdownPct"
                    inputMode="decimal"
                    value={maxDrawdownPct}
                    onChange={(event) => setMaxDrawdownPct(event.target.value)}
                    placeholder="例如 0.15 表示 15%"
                    disabled={busy}
                  />
                  <span className="hint">(0, 1) 小数；留空关闭。按运行期净值高水位触发自动停止并平仓。</span>
                </div>
              </div>
            </details>
          </fieldset>
          {error ? <Alert tone="error">{error}</Alert> : null}
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={closeForm}
              disabled={busy}
            >
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "保存中…" : formMode === "create" ? "创建任务" : "保存配置"}
            </button>
          </div>
        </form>
      ) : null}

      {loading && tasks.length === 0 && wallets.length > 0 ? (
        <p className="loading-text">正在加载任务…</p>
      ) : tasks.length === 0 && wallets.length > 0 ? (
        <EmptyState
          title="还没有跟单任务"
          hint="创建任务并启动后，系统将跟随 Leader 的新成交与定时对账。"
          action={
            <button
              type="button"
              className="btn btn-secondary"
              onClick={openCreate}
            >
              创建第一个任务
            </button>
          }
        />
      ) : (
        <ul className="task-list">
          {tasks.map((task) => {
            const actionBusy = busyKey?.startsWith(`${task.id}:`) ?? false;
            const isConfirmingClose = confirmCloseId === task.id;
            return (
              <li key={task.id} className={`task-card task-card-${task.status}`}>
                <div className="task-card-head">
                  <div className="task-identity">
                    <h2 className="task-title">
                      {task.walletName}
                      <span className="task-id">#{task.id}</span>
                    </h2>
                    <code className="leader-address" title={task.leaderAddress}>
                      Leader {task.leaderAddress}
                    </code>
                  </div>
                  <div className="task-status-group">
                    <span className="mode-tag">{sidebarModeLabel(task.mode)}</span>
                    <StatusBadge tone={statusTone(task.status)}>
                      {statusLabel(task.status)}
                    </StatusBadge>
                  </div>
                </div>

                <dl className="task-metrics">
                  <div>
                    <dt>{task.sizingMode === "equity_ratio" ? "风险系数" : "跟单比例"}</dt>
                    <dd>{task.ratio}</dd>
                  </div>
                  <div>
                    <dt>名义上限（单币）</dt>
                    <dd>{formatUsd(task.maxNotionalUsd)}</dd>
                  </div>
                  <div>
                    <dt>最大杠杆</dt>
                    <dd>{task.maxLeverage}×</dd>
                  </div>
                  <div>
                    <dt>最大滑点</dt>
                    <dd>{formatSlippage(task.maxSlippage)}</dd>
                  </div>
                  <div>
                    <dt>更新时间</dt>
                    <dd>{formatDateTime(task.updatedAt)}</dd>
                  </div>
                </dl>

                {task.sizingMode === "equity_ratio" ||
                task.maxTotalNotionalUsd !== null ||
                task.coinWhitelist !== null ||
                task.coinBlacklist !== null ||
                task.maxPriceDriftPct !== null ||
                task.maxDrawdownPct !== null ? (
                  <dl className="risk-setting-grid" aria-label="V2 实盘风控配置">
                    {task.sizingMode === "equity_ratio" ? (
                      <div>
                        <dt>仓位模式</dt>
                        <dd>净值比例</dd>
                      </div>
                    ) : null}
                    {task.maxTotalNotionalUsd !== null ? (
                      <div>
                        <dt>总敞口上限</dt>
                        <dd>{formatUsd(task.maxTotalNotionalUsd)}</dd>
                      </div>
                    ) : null}
                    {task.coinWhitelist !== null ? (
                      <div>
                        <dt>白名单</dt>
                        <dd>{formatCoinList(task.coinWhitelist)}</dd>
                      </div>
                    ) : null}
                    {task.coinBlacklist !== null ? (
                      <div>
                        <dt>黑名单</dt>
                        <dd>{formatCoinList(task.coinBlacklist)}</dd>
                      </div>
                    ) : null}
                    {task.maxPriceDriftPct !== null ? (
                      <div>
                        <dt>防追高</dt>
                        <dd>{formatOptionalPct(task.maxPriceDriftPct)}</dd>
                      </div>
                    ) : null}
                    {task.maxDrawdownPct !== null ? (
                      <div>
                        <dt>回撤熔断</dt>
                        <dd>
                          {formatOptionalPct(task.maxDrawdownPct)}
                          {task.peakEquityUsd !== null
                            ? ` · 峰值 ${formatUsd(task.peakEquityUsd)}`
                            : ""}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                ) : null}

                {task.status === "closing" ? (
                  <Alert tone={task.closeError ? "error" : "warning"}>
                    {task.closeError ? (
                      <>
                        <strong>平仓尚未完成：</strong>
                        {task.closeError}
                        <br />
                        任务将保持「平仓中」，下次启动时会自动重试；请同时检查钱包仓位与交易所连接。
                      </>
                    ) : (
                      <>
                        <strong>正在停止并平仓：</strong>
                        等待未决订单后，按跟随币种逐个 reduceOnly 平仓，每个币种最多重试 3 次。
                      </>
                    )}
                  </Alert>
                ) : null}

                {isConfirmingClose ? (
                  <div className="confirm-box confirm-box-danger" role="group" aria-label="确认停止并平仓">
                    <p className="confirm-text">
                      确认停止任务 #{task.id} 并平仓？将按 reduceOnly IOC 平掉所有跟随币种仓位，失败时会重试最多 3 次。
                    </p>
                    <div className="action-row">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setConfirmCloseId(null)}
                        disabled={actionBusy}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => void runAction(task, "stop-close")}
                        disabled={actionBusy}
                      >
                        {actionBusy ? "平仓中…" : "确认停止并平仓"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="task-actions">
                    <div className="action-row">
                      {task.status === "stopped" ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void runAction(task, "start")}
                          disabled={anyBusy}
                        >
                          {busyKey === `${task.id}:start` ? "启动中…" : "启动"}
                        </button>
                      ) : null}
                      {task.status === "running" ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void runAction(task, "pause")}
                          disabled={anyBusy}
                        >
                          {busyKey === `${task.id}:pause` ? "暂停中…" : "暂停"}
                        </button>
                      ) : null}
                      {task.status === "paused" ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => void runAction(task, "resume")}
                          disabled={anyBusy}
                        >
                          {busyKey === `${task.id}:resume` ? "恢复中…" : "恢复"}
                        </button>
                      ) : null}
                      {task.status === "running" || task.status === "paused" ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void runAction(task, "stop-keep")}
                          disabled={anyBusy}
                        >
                          {busyKey === `${task.id}:stop-keep` ? "停止中…" : "停止（保留仓位）"}
                        </button>
                      ) : null}
                    </div>
                    <div className="action-row">
                      {task.status !== "closing" ? (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => openEdit(task)}
                          disabled={anyBusy}
                        >
                          编辑
                        </button>
                      ) : null}
                      {task.status === "running" || task.status === "paused" ? (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => {
                            setError(null);
                            setNotice(null);
                            setConfirmCloseId(task.id);
                          }}
                          disabled={anyBusy}
                        >
                          停止并平仓
                        </button>
                      ) : null}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
