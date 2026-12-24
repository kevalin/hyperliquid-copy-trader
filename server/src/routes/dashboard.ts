import type { FastifyInstance } from "fastify";

import { HttpError } from "../http/errors.js";
import type { DashboardService } from "../services/dashboardService.js";

function parseId(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) {
    throw new HttpError(400, "INVALID_ID", "Invalid wallet id");
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id)) {
    throw new HttpError(400, "INVALID_ID", "Invalid wallet id");
  }
  return id;
}

function parseOptionalInt(
  value: unknown,
  field: string,
): number | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} must be an integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} is out of range`);
  }
  return parsed;
}

export function registerDashboardRoutes(
  app: FastifyInstance,
  dashboard: DashboardService,
): void {
  app.get("/api/wallets/:id/dashboard", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    return dashboard.getDashboard(id);
  });

  app.get("/api/wallets/:id/fills", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    const query = (request.query ?? {}) as Record<string, unknown>;
    return dashboard.getFills(id, {
      page: parseOptionalInt(query.page, "page"),
      pageSize: parseOptionalInt(query.pageSize, "pageSize"),
      startTime: parseOptionalInt(query.startTime, "startTime"),
      endTime: parseOptionalInt(query.endTime, "endTime"),
    });
  });
}
