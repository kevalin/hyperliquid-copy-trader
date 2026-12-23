import { resolve } from "node:path";

import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { initializeMasterKey } from "./crypto.js";

const config = loadConfig();

try {
  await initializeMasterKey({
    dataDir: resolve(process.cwd(), "data"),
    envKey: config.encryptionKey,
  });

  const app = buildApp();

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    console.log(
      JSON.stringify({
        level: "info",
        time: new Date().toISOString(),
        msg: "server shutting down",
        signal,
      }),
    );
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
  console.log(
    JSON.stringify({
      level: "info",
      time: new Date().toISOString(),
      msg: "server listening",
      hlNetwork: config.hlNetwork,
      host: config.host,
      port: config.port,
    }),
  );
} catch (error) {
  console.error(
    JSON.stringify({
      level: "error",
      time: new Date().toISOString(),
      msg: "server failed to start",
      error: error instanceof Error ? error.message : "unknown error",
    }),
  );
  process.exit(1);
}
