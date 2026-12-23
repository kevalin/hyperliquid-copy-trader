import type { AppDatabase } from "./db/index.js";
import type { ExchangePort } from "./exchange/types.js";
import type { MarketDataSource } from "./engine/taskRunner.js";
import {
  TaskLifecycleService,
  type TaskLifecycleDeps,
} from "./engine/taskLifecycle.js";
import {
  WalletService,
  type WalletServiceDeps,
} from "./services/walletService.js";
import { TaskService } from "./services/taskService.js";
import { DashboardService } from "./services/dashboardService.js";

export interface AppContextOptions {
  readonly db: AppDatabase;
  readonly exchange: ExchangePort;
  readonly market: MarketDataSource;
  readonly masterKey: Buffer;
  readonly now?: (() => number) | undefined;
  readonly sleep?: TaskLifecycleDeps["sleep"];
  readonly settlePollMs?: number | undefined;
  readonly settleTimeoutMs?: number | undefined;
  readonly retryDelayMs?: number | undefined;
  readonly backoff?: TaskLifecycleDeps["backoff"];
}

export interface AppContext {
  readonly db: AppDatabase;
  readonly exchange: ExchangePort;
  readonly market: MarketDataSource;
  readonly masterKey: Buffer;
  readonly wallets: WalletService;
  readonly lifecycle: TaskLifecycleService;
  readonly tasks: TaskService;
  readonly dashboard: DashboardService;
}

export function createAppContext(options: AppContextOptions): AppContext {
  let lifecycle!: TaskLifecycleService;
  const wallets = new WalletService({
    db: options.db,
    exchange: options.exchange,
    masterKey: options.masterKey,
    now: options.now,
    onTaskDeleted: (taskId) => lifecycle.removeRunner(taskId),
  } satisfies WalletServiceDeps);
  lifecycle = new TaskLifecycleService({
    db: options.db,
    exchange: options.exchange,
    market: options.market,
    signerForWallet: (walletId) => wallets.signerForWallet(walletId),
    now: options.now,
    sleep: options.sleep,
    settlePollMs: options.settlePollMs,
    settleTimeoutMs: options.settleTimeoutMs,
    retryDelayMs: options.retryDelayMs,
    backoff: options.backoff,
  });
  const tasks = new TaskService({
    db: options.db,
    exchange: options.exchange,
    wallets,
    lifecycle,
    now: options.now,
  });
  const dashboard = new DashboardService({
    db: options.db,
    exchange: options.exchange,
    market: options.market,
    wallets,
    now: options.now,
  });
  return {
    db: options.db,
    exchange: options.exchange,
    market: options.market,
    masterKey: options.masterKey,
    wallets,
    lifecycle,
    tasks,
    dashboard,
  };
}
