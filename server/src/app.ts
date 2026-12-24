import { existsSync } from "node:fs";
import { join } from "node:path";

import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";

import type { AppContext } from "./context.js";
import { TaskLifecycleError } from "./engine/taskLifecycle.js";
import { HttpError } from "./http/errors.js";
import { registerSecurity } from "./http/security.js";
import {
  registerComparisonRoutes,
  registerLogRoutes,
} from "./routes/comparisonLogs.js";
import { registerDashboardRoutes } from "./routes/dashboard.js";
import { registerEmergencyRoutes } from "./routes/emergency.js";
import { registerQualityRoutes } from "./routes/quality.js";
import { registerTaskRoutes } from "./routes/tasks.js";
import { registerWalletRoutes } from "./routes/wallets.js";

export interface BuildAppOptions {
  readonly context?: AppContext | undefined;
  readonly accessPassword?: string | undefined;
  readonly now?: (() => number) | undefined;
  readonly allowedHosts?: readonly string[] | undefined;
  readonly maxAuthFailures?: number | undefined;
  readonly webRoot?: string | undefined;
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: false });

  registerSecurity(app, {
    accessPassword: options.accessPassword,
    now: options.now,
    allowedHosts: options.allowedHosts,
    maxAuthFailures: options.maxAuthFailures,
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.status(404).send({
      error: { code: "NOT_FOUND", message: "Not found" },
    });
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      const body: {
        error: { code: string; message: string; details?: unknown };
      } = {
        error: { code: error.code, message: error.message },
      };
      if (error.details !== undefined) {
        body.error.details = error.details;
      }
      reply.status(error.statusCode).send(body);
      return;
    }
    if (error instanceof TaskLifecycleError) {
      const statusCode =
        error.code === "NOT_FOUND"
          ? 404
          : error.code === "CONFLICT"
            ? 409
            : 502;
      reply.status(statusCode).send({
        error: {
          code:
            error.code === "LEADER_FETCH_FAILED"
              ? "LEADER_FETCH_FAILED"
              : error.code,
          message: error.message,
        },
      });
      return;
    }
    const maybeError = error as { statusCode?: unknown } | null;
    if (
      maybeError &&
      typeof maybeError.statusCode === "number" &&
      maybeError.statusCode >= 400 &&
      maybeError.statusCode < 500
    ) {
      reply.status(maybeError.statusCode).send({
        error: { code: "BAD_REQUEST", message: "Bad request" },
      });
      return;
    }
    reply.status(500).send({
      error: { code: "INTERNAL_ERROR", message: "Internal server error" },
    });
  });

  app.get("/api/health", async () => ({ status: "ok" }));

  if (options.webRoot && existsSync(join(options.webRoot, "index.html"))) {
    app.register(fastifyStatic, {
      root: options.webRoot,
      prefix: "/",
      decorateReply: false,
    });
  }

  if (options.context) {
    registerWalletRoutes(app, options.context.wallets);
    registerTaskRoutes(app, options.context.tasks);
    registerDashboardRoutes(app, options.context.dashboard);
    registerComparisonRoutes(app, options.context.comparison);
    registerLogRoutes(app, options.context.logs);
    registerEmergencyRoutes(app, options.context.emergency);
    registerQualityRoutes(app, options.context.quality);
  }

  return app;
}
