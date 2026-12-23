import { useEffect, useState } from "react";

import {
  api,
  friendlyError,
  type ComparisonView,
  type CopyTask,
} from "../api";
import {
  formatDateTime,
  formatSigned,
  sidebarModeLabel,
} from "../format";
import { Alert, EmptyState, StatusBadge } from "../ui";

interface ComparisonPanelProps {
  readonly tasks: CopyTask[];
  readonly onGoToTasks: () => void;
}

const POLL_MS = 5_000;

function rowStatusLabel(row: ComparisonView["rows"][number]): string {
  if (row.isLocked) {
    return "锁定 · 不执行调仓";
  }
  if (row.targetReason === "market_unavailable") {
    return "行情不可用";
  }
  if (row.targetReason === "equity_unavailable") {
    return "净值不可用";
  }
  return row.isFollowed ? "跟随中" : "未跟随";
}

export function ComparisonPanel({
  tasks,
  onGoToTasks,
}: ComparisonPanelProps) {
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [comparison, setComparison] = useState<ComparisonView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    if (tasks.length === 0) {
      setSelectedTaskId(null);
      setComparison(null);
      return;
    }
    if (
      selectedTaskId === null ||
      !tasks.some((task) => task.id === selectedTaskId)
    ) {
      setSelectedTaskId(tasks[0]?.id ?? null);
      setComparison(null);
      setError(null);
    }
  }, [tasks, selectedTaskId]);

  useEffect(() => {
    if (selectedTaskId === null) {
      return;
    }
    let cancelled = false;
    const load = async (showSpinner: boolean) => {
      if (showSpinner) {
        setLoading(true);
      }
      try {
        const data = await api.getComparison(selectedTaskId);
        if (!cancelled) {
          setComparison(data);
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
  }, [selectedTaskId, refreshTick]);

  if (tasks.length === 0) {
    return (
      <section className="panel" aria-labelledby="comparison-heading">
        <div className="panel-header">
          <div>
            <h1 id="comparison-heading" className="panel-title">
              跟单对比
            </h1>
            <p className="panel-subtitle">
              对比 Leader 仓位、目标仓位与 Follower 实际仓位，锁定币种会明确标注且不执行调仓。
            </p>
          </div>
        </div>
        <EmptyState
          title="还没有跟单任务"
          hint="创建任务后，这里会显示按币种汇总的 Leader / 目标 / 实际仓位对比。"
          action={
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onGoToTasks}
            >
              去创建任务
            </button>
          }
        />
      </section>
    );
  }

  const selectedTask =
    tasks.find((task) => task.id === selectedTaskId) ?? null;

  return (
    <section className="panel" aria-labelledby="comparison-heading">
      <div className="panel-header">
        <div>
          <h1 id="comparison-heading" className="panel-title">
            跟单对比
          </h1>
          <p className="panel-subtitle">
            集合为 Leader 主永续持仓、跟随集合与锁定集合的并集，每 5 秒刷新。
          </p>
        </div>
        <div className="header-controls">
          <div className="field field-inline">
            <label htmlFor="comparison-task">选择任务</label>
            <select
              id="comparison-task"
              value={selectedTaskId ?? ""}
              onChange={(event) => {
                setSelectedTaskId(Number(event.target.value));
                setComparison(null);
                setError(null);
              }}
            >
              {tasks.map((task) => (
                <option key={task.id} value={task.id}>
                  #{task.id} · {task.walletName}
                </option>
              ))}
            </select>
          </div>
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

      {selectedTask ? (
        <div className="context-bar">
          <div className="context-item">
            <span className="context-label">任务</span>
            <span>
              #{selectedTask.id} · {selectedTask.walletName}
            </span>
          </div>
          <div className="context-item">
            <span className="context-label">模式</span>
            <span>{sidebarModeLabel(selectedTask.mode)}</span>
          </div>
          <div className="context-item">
            <span className="context-label">状态</span>
            <StatusBadge
              tone={
                selectedTask.status === "running"
                  ? "running"
                  : selectedTask.status === "paused"
                    ? "paused"
                    : selectedTask.status === "closing"
                      ? "closing"
                      : "stopped"
              }
            >
              {selectedTask.status === "running"
                ? "运行中"
                : selectedTask.status === "paused"
                  ? "已暂停"
                  : selectedTask.status === "closing"
                    ? "平仓中"
                    : "已停止"}
            </StatusBadge>
          </div>
          <div className="context-item context-wide">
            <span className="context-label">Leader</span>
            <code className="mono" title={selectedTask.leaderAddress}>
              {selectedTask.leaderAddress}
            </code>
          </div>
          <div className="context-item">
            <span className="context-label">
              {selectedTask.sizingMode === "equity_ratio" ? "风险系数" : "比例"}
            </span>
            <span>
              {selectedTask.ratio}
              {comparison?.effectiveRatio &&
              selectedTask.sizingMode === "equity_ratio"
                ? `（当前有效 ${comparison.effectiveRatio}）`
                : ""}
            </span>
          </div>
        </div>
      ) : null}

      {error ? (
        <Alert tone={comparison ? "warning" : "error"}>
          {comparison ? "刷新失败，显示上次对比数据：" : "加载对比失败："}
          {error}
        </Alert>
      ) : null}

      {loading && comparison === null ? (
        <p className="loading-text">正在加载对比数据…</p>
      ) : comparison ? (
        <>
          <p className="updated-line">
            最近更新：{formatDateTime(comparison.updatedAt)} · 锁定币种仅展示，不执行任何调仓
          </p>
          {comparison.rows.length === 0 ? (
            <EmptyState
              title="暂无可对比币种"
              hint="Leader 当前无主永续持仓，且没有跟随或锁定币种。"
            />
          ) : (
            <div
              className="table-wrap"
              tabIndex={0}
              role="region"
              aria-label="跟单对比"
            >
              <table>
                <thead>
                  <tr>
                    <th>币种</th>
                    <th>Leader 仓位</th>
                    <th>目标仓位</th>
                    <th>Follower 实际仓位</th>
                    <th>偏差</th>
                    <th>状态 / 标记</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.rows.map((row) => {
                    const unavailable = row.targetReason !== "ok";
                    return (
                      <tr
                        key={row.coin}
                        className={row.isLocked ? "row-locked" : undefined}
                      >
                        <td className="mono strong">
                          {row.coin}
                          {row.isLocked ? (
                            <span className="lock-dot" aria-hidden="true">
                              ●
                            </span>
                          ) : null}
                        </td>
                        <td className="num">{row.leaderPos}</td>
                        <td className="num">
                          {row.isLocked ? (
                            <span className="unavailable-value">不适用（锁定）</span>
                          ) : unavailable || row.targetPos === null ? (
                            <span className="unavailable-value">不可用</span>
                          ) : (
                            row.targetPos
                          )}
                        </td>
                        <td className="num">{row.followerPos}</td>
                        <td className="num">
                          {row.isLocked ? (
                            <span className="unavailable-value">不适用</span>
                          ) : unavailable || row.delta === null ? (
                            <span className="unavailable-value">不可用</span>
                          ) : (
                            formatSigned(row.delta)
                          )}
                        </td>
                        <td>
                          {row.isLocked ? (
                            <span className="badge badge-locked">
                              {rowStatusLabel(row)}
                            </span>
                          ) : unavailable ? (
                            <span className="badge badge-warning">
                              {rowStatusLabel(row)}
                            </span>
                          ) : (
                            <span
                              className={
                                row.isFollowed
                                  ? "badge badge-neutral"
                                  : "badge badge-paused"
                              }
                            >
                              {rowStatusLabel(row)}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
