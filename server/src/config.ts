import { z } from "zod";

export type HlNetwork = "mainnet" | "testnet";

export interface AppConfig {
  readonly hlNetwork: HlNetwork;
  readonly host: string;
  readonly port: number;
  readonly encryptionKey: string | undefined;
  readonly accessPassword: string | undefined;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const blankToUndefined = (value: unknown): unknown => {
  if (typeof value !== "string") {
    return value;
  }
  return value.trim() === "" ? undefined : value;
};

const envSchema = z.object({
  HL_NETWORK: z.preprocess(
    blankToUndefined,
    z.enum(["mainnet", "testnet"]).default("mainnet"),
  ),
  HOST: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(/^\S+$/, "must not contain whitespace")
      .default("127.0.0.1"),
  ),
  PORT: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().min(1).max(65535).default(3000),
  ),
  ENCRYPTION_KEY: z.preprocess(
    blankToUndefined,
    z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, "must be 64 hex characters")
      .optional(),
  ),
  ACCESS_PASSWORD: z.preprocess(blankToUndefined, z.string().optional()),
});

const fieldErrorMessages: Record<string, string> = {
  HL_NETWORK: "must be mainnet or testnet",
  HOST: "must be a non-empty host without whitespace",
  PORT: "must be an integer between 1 and 65535",
  ENCRYPTION_KEY: "must be 64 hexadecimal characters",
  ACCESS_PASSWORD: "must be a string",
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const fields = [
      ...new Set(
        parsed.error.issues.map(
          (issue) => String(issue.path[0] ?? "ENV"),
        ),
      ),
    ];
    const messages = fields.map(
      (field) => `${field}: ${fieldErrorMessages[field] ?? "invalid value"}`,
    );
    throw new ConfigError(`Invalid environment configuration: ${messages.join("; ")}`);
  }

  return {
    hlNetwork: parsed.data.HL_NETWORK,
    host: parsed.data.HOST,
    port: parsed.data.PORT,
    encryptionKey: parsed.data.ENCRYPTION_KEY,
    accessPassword: parsed.data.ACCESS_PASSWORD,
  };
}
