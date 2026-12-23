import { useCallback, useEffect, useState } from "react";

import {
  api,
  friendlyError,
  type CopyTask,
  type Wallet,
} from "./api";
import { ComparisonPanel } from "./panels/ComparisonPanel";
import { DashboardPanel } from "./panels/DashboardPanel";
import { LogsPanel } from "./panels/LogsPanel";
import { TasksPanel } from "./panels/TasksPanel";
import { WalletsPanel } from "./panels/WalletsPanel";
import { Alert } from "./ui";

type TabId = "wallets" | "tasks" | "dashboard" | "comparison" | "logs";

const TABS: ReadonlyArray<{ readonly id: TabId; readonly label: string }> = [
  { id: "wallets", label: "钱包" },
  { id: "tasks", label: "任务" },
  { id: "dashboard", label: "看板" },
  { id: "comparison", label: "对比" },
  { id: "logs", label: "日志" },
];

const REFERENCE_POLL_MS = 10_000;
const HEALTH_POLL_MS = 10_000;

export function App() {
  const [tab, setTab] = useState<TabId>("wallets");
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [tasks, setTasks] = useState<CopyTask[]>([]);
  const [referenceLoading, setReferenceLoading] = useState(true);
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const [health, setHealth] = useState<"checking" | "online" | "offline">(
    "checking",
  );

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

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              H
            </span>
            <div>
              <p className="brand-title">Hyperliquid 跟单控制台</p>
              <p className="brand-subtitle">个人版永续合约跟单 · 本地运行</p>
            </div>
          </div>
          <div className="topbar-right">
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
        </div>

        <footer className="footer">
          私钥仅在保存时加密落库，不会回显到页面、接口或日志。请通过本机地址访问并妥善保管
          .env 与 data 目录。
        </footer>
      </main>
    </div>
  );
}
