import { useEffect, useState, type FormEvent } from "react";

import {
  api,
  friendlyError,
  type CopyTask,
  type ExecutionLogsPage,
  type LogsQuery,
  type Wallet,
} from "../api";
import {
  formatDateTime,
  formatLatency,
  formatReason,
  resultLabel,
  sideLabel,
  triggerSourceLabel,
} from "../format";
import { Alert, EmptyState, PageIcon } from "../ui";
import { useMediaQuery } from "../useMediaQuery";

interface LogsPanelProps {
  readonly tasks: CopyTask[];
  readonly wallets: Wallet[];
}

interface FilterDraft {
  readonly taskId: string;
  readonly walletId: string;
  readonly coin: string;
  readonly result: string;
  readonly triggerSource: string;
}

const EMPTY_DRAFT: FilterDraft = {
  taskId: "",
  walletId: "",
  coin: "",
  result: "",
  triggerSource: "",
};

const PAGE_SIZE = 20;
const POLL_MS = 8_000;

const TRIGGER_OPTIONS = [
  "ws_fill",
  "timer",
  "param_change",
  "startup",
  "resume",
  "stop_close",
];

function resultBadgeClass(result: string): string {
  switch (result) {
    case "filled":
      return "badge badge-running";
    case "partial":
      return "badge badge-closing";
    case "failed":
      return "badge badge-failed";
    default:
      return "badge badge-paused";
  }
}

