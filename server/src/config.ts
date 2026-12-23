import { z } from "zod";

export type HlNetwork = "mainnet" | "testnet";

export interface AppConfig {
  readonly hlNetwork: HlNetwork;
  readonly host: string;
  readonly port: number;
  readonly encryptionKey: string | undefined;
  readonly accessPassword: string | undefined;
  readonly telegramBotToken: string | undefined;
  readonly telegramChatId: string | undefined;
  readonly alertWebhookUrl: string | undefined;
  readonly alertTimeoutMs: number;
  readonly alertThrottleMs: number;
  readonly backupDir: string | undefined;
  readonly backupRetentionDays: number;
  readonly backupIntervalMs: number;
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
  TELEGRAM_BOT_TOKEN: z.preprocess(blankToUndefined, z.string().optional()),
  TELEGRAM_CHAT_ID: z.preprocess(blankToUndefined, z.string().optional()),
  ALERT_WEBHOOK_URL: z.preprocess(
    blankToUndefined,
    z.string().url("must be a valid URL").optional(),
  ),
  ALERT_TIMEOUT_MS: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().min(100).max(30_000).default(3_000),
  ),
  ALERT_THROTTLE_MS: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().min(0).max(3_600_000).default(60_000),
  ),
  BACKUP_DIR: z.preprocess(blankToUndefined, z.string().optional()),
  BACKUP_RETENTION_DAYS: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().min(1).max(365).default(7),
  ),
  BACKUP_INTERVAL_MS: z.preprocess(
    blankToUndefined,
    z.coerce.number().int().min(1_000).max(86_400_000).default(3_600_000),
  ),
});

const fieldErrorMessages: Record<string, string> = {
  HL_NETWORK: "must be mainnet or testnet",
  HOST: "must be a non-empty host without whitespace",
  PORT: "must be an integer between 1 and 65535",
  ENCRYPTION_KEY: "must be 64 hexadecimal characters",
  ACCESS_PASSWORD: "must be a string",
  TELEGRAM_BOT_TOKEN: "must be a string",
  TELEGRAM_CHAT_ID: "must be a string",
  ALERT_WEBHOOK_URL: "must be a valid URL",
  ALERT_TIMEOUT_MS: "must be an integer between 100 and 30000",
  ALERT_THROTTLE_MS: "must be an integer between 0 and 3600000",
  BACKUP_DIR: "must be a string",
  BACKUP_RETENTION_DAYS: "must be an integer between 1 and 365",
  BACKUP_INTERVAL_MS: "must be an integer between 1000 and 86400000",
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
    telegramBotToken: parsed.data.TELEGRAM_BOT_TOKEN,
    telegramChatId: parsed.data.TELEGRAM_CHAT_ID,
    alertWebhookUrl: parsed.data.ALERT_WEBHOOK_URL,
    alertTimeoutMs: parsed.data.ALERT_TIMEOUT_MS,
    alertThrottleMs: parsed.data.ALERT_THROTTLE_MS,
    backupDir: parsed.data.BACKUP_DIR,
    backupRetentionDays: parsed.data.BACKUP_RETENTION_DAYS,
    backupIntervalMs: parsed.data.BACKUP_INTERVAL_MS,
  };
}
