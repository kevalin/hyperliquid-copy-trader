import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { HttpError } from "../http/errors.js";
import type {
  CreateTaskInput,
  TaskService,
  UpdateTaskInput,
} from "../services/taskService.js";

const numeric = z.union([
  z.number().finite(),
  z.string().trim().min(1),
]);

const optionalNumeric = z.union([numeric, z.null()]);

const createTaskSchema = z
  .object({
    walletId: z.number().int().positive(),
    leaderAddress: z.string(),
    mode: z.enum(["sync", "new_only"]),
    ratio: numeric,
    maxNotionalUsd: numeric,
    maxLeverage: numeric,
    maxSlippage: numeric.optional(),
    sizingMode: z.enum(["fixed_ratio", "equity_ratio"]).optional(),
    maxTotalNotionalUsd: optionalNumeric.optional(),
    coinWhitelist: z.array(z.string()).nullable().optional(),
    coinBlacklist: z.array(z.string()).nullable().optional(),
    maxPriceDriftPct: optionalNumeric.optional(),
    maxDrawdownPct: optionalNumeric.optional(),
  })
  .strict();

const updateTaskSchema = z
  .object({
    leaderAddress: z.string().optional(),
    mode: z.enum(["sync", "new_only"]).optional(),
    ratio: numeric.optional(),
    maxNotionalUsd: numeric.optional(),
    maxLeverage: numeric.optional(),
    maxSlippage: numeric.optional(),
    sizingMode: z.enum(["fixed_ratio", "equity_ratio"]).optional(),
    maxTotalNotionalUsd: optionalNumeric.optional(),
    coinWhitelist: z.array(z.string()).nullable().optional(),
    coinBlacklist: z.array(z.string()).nullable().optional(),
    maxPriceDriftPct: optionalNumeric.optional(),
    maxDrawdownPct: optionalNumeric.optional(),
  })
  .strict();

const stopTaskSchema = z
  .object({
    closePositions: z.boolean().optional(),
  })
  .strict();

function validationError(error: z.ZodError): HttpError {
  return new HttpError(400, "VALIDATION_ERROR", "Invalid task payload", {
    fields: error.issues.map((issue) => issue.path.join(".")),
  });
}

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

export function registerTaskRoutes(
  app: FastifyInstance,
  tasks: TaskService,
): void {
  app.get("/api/tasks", async () => ({ tasks: tasks.listTasks() }));

  app.get("/api/tasks/:id", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    return tasks.getTask(id);
  });

  app.post("/api/tasks", async (request, reply) => {
    const parsed = createTaskSchema.safeParse(request.body);
    if (!parsed.success) {
      throw validationError(parsed.error);
    }
    const task = await tasks.createTask(parsed.data as CreateTaskInput);
    reply.status(201);
    return task;
  });

  app.patch("/api/tasks/:id", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    const parsed = updateTaskSchema.safeParse(request.body);
    if (!parsed.success) {
      throw validationError(parsed.error);
    }
    return tasks.updateTask(id, parsed.data as UpdateTaskInput);
  });

  app.post("/api/tasks/:id/start", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    return tasks.startTask(id);
  });

  app.post("/api/tasks/:id/pause", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    return tasks.pauseTask(id);
  });

  app.post("/api/tasks/:id/resume", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    return tasks.resumeTask(id);
  });

  app.post("/api/tasks/:id/stop", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    const parsed = stopTaskSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      throw validationError(parsed.error);
    }
    return tasks.stopTask(id, parsed.data.closePositions === true);
  });
}