export function LogsPanel({ tasks, wallets }: LogsPanelProps) {
  const isNarrow = useMediaQuery("(max-width: 720px)");
  const [draft, setDraft] = useState<FilterDraft>(EMPTY_DRAFT);
  const [applied, setApplied] = useState<LogsQuery>({});
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ExecutionLogsPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async (showSpinner: boolean) => {
      if (showSpinner) {
        setLoading(true);
      }
      try {
        const result = await api.getLogs({
          ...applied,
          page,
          pageSize: PAGE_SIZE,
        });
        if (!cancelled) {
          setData(result);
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
    void load(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        return;
      }
      void load(false);
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [applied, page, refreshTick]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query: LogsQuery = {};
    const parsedTaskId = Number(draft.taskId);
    if (draft.taskId && Number.isInteger(parsedTaskId)) {
      (query as { taskId?: number }).taskId = parsedTaskId;
    }
    const parsedWalletId = Number(draft.walletId);
    if (draft.walletId && Number.isInteger(parsedWalletId)) {
      (query as { walletId?: number }).walletId = parsedWalletId;
    }
    const coin = draft.coin.trim().toUpperCase();
    if (coin) {
      (query as { coin?: string }).coin = coin;
    }
    if (draft.result) {
      (query as { result?: string }).result = draft.result;
    }
    if (draft.triggerSource) {
      (query as { triggerSource?: string }).triggerSource = draft.triggerSource;
    }
    setApplied(query);
    setPage(1);
  }

  function resetFilters() {
    setDraft(EMPTY_DRAFT);
    setApplied({});
    setPage(1);
  }

  const walletOptions = new Map<number, string>();
  for (const wallet of wallets) {
    walletOptions.set(wallet.id, wallet.name);
  }
  for (const log of data?.logs ?? []) {
    if (!walletOptions.has(log.walletId)) {
      walletOptions.set(log.walletId, log.walletName);
    }
  }

  const queryActive =
    applied.taskId !== undefined ||
    applied.walletId !== undefined ||
    applied.coin !== undefined ||
    applied.result !== undefined ||
    applied.triggerSource !== undefined;
  const activeFilterSummary: string[] = [];
  if (applied.taskId !== undefined) {
    activeFilterSummary.push(`任务 #${applied.taskId}`);
  }
  if (applied.walletId !== undefined) {
    activeFilterSummary.push(
      `钱包 ${walletOptions.get(applied.walletId) ?? `#${applied.walletId}`}`,
    );
  }
  if (applied.coin !== undefined) {
    activeFilterSummary.push(`币种 ${applied.coin}`);
  }
  if (applied.result !== undefined) {
    activeFilterSummary.push(`结果 ${resultLabel(applied.result)}`);
  }
  if (applied.triggerSource !== undefined) {
    activeFilterSummary.push(`来源 ${triggerSourceLabel(applied.triggerSource)}`);
  }

  return (
    <section className="panel" aria-labelledby="logs-heading">
      <div className="panel-header">
        <div className="panel-heading">
          <PageIcon name="logs" />
          <div className="panel-heading-copy">
            <h1 id="logs-heading" className="panel-title">
              执行日志
            </h1>
            <p className="panel-subtitle">
              每次实际下单、失败与跳过都会落库；反手两腿分别记录，私钥与签名不会出现在日志中。
            </p>
          </div>
        </div>
        <div className="header-controls">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setRefreshTick((value) => value + 1)}
            disabled={loading}
          >
            {loading ? "刷新中…" : "刷新"}
          </button>
        </div>
      </div>

      <form className="filter-form logs-filter" onSubmit={applyFilters}>
        <div className="field">
          <label htmlFor="log-task">任务</label>
          <select
            id="log-task"
            value={draft.taskId}
            onChange={(event) =>
              setDraft({ ...draft, taskId: event.target.value })
            }
          >
            <option value="">全部任务</option>
            {tasks.map((task) => (
              <option key={task.id} value={task.id}>
                #{task.id} · {task.walletName}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="log-wallet">钱包</label>
          <select
            id="log-wallet"
            value={draft.walletId}
            onChange={(event) =>
              setDraft({ ...draft, walletId: event.target.value })
            }
          >
            <option value="">全部钱包</option>
            {[...walletOptions.entries()].map(([id, name]) => (
              <option key={id} value={id}>
                {name}（#{id}）
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="log-coin">币种</label>
          <input
            id="log-coin"
            name="coin"
            className="mono"
            value={draft.coin}
            onChange={(event) =>
              setDraft({ ...draft, coin: event.target.value })
            }
            placeholder="例如 BTC"
            autoComplete="off"
          />
        </div>
        <div className="field">
          <label htmlFor="log-result">结果</label>
          <select
            id="log-result"
            value={draft.result}
            onChange={(event) =>
              setDraft({ ...draft, result: event.target.value })
            }
          >
            <option value="">全部结果</option>
            <option value="filled">成交</option>
            <option value="partial">部分成交</option>
            <option value="failed">失败</option>
            <option value="skipped">跳过</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="log-source">触发来源</label>
          <select
            id="log-source"
            value={draft.triggerSource}
            onChange={(event) =>
              setDraft({ ...draft, triggerSource: event.target.value })
            }
          >
            <option value="">全部来源</option>
            {TRIGGER_OPTIONS.map((source) => (
              <option key={source} value={source}>
                {triggerSourceLabel(source)}
              </option>
            ))}
          </select>
        </div>
        <div className="filter-actions">
          <button type="submit" className="btn btn-primary btn-sm">
            应用筛选
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={resetFilters}
          >
            重置
          </button>
        </div>
      </form>

      {queryActive && activeFilterSummary.length > 0 ? (
        <p className="applied-filters" role="status">
          <span className="applied-filters-label">已应用筛选</span>
          <span>{activeFilterSummary.join(" · ")}</span>
        </p>
      ) : null}

      {error ? (
        <Alert tone={data ? "warning" : "error"}>
          {data ? "刷新失败，显示上次日志数据：" : "加载日志失败："}
          {error}
        </Alert>
      ) : null}

      {loading && data === null ? (
        <p className="loading-text">正在加载执行日志…</p>
      ) : data && data.logs.length === 0 ? (
        <EmptyState
          title={queryActive ? "没有符合筛选条件的日志" : "暂无执行日志"}
          hint={
            queryActive
              ? "可以调整或重置筛选条件后再查看。"
              : "启动任务并触发对账后，实际动作与跳过记录会显示在这里。"
          }
        />
      ) : data ? (
        <>
          <div
            className="table-wrap record-wrap logs-table-wrap"
            tabIndex={isNarrow ? undefined : 0}
            role="region"
            aria-label="执行日志"
          >
            <table className="logs-table record-list">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>触发来源</th>
                  <th>钱包</th>
                  <th>任务</th>
                  <th>币种</th>
                  <th>结果</th>
                  <th>仓位（前 → 目标）</th>
                  <th>订单</th>
                  <th>成交均价 / 滑点</th>
                  <th>延迟</th>
                  <th>原因</th>
                  <th>cloid</th>
                </tr>
              </thead>
              <tbody>
                {data.logs.map((log) => (
                  <tr key={log.id}>
                    <td className="num nowrap log-cell-time">
                      <span className="record-label">时间</span>
                      <span className="record-value">
                        {formatDateTime(log.createdAt)}
                      </span>
                    </td>
                    <td className="log-cell-source">
                      <span className="record-label">触发来源</span>
                      <span className="record-value">
                        <span className="source-tag">
                          {triggerSourceLabel(log.triggerSource)}
                        </span>
                      </span>
                    </td>
                    <td className="log-cell-wallet">
                      <span className="record-label">钱包</span>
                      <span className="record-value">
                        <span className="wallet-cell">
                          {log.walletName}
                          <span className="muted">#{log.walletId}</span>
                        </span>
                      </span>
                    </td>
                    <td className="num log-cell-task">
                      <span className="record-label">任务</span>
                      <span className="record-value">#{log.taskId}</span>
                    </td>
                    <td className="mono strong log-cell-coin">
                      <span className="record-label">币种</span>
                      <span className="record-value">{log.coin}</span>
                    </td>
                    <td className="log-cell-result">
                      <span className="record-label">结果</span>
                      <span className="record-value">
                        <span className={resultBadgeClass(log.result)}>
                          {resultLabel(log.result)}
                        </span>
                      </span>
                    </td>
                    <td className="num nowrap log-cell-pos">
                      <span className="record-label">仓位（前 → 目标）</span>
                      <span className="record-value">
                        {log.posBefore ?? "—"} → {log.targetPos ?? "—"}
                      </span>
                    </td>
                    <td className="num nowrap log-cell-order">
                      <span className="record-label">订单</span>
                      <span className="record-value">
                        {log.side
                          ? `${sideLabel(log.side)}${log.orderQty ? ` ${log.orderQty}` : ""}`
                          : log.orderQty ?? "—"}
                      </span>
                    </td>
                    <td className="num log-cell-fill">
                      <span className="record-label">成交均价 / 滑点</span>
                      <span className="record-value">
                        <span>{log.avgFillPx ?? "—"}</span>
                        {log.slippageBps !== null ? (
                          <span className="cell-sub">滑点 {log.slippageBps} bps</span>
                        ) : null}
                        {log.leaderPx !== null ? (
                          <span className="cell-sub">Leader {log.leaderPx}</span>
                        ) : null}
                      </span>
                    </td>
                    <td className="num nowrap log-cell-latency">
                      <span className="record-label">延迟</span>
                      <span className="record-value">
                        {formatLatency(log.latencyMs)}
                      </span>
                    </td>
                    <td className="reason-cell log-cell-reason">
                      <span className="record-label">原因</span>
                      <span className="record-value">
                        {formatReason(log.reason)}
                      </span>
                    </td>
                    <td className="cloid-cell log-cell-cloid">
                      <span className="record-label">cloid</span>
                      <span className="record-value">
                        {log.cloid ? <code>{log.cloid}</code> : "—"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="pagination">
            <span className="pagination-info">
              第 {data.page} / {Math.max(1, data.totalPages)} 页 · 共 {data.total} 条 ·
              每页 {data.pageSize} 条
            </span>
            <div className="action-row">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setPage((value) => Math.max(1, value - 1))}
                disabled={data.page <= 1 || loading}
              >
                上一页
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setPage((value) => value + 1)}
                disabled={data.page >= Math.max(1, data.totalPages) || loading}
              >
                下一页
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
