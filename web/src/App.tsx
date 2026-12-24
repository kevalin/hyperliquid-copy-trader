import { useCallback, useEffect, useRef, useState } from "react";

import {
  api,
  friendlyError,
  type CopyTask,
  type KillAllResult,
  type Wallet,
} from "./api";
import { ComparisonPanel } from "./panels/ComparisonPanel";
import { DashboardPanel } from "./panels/DashboardPanel";
import { LogsPanel } from "./panels/LogsPanel";
import { QualityPanel } from "./panels/QualityPanel";
import { TasksPanel } from "./panels/TasksPanel";
import { WalletsPanel } from "./panels/WalletsPanel";
import { Alert } from "./ui";

type TabId = "wallets" | "tasks" | "dashboard" | "comparison" | "logs" | "quality";

const TABS: ReadonlyArray<{ readonly id: TabId; readonly label: string }> = [
  { id: "wallets", label: "钱包" },
  { id: "tasks", label: "任务" },
  { id: "dashboard", label: "看板" },
  { id: "comparison", label: "对比" },
  { id: "quality", label: "质量" },
  { id: "logs", label: "日志" },
];

const REFERENCE_POLL_MS = 10_000;
const HEALTH_POLL_MS = 10_000;

function killStatusLabel(status: string): string {
  switch (status) {
    case "stopped":
      return "已停止";
    case "closing":
      return "平仓中";
    case "error":
      return "请求失败";
    default:
      return status;
  }
}

