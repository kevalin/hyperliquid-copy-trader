import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

const config = loadConfig();
const logger = createLogger();

try {
  const dataDir = resolve(process.cwd(), "data");
  const { key } = await initializeMasterKey({
    dataDir,
    envKey: config.encryptionKey,
  });
  const db = new AppDatabase(join(dataDir, "app.db"));
  const nonceManager = new NonceManager();
  const exchange = createHlAdapter({
    network: config.hlNetwork,
    timeoutMs: 9_000,
    nonceManager,
  });
  const market = new MarketCache(exchange);
  const context = createAppContext({
    db,
    exchange,
    market,
    masterKey: key,
  });

  const startup = new StartupService({
    db,
    lifecycle: context.lifecycle,
  });
  const runtime = new CopyRuntime({
    db,
    lifecycle: context.lifecycle,
    hubOptions: { network: config.hlNetwork },
    log: (level, message, context) => {
      const payload = context ?? {};
      if (level === "error") {
        logger.error(payload, message);
      } else if (level === "warn") {
        logger.warn(payload, message);
      } else {
        logger.info(payload, message);
      }
    },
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
  await runtime.start();

  const webRoot = fileURLToPath(new URL("../../web/dist", import.meta.url));
  const app = buildApp({
    context,
    accessPassword: config.accessPassword,
    allowedHosts: [config.host],
    webRoot,
  });

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.info({ signal }, "server shutting down");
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
