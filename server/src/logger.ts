import pino, {
  type DestinationStream,
  type Logger,
  type LoggerOptions,
} from "pino";

const SENSITIVE_KEY =
  /^(?:private[_-]?key|encrypted[_-]?private[_-]?key|encryption[_-]?key|password|access[_-]?password|secret|token|authorization|cookie|api[_-]?key|signature)$/i;
const HEX_SECRET = /(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/g;
const BEARER_SECRET = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const BASIC_SECRET = /\bBasic\s+[A-Za-z0-9+/=]+/gi;

function scrubString(value: string): string {
  return value
    .replace(HEX_SECRET, "[REDACTED]")
    .replace(BEARER_SECRET, "Bearer [REDACTED]")
    .replace(BASIC_SECRET, "Basic [REDACTED]");
}

export function sanitizeLogValue(
  value: unknown,
  seen = new WeakSet<object>(),
  depth = 0,
): unknown {
  if (typeof value === "string") {
    return scrubString(value);
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return `[${typeof value}]`;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof URL) {
    return value.toString();
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `[binary ${value.byteLength} bytes]`;
  }
  if (value instanceof Error) {
    return {
      type: value.name,
      message: scrubString(value.message),
      ...(value.stack ? { stack: scrubString(value.stack) } : {}),
    };
  }
  if (depth >= 6) {
    return "[depth limit]";
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return "[circular]";
    }
    seen.add(value);
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeLogValue(item, seen, depth + 1));
    }
    const result: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      result[key] = SENSITIVE_KEY.test(key)
        ? "[REDACTED]"
        : sanitizeLogValue(nested, seen, depth + 1);
    }
    return result;
  }
  return String(value);
}

export interface CreateLoggerOptions {
  level?: string;
  destination?: DestinationStream;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const loggerOptions: LoggerOptions = {
    level: options.level ?? "info",
    base: { service: "hl-copy-trader" },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level(label) {
        return { level: label };
      },
    },
    redact: {
      paths: [
        "privateKey",
        "*.privateKey",
        "*.*.privateKey",
        "private_key",
        "*.private_key",
        "encryptedPrivateKey",
        "*.encryptedPrivateKey",
        "encrypted_private_key",
        "*.encrypted_private_key",
        "password",
        "*.password",
        "accessPassword",
        "*.accessPassword",
        "encryptionKey",
        "*.encryptionKey",
        "secret",
        "*.secret",
        "token",
        "*.token",
        "authorization",
        "*.authorization",
        "cookie",
        "*.cookie",
        "req.headers.authorization",
        "req.headers.cookie",
        "headers.authorization",
        "headers.cookie",
      ],
      censor: "[REDACTED]",
    },
    hooks: {
      logMethod(args, method) {
        const sanitized = args.map((arg) => sanitizeLogValue(arg));
        method.apply(this, sanitized as Parameters<typeof method>);
      },
    },
  };

  return options.destination
    ? pino(loggerOptions, options.destination)
    : pino(loggerOptions);
}
