import { useEffect, useState, type FormEvent } from "react";

import {
  api,
  friendlyError,
  type DashboardView,
  type FillsPageView,
  type Wallet,
} from "../api";
import {
  formatDateTime,
  formatUsd,
  formatValue,
  pnlTone,
  positionSideLabel,
  sideLabel,
} from "../format";
import { Alert, EmptyState, PageIcon } from "../ui";
import { useMediaQuery } from "../useMediaQuery";

interface DashboardPanelProps {
  readonly wallets: Wallet[];
  readonly onGoToWallets: () => void;
}

const POLL_MS = 5_000;
const PAGE_SIZE = 20;

interface AppliedRange {
  readonly startTime?: number | undefined;
  readonly endTime?: number | undefined;
}

function parseLocalDateTime(value: string): number | undefined {
  if (!value) {
    return undefined;
  }
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

export function DashboardPanel({
  wallets,
  onGoToWallets,
}: DashboardPanelProps) {
  const isNarrow = useMediaQuery("(max-width: 720px)");
  const [selectedWalletId, setSelectedWalletId] = useState<number | null>(null);
  const [dashboard, setDashboard] = useState<DashboardView | null>(null);
  const [fills, setFills] = useState<FillsPageView | null>(null);
  const [page, setPage] = useState(1);
  const [draftStart, setDraftStart] = useState("");
  const [draftEnd, setDraftEnd] = useState("");
  const [range, setRange] = useState<AppliedRange>({});
  const [filterError, setFilterError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fillsError, setFillsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [fillsLoading, setFillsLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    if (wallets.length === 0) {
      setSelectedWalletId(null);
      setDashboard(null);
      setFills(null);
      return;
    }
    if (
      selectedWalletId === null ||
      !wallets.some((wallet) => wallet.id === selectedWalletId)
    ) {
      setSelectedWalletId(wallets[0]?.id ?? null);
      setPage(1);
      setDashboard(null);
      setFills(null);
      setError(null);
      setFillsError(null);
    }
  }, [wallets, selectedWalletId]);

  useEffect(() => {
    if (selectedWalletId === null) {
      return;
    }
    let cancelled = false;
    const loadDashboard = async (showSpinner: boolean) => {
      if (showSpinner) {
        setLoading(true);
      }
      try {
        const data = await api.getDashboard(selectedWalletId);
        if (!cancelled) {
          setDashboard(data);
          setError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setError(friendlyError(caught));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };
    const loadFills = async (showSpinner: boolean) => {
      if (showSpinner) {
        setFillsLoading(true);
      }
      try {
        const data = await api.getFills(selectedWalletId, {
          page,
          pageSize: PAGE_SIZE,
          startTime: range.startTime,
          endTime: range.endTime,
        });
        if (!cancelled) {
          setFills(data);
          setFillsError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setFillsError(friendlyError(caught));
        }
      } finally {
        if (!cancelled) {
          setFillsLoading(false);
        }
      }
    };

    void loadDashboard(true);
    void loadFills(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        return;
      }
      void loadDashboard(false);
      void loadFills(false);
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    selectedWalletId,
    page,
    range.startTime,
    range.endTime,
    refreshTick,
  ]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilterError(null);
    const startTime = parseLocalDateTime(draftStart);
    const endTime = parseLocalDateTime(draftEnd);
    if (draftStart && startTime === undefined) {
      setFilterError("开始时间格式无效。");
      return;
    }
    if (draftEnd && endTime === undefined) {
      setFilterError("结束时间格式无效。");
      return;
    }
    if (startTime !== undefined && endTime !== undefined && startTime > endTime) {
      setFilterError("开始时间不能晚于结束时间。");
      return;
    }
    setRange({ startTime, endTime });
    setPage(1);
  }

  function clearFilters() {
    setDraftStart("");
    setDraftEnd("");
    setRange({});
    setPage(1);
    setFilterError(null);
  }

  if (wallets.length === 0) {
    return (
      <section className="panel" aria-labelledby="dashboard-heading">
        <div className="panel-header">
          <div className="panel-heading">
            <PageIcon name="dashboard" />
            <div className="panel-heading-copy">
              <h1 id="dashboard-heading" className="panel-title">
                钱包看板
              </h1>
              <p className="panel-subtitle">
                查看 follower 钱包的余额、持仓、挂单与成交历史，每 5 秒自动刷新。
              </p>
            </div>
          </div>
        </div>
        <EmptyState
          title="还没有可查看的钱包"
          hint="添加 follower 钱包后，这里会展示与 Hyperliquid 一致的账户数据。"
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
      </section>
    );
  }

  const activeFills = fills;
  const warningText = dashboard?.warning ?? error;
  const stale = Boolean(dashboard?.stale);
  const initialBusy = loading && dashboard === null;

  return (
    <section className="panel" aria-labelledby="dashboard-heading">
      <div className="panel-header">
        <div className="panel-heading">
          <PageIcon name="dashboard" />
          <div className="panel-heading-copy">
            <h1 id="dashboard-heading" className="panel-title">
              钱包看板
            </h1>
            <p className="panel-subtitle">
              余额、持仓、挂单与成交历史每 5 秒自动刷新；刷新失败时保留最近一次数据。
            </p>
          </div>
        </div>
        <div className="header-controls">
          <div className="field field-inline">
            <label htmlFor="dashboard-wallet">选择钱包</label>
            <select
              id="dashboard-wallet"
              value={selectedWalletId ?? ""}
              onChange={(event) => {
                setSelectedWalletId(Number(event.target.value));
                setPage(1);
                setDashboard(null);
                setFills(null);
                setError(null);
                setFillsError(null);
              }}
            >
              {wallets.map((wallet) => (
                <option key={wallet.id} value={wallet.id}>
                  {wallet.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setRefreshTick((value) => value + 1)}
            disabled={loading || fillsLoading}
          >
            {loading || fillsLoading ? "刷新中…" : "刷新"}
          </button>
        </div>
      </div>

      {warningText ? (
        <Alert tone={stale || dashboard ? "warning" : "error"}>
          {stale || dashboard ? "数据可能未更新：" : "加载失败："}
          {warningText}
        </Alert>
      ) : null}
      {dashboard && !warningText ? (
        <p className="updated-line">
          最近更新：{formatDateTime(dashboard.updatedAt)} · 账户口径：
          {dashboard.accountAbstraction}
          {dashboard.balance.unified
            ? "（统一账户，USDC 不重复计算）"
            : "（标准账户）"}
        </p>
      ) : null}

      {initialBusy && dashboard === null ? (
        <p className="loading-text">正在加载看板数据…</p>
      ) : dashboard ? (
        <>
          <div className="account-summary">
            <div className="account-primary">
              <span className="metric-label">账户总价值</span>
              <span className="account-value">
                {formatUsd(dashboard.balance.accountValue)}
              </span>
              <span className="account-equity">
                总权益 {formatUsd(dashboard.balance.totalEquity)}
              </span>
            </div>
            <dl className="balance-strip">
              <div className="balance-item">
                <dt>可提现</dt>
                <dd>{formatUsd(dashboard.balance.withdrawable)}</dd>
              </div>
              <div className="balance-item">
                <dt>已用保证金</dt>
                <dd>{formatUsd(dashboard.balance.totalMarginUsed)}</dd>
              </div>
              <div className="balance-item">
                <dt>现货 USDC</dt>
                <dd>{formatUsd(dashboard.balance.spotUsdc)}</dd>
                <dd className="balance-sub">
                  {dashboard.balance.unified ? "统一账户口径" : "现货余额"}
                </dd>
              </div>
            </dl>
          </div>

          <div className="section-block">
            <div className="section-heading">
              <h2 className="section-title">当前持仓</h2>
              <span className="section-count">
                {dashboard.positions.length} 个仓位
              </span>
            </div>
            {dashboard.positions.length === 0 ? (
              <EmptyState title="暂无持仓" />
            ) : (
              <div className="table-wrap record-wrap" tabIndex={isNarrow ? undefined : 0} role="region" aria-label="当前持仓">
                <table className="record-list">
                  <thead>
                    <tr>
                      <th>币种</th>
                      <th>方向</th>
                      <th>数量</th>
                      <th>开仓均价</th>
                      <th>标记价</th>
                      <th>名义价值</th>
                      <th>未实现盈亏</th>
                      <th>杠杆</th>
                      <th>强平价</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dashboard.positions.map((position) => (
                      <tr key={position.coin}>
                        <td className="mono strong">
                          <span className="record-label">币种</span>
                          <span className="record-value">{position.coin}</span>
                        </td>
                        <td>
                          <span className="record-label">方向</span>
                          <span className="record-value">
                            <span
                              className={
                                position.side === "long"
                                  ? "side-long"
                                  : "side-short"
                              }
                            >
                              {positionSideLabel(position.side)}
                            </span>
                          </span>
                        </td>
                        <td className="num" title={position.signedSize}>
                          <span className="record-label">数量</span>
                          <span className="record-value">
                            {formatValue(position.size)}
                          </span>
                        </td>
                        <td className="num" title={position.entryPrice ?? undefined}>
                          <span className="record-label">开仓均价</span>
                          <span className="record-value">
                            {formatValue(position.entryPrice)}
                          </span>
                        </td>
                        <td className="num" title={position.markPrice ?? undefined}>
                          <span className="record-label">标记价</span>
                          <span className="record-value">
                            {formatValue(position.markPrice)}
                          </span>
                        </td>
                        <td
                          className="num"
                          title={position.notionalValue ?? undefined}
                        >
                          <span className="record-label">名义价值</span>
                          <span className="record-value">
                            {formatUsd(position.notionalValue)}
                          </span>
                        </td>
                        <td className={`num pnl-${pnlTone(position.unrealizedPnl)}`}>
                          <span className="record-label">未实现盈亏</span>
                          <span className="record-value">
                            {formatUsd(position.unrealizedPnl)}
                          </span>
                        </td>
                        <td className="num">
                          <span className="record-label">杠杆</span>
                          <span className="record-value">
                            {position.leverage}×{" "}
                            <span className="muted">
                              {position.leverageType === "cross" ? "全仓" : "逐仓"}
                            </span>
                          </span>
                        </td>
                        <td className="num">
                          <span className="record-label">强平价</span>
                          <span className="record-value">
                            {formatValue(position.liquidationPrice)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="section-block">
            <div className="section-heading">
              <h2 className="section-title">当前挂单</h2>
              <span className="section-count">
                {dashboard.openOrders.length} 笔挂单
              </span>
            </div>
            {dashboard.openOrders.length === 0 ? (
              <EmptyState title="暂无挂单" />
            ) : (
              <div className="table-wrap record-wrap" tabIndex={isNarrow ? undefined : 0} role="region" aria-label="当前挂单">
                <table className="record-list">
                  <thead>
                    <tr>
                      <th>币种</th>
                      <th>方向</th>
                      <th>价格</th>
                      <th>数量</th>
                      <th>类型</th>
                      <th>下单时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dashboard.openOrders.map((order) => (
                      <tr key={order.oid}>
                        <td className="mono strong">
                          <span className="record-label">币种</span>
                          <span className="record-value">{order.coin}</span>
                        </td>
                        <td>
                          <span className="record-label">方向</span>
                          <span className="record-value">
                            <span
                              className={
                                order.side === "buy" ? "side-long" : "side-short"
                              }
                            >
                              {sideLabel(order.side)}
                            </span>
                          </span>
                        </td>
                        <td className="num">
                          <span className="record-label">价格</span>
                          <span className="record-value">{order.price}</span>
                        </td>
                        <td className="num">
                          <span className="record-label">数量</span>
                          <span className="record-value">{order.size}</span>
                        </td>
                        <td>
                          <span className="record-label">类型</span>
                          <span className="record-value">
                            <span className="badge badge-neutral">
                              {order.reduceOnly ? "只减仓" : "普通"}
                            </span>
                          </span>
                        </td>
                        <td className="num">
                          <span className="record-label">下单时间</span>
                          <span className="record-value">
                            {formatDateTime(order.timestamp)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="section-block">
            <div className="section-heading">
              <h2 className="section-title">成交历史</h2>
              <span className="section-count">
                共 {activeFills?.total ?? 0} 条
              </span>
            </div>
            <form className="filter-form" onSubmit={applyFilters}>
              <div className="field field-inline">
                <label htmlFor="fills-start">开始时间</label>
                <input
                  id="fills-start"
                  type="datetime-local"
                  value={draftStart}
                  onChange={(event) => setDraftStart(event.target.value)}
                />
              </div>
              <div className="field field-inline">
                <label htmlFor="fills-end">结束时间</label>
                <input
                  id="fills-end"
                  type="datetime-local"
                  value={draftEnd}
                  onChange={(event) => setDraftEnd(event.target.value)}
                />
              </div>
              <div className="action-row">
                <button type="submit" className="btn btn-secondary btn-sm">
                  应用筛选
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={clearFilters}
                >
                  清除筛选
                </button>
              </div>
            </form>
            {filterError ? <Alert tone="error">{filterError}</Alert> : null}
            {fillsError || (fills?.stale && !fillsError) ? (
              <Alert tone={fills?.fills ? "warning" : "error"}>
                {fills?.fills ? "成交记录可能未更新：" : "读取成交记录失败："}
                {fillsError ?? fills?.warning ?? "上游数据暂不可用"}
              </Alert>
            ) : fills?.warning && fills.fills.length > 0 ? (
              <Alert tone="warning">成交记录可能未更新：{fills.warning}</Alert>
            ) : null}
            {fillsLoading && activeFills === null ? (
              <p className="loading-text">正在加载成交记录…</p>
            ) : activeFills && activeFills.fills.length === 0 ? (
              <EmptyState title="暂无成交记录" />
            ) : activeFills ? (
              <>
                <div
                  className="table-wrap record-wrap"
                  tabIndex={isNarrow ? undefined : 0}
                  role="region"
                  aria-label="成交历史"
                >
                  <table className="record-list">
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>币种</th>
                        <th>方向</th>
                        <th>价格</th>
                        <th>数量</th>
                        <th>手续费</th>
                        <th>已实现盈亏</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeFills.fills.map((fill, index) => (
                        <tr
                          key={`${fill.tid ?? fill.oid ?? "fill"}-${fill.time}-${index}`}
                        >
                          <td className="num">
                            <span className="record-label">时间</span>
                            <span className="record-value">
                              {formatDateTime(fill.time)}
                            </span>
                          </td>
                          <td className="mono strong">
                            <span className="record-label">币种</span>
                            <span className="record-value">{fill.coin}</span>
                          </td>
                          <td>
                            <span className="record-label">方向</span>
                            <span className="record-value">
                              <span
                                className={
                                  fill.side === "buy" ? "side-long" : "side-short"
                                }
                              >
                                {sideLabel(fill.side)}
                              </span>
                            </span>
                          </td>
                          <td className="num">
                            <span className="record-label">价格</span>
                            <span className="record-value">{fill.price}</span>
                          </td>
                          <td className="num">
                            <span className="record-label">数量</span>
                            <span className="record-value">{fill.size}</span>
                          </td>
                          <td className="num">
                            <span className="record-label">手续费</span>
                            <span className="record-value">{fill.fee}</span>
                          </td>
                          <td className={`num pnl-${pnlTone(fill.closedPnl)}`}>
                            <span className="record-label">已实现盈亏</span>
                            <span className="record-value">
                              {formatUsd(fill.closedPnl)}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pagination">
                  <span className="pagination-info">
                    第 {activeFills.page} / {Math.max(1, activeFills.totalPages)} 页 · 共{" "}
                    {activeFills.total} 条 · 每页 {activeFills.pageSize} 条
                  </span>
                  <div className="action-row">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setPage((value) => Math.max(1, value - 1))}
                      disabled={activeFills.page <= 1 || fillsLoading}
                    >
                      上一页
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setPage((value) => value + 1)}
                      disabled={
                        activeFills.page >=
                          Math.max(1, activeFills.totalPages) || fillsLoading
                      }
                    >
                      下一页
                    </button>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
