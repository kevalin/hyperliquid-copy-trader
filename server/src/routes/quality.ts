import type { FastifyInstance } from "fastify";

import { HttpError } from "../http/errors.js";
import type { QualityService } from "../services/qualityService.js";

function parseId(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) {
    throw new HttpError(400, "INVALID_ID", "Invalid task id");
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id)) {
    throw new HttpError(400, "INVALID_ID", "Invalid task id");
  }
  return id;
}

export function registerQualityRoutes(
  app: FastifyInstance,
  quality: QualityService,
): void {
  app.get("/api/tasks/:id/quality", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    return quality.getQuality(id);
  });
}
