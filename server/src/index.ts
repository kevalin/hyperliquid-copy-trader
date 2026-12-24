import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { AlertNotifier } from "./alerts/alertNotifier.js";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createAppContext } from "./context.js";
import { initializeMasterKey } from "./crypto.js";
import { AppDatabase } from "./db/index.js";
import { StartupService } from "./engine/startup.js";
import { CopyRuntime } from "./engine/runtime.js";
import { createHlAdapter } from "./exchange/hlAdapter.js";
import { MarketCache } from "./exchange/marketCache.js";
import { NonceManager } from "./exchange/nonceManager.js";
import { createLogger } from "./logger.js";
import { BackupService } from "./services/backupService.js";
import { WalletHealthMonitor } from "./services/walletHealthMonitor.js";
import { collectStartupWarnings } from "./startupWarnings.js";

const config = loadConfig();
const logger = createLogger();

function log(
  level: "info" | "warn" | "error",
  message: string,
  context?: Record<string, unknown>,
): void {
  const payload = context ?? {};
  if (level === "error") {
    logger.error(payload, message);
  } else if (level === "warn") {
    logger.warn(payload, message);
  } else {
    logger.info(payload, message);
  }
}

function logWarnings(
  target: { warn(context: Record<string, unknown>, message: string): void },
  warnings: ReturnType<typeof collectStartupWarnings>,
): void {
  for (const warning of warnings) {
    target.warn(warning.context, warning.message);
  }
}

try {
  const dataDir = resolve(process.cwd(), "data");
  const masterKey = await initializeMasterKey({
    dataDir,
    envKey: config.encryptionKey,
  });
  logWarnings(
    logger,
    collectStartupWarnings({
      masterKeySource: masterKey.source,
      accessPassword: config.accessPassword,
    }),
  );

  const db = new AppDatabase(join(dataDir, "app.db"));
  const nonceManager = new NonceManager();
  const exchange = createHlAdapter({
    network: config.hlNetwork,
    timeoutMs: 9_000,
    nonceManager,
  });
  const market = new MarketCache(exchange);
  const alerts = new AlertNotifier({
    telegramBotToken: config.telegramBotToken,
    telegramChatId: config.telegramChatId,
    alertWebhookUrl: config.alertWebhookUrl,
    timeoutMs: config.alertTimeoutMs,
    throttleMs: config.alertThrottleMs,
    log,
  });
  const context = createAppContext({
    db,
    exchange,
    market,
    masterKey: masterKey.key,
    alerts,
  });

  const backupDir = config.backupDir
    ? resolve(process.cwd(), config.backupDir)
    : join(dataDir, "backups");
  const backups = new BackupService({
    db,
    backupDir,
    retentionDays: config.backupRetentionDays,
    intervalMs: config.backupIntervalMs,
    log,
  });
  const walletHealth = new WalletHealthMonitor({
    db,
    exchange,
    signerForWallet: (walletId) => context.wallets.signerForWallet(walletId),
    alerts: context.alerts,
    log,
  });

  const startup = new StartupService({
    db,
    lifecycle: context.lifecycle,
  });
  const runtime = new CopyRuntime({
    db,
    lifecycle: context.lifecycle,
    hubOptions: { network: config.hlNetwork },
    priceReference: context.lifecycle.priceReference,
    alerts: context.alerts,
    log,
  });
  const report = await startup.run();
  logger.info(
    {
      processedIntents: report.processedIntentIds.length,
      unresolvedIntents: report.unresolvedIntentIds.length,
      reconciledTasks: report.reconciledTaskIds.length,
      continuedClosingTasks: report.continuedClosingTaskIds.length,
      failures: report.failures.length,
    },
    "startup orchestration completed",
  );
  await backups.start();
  await runtime.start();
  walletHealth.start();

  const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
  const app = buildApp({
    context,
    accessPassword: config.accessPassword,
    allowedHosts: [config.host],
    webRoot,
  });

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.info({ signal }, "server shutting down");
    walletHealth.stop();
    backups.stop();
    await runtime.shutdown();
    await app.close();
    context.lifecycle.shutdown();
    db.close();
    process.exit(0);
  };

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });

  await app.listen({ host: config.host, port: config.port });
  logger.info(
    {
      hlNetwork: config.hlNetwork,
      host: config.host,
      port: config.port,
      alertsEnabled: context.alerts.enabled,
      backupDir,
    },
    "server listening",
  );
} catch (error) {
  logger.error(
    error instanceof Error ? error : new Error("unknown error"),
    "server failed to start",
  );
  process.exit(1);
}
