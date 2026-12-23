import { resolve } from "node:path";

import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { initializeMasterKey } from "./crypto.js";
import { createLogger } from "./logger.js";

const config = loadConfig();
const logger = createLogger();

try {
  await initializeMasterKey({
    dataDir: resolve(process.cwd(), "data"),
    envKey: config.encryptionKey,
  });

  const app = buildApp();

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    logger.info({ signal }, "server shutting down");
    await app.close();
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
  logger.error(error instanceof Error ? error : new Error("unknown error"), "server failed to start");
  process.exit(1);
}
