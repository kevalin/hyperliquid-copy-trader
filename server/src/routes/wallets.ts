import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { HttpError } from "../http/errors.js";
import type { WalletService } from "../services/walletService.js";

const createWalletSchema = z
  .object({
    name: z.string(),
    address: z.string(),
    privateKey: z.string(),
  })
  .strict();

const updateWalletSchema = z
  .object({
    name: z.string().optional(),
    address: z.string().optional(),
    privateKey: z.string().optional(),
  })
  .strict();

function validationError(error: z.ZodError): HttpError {
  return new HttpError(
    400,
    "VALIDATION_ERROR",
    "Invalid wallet payload",
    {
      fields: error.issues.map((issue) => issue.path.join(".")),
    },
  );
}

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

export function registerWalletRoutes(
  app: FastifyInstance,
  wallets: WalletService,
): void {
  app.get("/api/wallets", async () => ({
    wallets: wallets.listWallets(),
  }));

  app.get("/api/wallets/:id", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    return wallets.getWallet(id);
  });

  app.post("/api/wallets", async (request, reply) => {
    const parsed = createWalletSchema.safeParse(request.body);
    if (!parsed.success) {
      throw validationError(parsed.error);
    }
    const wallet = await wallets.createWallet(parsed.data);
    reply.status(201);
    return wallet;
  });

  app.patch("/api/wallets/:id", async (request) => {
    const id = parseId((request.params as { id?: unknown }).id);
    const parsed = updateWalletSchema.safeParse(request.body);
    if (!parsed.success) {
      throw validationError(parsed.error);
    }
    return wallets.updateWallet(id, parsed.data);
  });

  app.delete("/api/wallets/:id", async (request, reply) => {
    const id = parseId((request.params as { id?: unknown }).id);
    await wallets.deleteWallet(id);
    reply.status(204).send();
  });
}
