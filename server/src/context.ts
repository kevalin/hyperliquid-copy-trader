import type { AppDatabase } from "./db/index.js";
import { AlertNotifier } from "./alerts/alertNotifier.js";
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
import { ComparisonService } from "./services/comparisonService.js";
import { ExecutionLogService } from "./services/executionLogService.js";
import { EmergencyService } from "./services/emergencyService.js";
import { QualityService } from "./services/qualityService.js";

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
  readonly alerts?: AlertNotifier | undefined;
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
  readonly comparison: ComparisonService;
  readonly logs: ExecutionLogService;
  readonly emergency: EmergencyService;
  readonly quality: QualityService;
  readonly alerts: AlertNotifier;
}

export function createAppContext(options: AppContextOptions): AppContext {
  const alerts = options.alerts ?? new AlertNotifier();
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
    alerts,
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
  const comparison = new ComparisonService({
    exchange: options.exchange,
    market: options.market,
    tasks,
    lifecycle,
    now: options.now,
  });
  const logs = new ExecutionLogService(options.db);
  const emergency = new EmergencyService({
    db: options.db,
    lifecycle,
  });
  const quality = new QualityService({
    db: options.db,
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
    comparison,
    logs,
    emergency,
    quality,
    alerts,
  };
}