export function App() {
  const [tab, setTab] = useState<TabId>("wallets");
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [tasks, setTasks] = useState<CopyTask[]>([]);
  const [referenceLoading, setReferenceLoading] = useState(true);
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [health, setHealth] = useState<"checking" | "online" | "offline">(
    "checking",
  );
  const [killOpen, setKillOpen] = useState(false);
  const [killBusy, setKillBusy] = useState(false);
  const [killError, setKillError] = useState<string | null>(null);
  const [killResult, setKillResult] = useState<KillAllResult | null>(null);
  const killCancelRef = useRef<HTMLButtonElement | null>(null);
  const killTriggerRef = useRef<HTMLButtonElement | null>(null);
  const killDialogRef = useRef<HTMLDivElement | null>(null);
  const activeTasks = tasks.filter(
    (task) => task.status === "running" || task.status === "paused",
  );
  const activeRunning = activeTasks.filter(
    (task) => task.status === "running",
  ).length;
  const activePaused = activeTasks.length - activeRunning;

  const refreshReference = useCallback(async () => {
    try {
      const [walletResult, taskResult] = await Promise.all([
        api.listWallets(),
        api.listTasks(),
      ]);
      setWallets(walletResult.wallets);
      setTasks(taskResult.tasks);
      setReferenceError(null);
    } catch (caught) {
      setReferenceError(friendlyError(caught));
    } finally {
      setReferenceLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshReference();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        return;
      }
      void refreshReference();
    }, REFERENCE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refreshReference]);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        await api.health();
        if (!cancelled) {
          setHealth("online");
        }
      } catch {
        if (!cancelled) {
          setHealth("offline");
        }
      }
    };
    void check();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") {
        return;
      }
      void check();
    }, HEALTH_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!killOpen) {
      return;
    }
    const active = document.activeElement;
    const opener =
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement
        ? active
        : killTriggerRef.current;
    killCancelRef.current?.focus();
    return () => {
      const target =
        opener && document.contains(opener) ? opener : killTriggerRef.current;
      target?.focus();
    };
  }, [killOpen]);

  useEffect(() => {
    if (!killOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (!killBusy) {
          event.preventDefault();
          setKillOpen(false);
        }
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const dialog = killDialogRef.current;
      if (!dialog) {
        return;
      }
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        return;
      }
      if (event.shiftKey) {
        if (document.activeElement === first || !dialog.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [killOpen, killBusy]);

  useEffect(() => {
    if (killOpen || killResult === null) {
      return;
    }
    // Result is surfaced in a dismissible alert; refresh tasks immediately.
    void refreshReference();
  }, [killOpen, killResult, refreshReference]);

  function openKillDialog() {
    setKillError(null);
    setKillResult(null);
    setKillOpen(true);
  }

  async function confirmKillAll() {
    if (killBusy) {
      return;
    }
    setKillBusy(true);
    setKillError(null);
    try {
      const result = await api.killAll();
      setKillResult(result);
      setKillOpen(false);
      await refreshReference();
    } catch (caught) {
      setKillError(friendlyError(caught));
    } finally {
      setKillBusy(false);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                focusable="false"
              >
                <path d="M4 8h3" />
                <path d="M7 8c2.2-.8 4.1-1.7 5.6-3.3" />
                <path d="M7 8c1.9 1.1 3.1 2.4 4.1 4.4" />
                <circle cx="3.7" cy="8" r="1.7" fill="currentColor" stroke="none" />
              </svg>
            </span>
            <div>
              <p className="brand-title">Hyperliquid 跟单控制台</p>
              <p className="brand-subtitle">个人版永续合约跟单 · 本地运行</p>
            </div>
          </div>
          <nav className="nav" aria-label="控制台导航" role="tablist">
            {TABS.map((item) => (
              <button
                key={item.id}
                id={`tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                aria-controls={`panel-${item.id}`}
                className={tab === item.id ? "nav-tab nav-tab-active" : "nav-tab"}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>
          <div className="topbar-actions">
            <button
              ref={killTriggerRef}
              type="button"
              className="btn btn-danger btn-sm topbar-emergency"
              onClick={openKillDialog}
            >
              紧急全停
            </button>
            <span
              className={`health health-${health}`}
              role="status"
              aria-live="polite"
            >
              <span className="health-dot" aria-hidden="true" />
              {health === "online"
                ? "服务在线"
                : health === "offline"
                  ? "服务离线"
                  : "检查中"}
            </span>
          </div>
        </div>
      </header>

      <main className="main">
        {referenceError ? (
          <Alert
            tone="warning"
            action={
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void refreshReference()}
              >
                重试
              </button>
            }
          >
            加载钱包与任务列表失败：{referenceError}
          </Alert>
        ) : null}

        {killResult ? (
          <Alert
            tone={killResult.failed > 0 ? "warning" : "success"}
            action={
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setKillResult(null)}
              >
                关闭
              </button>
            }
          >
            <div>
              {killResult.total === 0
                ? "紧急全停完成：当前没有运行中或已暂停的任务。"
                : killResult.failed === 0
                  ? `紧急全停完成：共 ${killResult.total} 个任务，全部已停止并平仓。`
                  : `紧急全停完成：成功 ${killResult.succeeded} 个，失败 ${killResult.failed} 个（共 ${killResult.total} 个）。`}
            </div>
            {killResult.results.some(
              (item) => item.status !== "stopped" || item.closeError !== null,
            ) ? (
              <ul className="kill-result-list">
                {killResult.results
                  .filter(
                    (item) =>
                      item.status !== "stopped" || item.closeError !== null,
                  )
                  .map((item) => (
                    <li key={item.taskId}>
                      任务 #{item.taskId}：{killStatusLabel(item.status)}
                      {item.closeError
                        ? ` — ${item.closeError}`
                        : item.error
                          ? ` — ${item.error}`
                          : ""}
                    </li>
                  ))}
              </ul>
            ) : null}
          </Alert>
        ) : null}

        <div
          id={`panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`tab-${tab}`}
        >
          {tab === "wallets" ? (
            <WalletsPanel
              wallets={wallets}
              loading={referenceLoading}
              refreshReference={refreshReference}
            />
          ) : null}
          {tab === "tasks" ? (
            <TasksPanel
              wallets={wallets}
              tasks={tasks}
              loading={referenceLoading}
              refreshReference={refreshReference}
              onGoToWallets={() => setTab("wallets")}
            />
          ) : null}
          {tab === "dashboard" ? (
            <DashboardPanel
              wallets={wallets}
              onGoToWallets={() => setTab("wallets")}
            />
          ) : null}
          {tab === "comparison" ? (
            <ComparisonPanel
              tasks={tasks}
              onGoToTasks={() => setTab("tasks")}
            />
          ) : null}
          {tab === "logs" ? <LogsPanel tasks={tasks} wallets={wallets} /> : null}
          {tab === "quality" ? (
            <QualityPanel
              tasks={tasks}
              onGoToTasks={() => setTab("tasks")}
            />
          ) : null}
        </div>

        <footer className="footer">
          私钥仅在保存时加密落库，不会回显到页面、接口或日志。请通过本机地址访问并妥善保管
          .env 与 data 目录。
        </footer>
      </main>

      {killOpen ? (
        <div
          className="modal-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget && !killBusy) {
              setKillOpen(false);
            }
          }}
        >
          <div
            ref={killDialogRef}
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="kill-dialog-title"
            aria-describedby="kill-dialog-description"
            tabIndex={-1}
          >
            <div className="modal-heading">
              <h2 id="kill-dialog-title" className="modal-title">
                紧急全停并平仓
              </h2>
              <span className="badge badge-closing">二次确认</span>
            </div>
            <p id="kill-dialog-description" className="modal-text">
              将立即对所有运行中和已暂停的跟单任务发起停止并平仓；每个跟随币种最多尝试
              3 次 reduceOnly 平仓。该操作会真实下单平掉跟随仓位，且无法撤销。
            </p>
            <p className="modal-summary">
              {activeTasks.length > 0
                ? `当前受影响任务 ${activeTasks.length} 个（运行中 ${activeRunning} 个，已暂停 ${activePaused} 个）。`
                : "当前没有运行中或已暂停的任务；确认后仅返回空结果。"}
            </p>
            {killError ? <Alert tone="error">{killError}</Alert> : null}
            <div className="modal-actions">
              <button
                ref={killCancelRef}
                type="button"
                className="btn btn-secondary"
                onClick={() => setKillOpen(false)}
                disabled={killBusy}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger-solid"
                onClick={() => void confirmKillAll()}
                disabled={killBusy}
              >
                {killBusy ? "正在全停并平仓…" : "确认紧急全停"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
