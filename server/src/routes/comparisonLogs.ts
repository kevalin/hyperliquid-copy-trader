import type { FastifyInstance } from "fastify";

import { HttpError } from "../http/errors.js";
import type { ComparisonService } from "../services/comparisonService.js";
import type { ExecutionLogService } from "../services/executionLogService.js";

function parseId(value: unknown, label: string): number {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) {
    throw new HttpError(400, "INVALID_ID", `Invalid ${label}`);
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id)) {
    throw new HttpError(400, "INVALID_ID", `Invalid ${label}`);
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

function parseOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "") {
    return undefined;
  }
  return value;
}

export function registerComparisonRoutes(
  app: FastifyInstance,
  comparison: ComparisonService,
): void {
  app.get("/api/tasks/:id/comparison", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id, "task id");
    return comparison.getComparison(id);
  });
}

export function registerLogRoutes(
  app: FastifyInstance,
  logs: ExecutionLogService,
): void {
  app.get("/api/logs", async (request) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    return logs.query({
      taskId: parseOptionalInt(query.taskId, "taskId"),
      walletId: parseOptionalInt(query.walletId, "walletId"),
      coin: parseOptionalString(query.coin),
      result: parseOptionalString(query.result),
      triggerSource: parseOptionalString(query.triggerSource),
      page: parseOptionalInt(query.page, "page"),
      pageSize: parseOptionalInt(query.pageSize, "pageSize"),
    });
  });
}
