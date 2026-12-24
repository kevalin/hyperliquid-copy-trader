import { useCallback, useEffect, useState } from "react";

import { api, friendlyError, type CopyTask, type QualityView } from "../api";
import { formatDateTime, formatLatency } from "../format";
import { Alert, EmptyState, PageIcon } from "../ui";

const QUALITY_POLL_MS = 8_000;
const LOW_SAMPLE_THRESHOLD = 10;

interface QualityPanelProps {
  readonly tasks: CopyTask[];
  readonly onGoToTasks: () => void;
}

function formatFillRate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "—";
  }
  return `${(value * 100).toFixed(1)}%`;
}

function formatSlippage(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "—";
  }
  return `${value.toFixed(2)} bps`;
}

function taskStatusLabel(status: string): string {
  switch (status) {
    case "running":
      return "运行中";
    case "paused":
      return "已暂停";
    case "closing":
      return "平仓中";
    case "stopped":
      return "已停止";
    default:
      return status;
  }
}

export function QualityPanel({ tasks, onGoToTasks }: QualityPanelProps) {
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [quality, setQuality] = useState<QualityView | null>(null);
  const [initialLoading, setInitialLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (tasks.length === 0) {
      setSelectedTaskId(null);
      setQuality(null);
      return;
    }
    if (
      selectedTaskId === null ||
      !tasks.some((task) => task.id === selectedTaskId)
    ) {
      setSelectedTaskId(tasks[0]?.id ?? null);
    }
  }, [tasks, selectedTaskId]);

  const loadQuality = useCallback(
    async (taskId: number, mode: "initial" | "refresh") => {
      if (mode === "initial") {
        setInitialLoading(true);
      } else {
        setRefreshing(true);
      }
      try {
        const result = await api.getQuality(taskId);
        setQuality(result);
        setError(null);
      } catch (caught) {
        // Keep the previous snapshot visible when a background refresh fails.
        setError(friendlyError(caught));
      } finally {
        if (mode === "initial") {
          setInitialLoading(false);
        } else {
          setRefreshing(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (selectedTaskId === null) {
      setQuality(null);
      setError(null);
      setInitialLoading(false);
      setRefreshing(false);
      return;
    }
    let cancelled = false;
    setError(null);
    setInitialLoading(true);
    const load = async (mode: "initial" | "refresh") => {
      try {
        const result = await api.getQuality(selectedTaskId);
        if (!cancelled) {
          setQuality(result);
          setError(null);
        }
      } catch (caught) {
        if (!cancelled) {
          setError(friendlyError(caught));
        }
      } finally {
        if (!cancelled) {
          if (mode === "initial") {
            setInitialLoading(false);
          } else {
            setRefreshing(false);
          }
        }
      }
    };
    void load("initial");
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        return;
      }
      void load("refresh");
    }, QUALITY_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedTaskId]);

  const selectedTask = tasks.find((task) => task.id === selectedTaskId) ?? null;
  const qualityTask =
    quality !== null
      ? (tasks.find((task) => task.id === quality.taskId) ?? selectedTask)
      : selectedTask;
  const lowSample =
    quality !== null && quality.sampleSize < LOW_SAMPLE_THRESHOLD;

  return (
    <section className="panel" aria-labelledby="quality-heading">
      <div className="panel-header">
        <div className="panel-heading">
          <PageIcon name="quality" />
          <div className="panel-heading-copy">
            <h1 id="quality-heading" className="panel-title">
              跟单质量
            </h1>
            <p className="panel-subtitle">
              基于历史执行日志聚合成交率、滑点与延迟；样本少于 {LOW_SAMPLE_THRESHOLD}{" "}
              条时仅供参考，数据每 8 秒自动刷新。
            </p>
          </div>
        </div>
        <div className="header-controls">
          <div className="field field-inline">
            <label htmlFor="quality-task">跟单任务</label>
            <select
              id="quality-task"
              value={selectedTaskId ?? ""}
              onChange={(event) => {
                const value = Number(event.target.value);
                setSelectedTaskId(Number.isFinite(value) && value > 0 ? value : null);
              }}
              disabled={tasks.length === 0}
            >
              {tasks.length === 0 ? <option value="">暂无任务</option> : null}
              {tasks.map((task) => (
                <option key={task.id} value={task.id}>
                  #{task.id} {task.walletName} → {task.leaderAddress.slice(0, 6)}…
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              if (selectedTaskId !== null) {
                void loadQuality(selectedTaskId, "refresh");
              }
            }}
            disabled={selectedTaskId === null || initialLoading || refreshing}
          >
            {refreshing ? "刷新中…" : "刷新"}
          </button>
        </div>
      </div>

      {tasks.length === 0 ? (
        <EmptyState
          title="请先创建跟单任务"
          hint="质量统计依赖任务的历史执行日志。"
          action={
            <button
              type="button"
              className="btn btn-secondary"
              onClick={onGoToTasks}
            >
              去查看任务
            </button>
          }
        />
      ) : null}

      {error ? (
        <Alert
          tone="error"
          action={
            selectedTaskId !== null ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void loadQuality(selectedTaskId, "refresh")}
                disabled={refreshing}
              >
                重试
              </button>
            ) : undefined
          }
        >
          加载质量数据失败：{error}
          {quality !== null ? "（已保留上次成功加载的数据）" : ""}
        </Alert>
      ) : null}

      {initialLoading && quality === null ? (
        <p className="loading-text">正在加载质量数据…</p>
      ) : null}

      {quality !== null ? (
        <>
          {lowSample ? (
            <Alert tone="info">
              当前样本仅 {quality.sampleSize} 条（少于 {LOW_SAMPLE_THRESHOLD}{" "}
              条），成交率、滑点与延迟分位数仅供参考。
            </Alert>
          ) : null}

          <div className="quality-groups">
            <section
              className="quality-group"
              aria-labelledby="quality-exec-heading"
            >
              <h2 id="quality-exec-heading" className="quality-group-title">
                执行结果
              </h2>
              <div className="metric-grid quality-metrics quality-exec-grid">
                <div className="metric metric-primary">
                  <span className="metric-label">成交率</span>
                  <span className="metric-value metric-value-primary">
                    {formatFillRate(quality.fillRate)}
                  </span>
                  <span className="metric-sub">
                    成交 {quality.filledCount + quality.partialCount} / 下单{" "}
                    {quality.orderAttempts}
                  </span>
                </div>
                <div className="metric">
                  <span className="metric-label">样本数</span>
                  <span className="metric-value">{quality.sampleSize}</span>
                  <span className="metric-sub">
                    跳过 {quality.skippedCount} 条（不计入成交率分母）
                  </span>
                </div>
                <div className="metric">
                  <span className="metric-label">成交 / 失败 / 跳过</span>
                  <span className="metric-value metric-value-small">
                    成交 {quality.filledCount} · 部分 {quality.partialCount} · 失败{" "}
                    {quality.failedCount}
                  </span>
                  <span className="metric-sub">
                    跳过 {quality.skippedCount} 条不计入成交率
                  </span>
                </div>
              </div>
            </section>

            <section
              className="quality-group"
              aria-labelledby="quality-fill-heading"
            >
              <h2 id="quality-fill-heading" className="quality-group-title">
                成交质量
              </h2>
              <div className="metric-grid quality-metrics quality-fill-grid">
                <div className="metric">
                  <span className="metric-label">平均滑点</span>
                  <span className="metric-value">
                    {formatSlippage(quality.avgSlippageBps)}
                  </span>
                  <span className="metric-sub">仅统计非空滑点样本</span>
                </div>
                <div className="metric">
                  <span className="metric-label">平均延迟</span>
                  <span className="metric-value">
                    {formatLatency(quality.avgLatencyMs)}
                  </span>
                  <span className="metric-sub">平均单次执行延迟</span>
                </div>
                <div className="metric">
                  <span className="metric-label">P50 延迟</span>
                  <span className="metric-value">
                    {formatLatency(quality.p50LatencyMs)}
                  </span>
                  <span className="metric-sub">最近秩 50% 分位</span>
                </div>
                <div className="metric">
                  <span className="metric-label">P95 延迟</span>
                  <span className="metric-value">
                    {formatLatency(quality.p95LatencyMs)}
                  </span>
                  <span className="metric-sub">最近秩 95% 分位</span>
                </div>
              </div>
            </section>
          </div>

          <p className="updated-line quality-meta">
            统计范围：{formatDateTime(quality.windowStart)} 至{" "}
            {formatDateTime(quality.windowEnd)} · 最近日志时间：{" "}
            {formatDateTime(quality.latestLogAt)} · 统计刷新时间：{" "}
            {formatDateTime(quality.updatedAt)}
            {qualityTask
              ? ` · 任务 #${qualityTask.id} · ${qualityTask.walletName} · 当前任务状态：${taskStatusLabel(qualityTask.status)}`
              : ` · 任务 #${quality.taskId}`}
          </p>
        </>
      ) : null}
    </section>
  );
}
