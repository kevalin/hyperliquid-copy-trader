import { sanitizeLogValue } from "../logger.js";

export type AlertSeverity = "info" | "warn" | "error";

export interface AlertEvent {
  readonly key: string;
  readonly severity: AlertSeverity;
  readonly title: string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

export type AlertLog = (
  level: "info" | "warn" | "error",
  message: string,
  context?: Record<string, unknown>,
) => void;

export interface AlertNotifierOptions {
  readonly telegramBotToken?: string | undefined;
  readonly telegramChatId?: string | undefined;
  readonly alertWebhookUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly throttleMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly log?: AlertLog | undefined;
  readonly recentEventsLimit?: number | undefined;
}

type Channel = "telegram" | "webhook";

interface SanitizedAlertEvent {
  readonly key: string;
  readonly severity: AlertSeverity;
  readonly title: string;
  readonly message: string;
  readonly details?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactSecretsInString(value: string, secrets: readonly string[]): string {
  let result = value;
  for (const secret of secrets) {
    if (secret.length > 0) {
      result = result.split(secret).join("[REDACTED]");
    }
  }
  const sanitized = sanitizeLogValue(result);
  return typeof sanitized === "string" ? sanitized : String(sanitized);
}

function redactDeep(
  value: unknown,
  secrets: readonly string[],
  seen = new WeakSet<object>(),
  depth = 0,
): unknown {
  const sanitized = sanitizeLogValue(value, seen, depth);
  if (typeof sanitized === "string") {
    return redactSecretsInString(sanitized, secrets);
  }
  if (Array.isArray(sanitized)) {
    return sanitized.map((item) => redactDeep(item, secrets, seen, depth + 1));
  }
  if (isRecord(sanitized)) {
    const output: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(sanitized)) {
      output[key] = redactDeep(nested, secrets, seen, depth + 1);
    }
    return output;
  }
  return sanitized;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Optional outbound alert notifier for Telegram and/or a JSON webhook.
 * Deliveries are best-effort: failures/timeouts are isolated and never throw
 * into the trading loop, and outbound payloads are sanitized of secrets.
 */
export class AlertNotifier {
  private readonly telegramToken: string | undefined;
  private readonly telegramChatId: string | undefined;
  private readonly webhookUrl: string | undefined;
  private readonly timeoutMs: number;
  private readonly throttleMs: number;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private readonly log: AlertLog;
  private readonly recentEventsLimit: number;
  private readonly lastSentAt = new Map<string, number>();
  private readonly pending = new Set<Promise<void>>();
  private readonly recent: SanitizedAlertEvent[] = [];
  private readonly secrets: string[];

  constructor(options: AlertNotifierOptions = {}) {
    this.telegramToken = options.telegramBotToken?.trim() || undefined;
    this.telegramChatId = options.telegramChatId?.trim() || undefined;
    this.webhookUrl = options.alertWebhookUrl?.trim() || undefined;
    this.timeoutMs = Math.max(10, options.timeoutMs ?? 3_000);
    this.throttleMs = Math.max(0, options.throttleMs ?? 60_000);
    this.now = options.now ?? (() => Date.now());
    this.fetchImpl =
      options.fetch ??
      ((input, init) => globalThis.fetch(input, init));
    this.log = options.log ?? (() => undefined);
    this.recentEventsLimit = Math.max(1, options.recentEventsLimit ?? 50);
    this.secrets = [
      this.telegramToken,
      this.webhookUrl,
      this.telegramChatId,
    ].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
  }

  get enabled(): boolean {
    return this.hasTelegram || this.hasWebhook;
  }

  get recentEvents(): readonly SanitizedAlertEvent[] {
    return this.recent.slice();
  }

  private get hasTelegram(): boolean {
    return Boolean(this.telegramToken && this.telegramChatId);
  }

  private get hasWebhook(): boolean {
    return Boolean(this.webhookUrl);
  }

  async notify(event: AlertEvent): Promise<void> {
    if (!this.enabled) {
      return;
    }
    const sanitized = this.sanitizeEvent(event);
    if (!sanitized) {
      return;
    }
    const timestamp = this.now();
    const last = this.lastSentAt.get(sanitized.key);
    if (
      last !== undefined &&
      this.throttleMs > 0 &&
      timestamp - last < this.throttleMs
    ) {
      return;
    }
    this.lastSentAt.set(sanitized.key, timestamp);

    this.recent.push(sanitized);
    if (this.recent.length > this.recentEventsLimit) {
      this.recent.splice(0, this.recent.length - this.recentEventsLimit);
    }

    const deliveries: Promise<void>[] = [];
    if (this.hasTelegram) {
      deliveries.push(this.deliverTelegram(sanitized, timestamp));
    }
    if (this.hasWebhook) {
      deliveries.push(this.deliverWebhook(sanitized, timestamp));
    }
    const combined = Promise.all(deliveries)
      .then(() => undefined)
      .catch(() => undefined);
    this.pending.add(combined);
    void combined.finally(() => {
      this.pending.delete(combined);
    });
    await combined;
  }

  async flush(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
  }

  private sanitizeEvent(event: AlertEvent): SanitizedAlertEvent | null {
    const key = redactSecretsInString(String(event.key ?? ""), this.secrets);
    const title = redactSecretsInString(String(event.title ?? ""), this.secrets);
    const message = redactSecretsInString(
      String(event.message ?? ""),
      this.secrets,
    );
    if (!key) {
      return null;
    }
    const result: {
      key: string;
      severity: AlertSeverity;
      title: string;
      message: string;
      details?: Record<string, unknown>;
    } = {
      key,
      severity: event.severity,
      title,
      message,
    };
    if (event.details !== undefined) {
      const details = redactDeep(event.details, this.secrets);
      if (isRecord(details)) {
        result.details = details;
      }
    }
    return result;
  }

  private async deliverTelegram(
    event: SanitizedAlertEvent,
    timestamp: number,
  ): Promise<void> {
    const lines = [`[${event.severity.toUpperCase()}] ${event.title}`, event.message];
    if (event.details) {
      lines.push(JSON.stringify(event.details));
    }
    const url = `https://api.telegram.org/bot${this.telegramToken}/sendMessage`;
    await this.post("telegram", url, {
      chat_id: this.telegramChatId,
      text: lines.join("\n"),
      disable_web_page_preview: true,
    }, timestamp, event.key);
  }

  private async deliverWebhook(
    event: SanitizedAlertEvent,
    timestamp: number,
  ): Promise<void> {
    const payload = {
      key: event.key,
      severity: event.severity,
      title: event.title,
      message: event.message,
      ...(event.details !== undefined ? { details: event.details } : {}),
      timestamp,
    };
    await this.post(
      "webhook",
      this.webhookUrl as string,
      payload,
      timestamp,
      event.key,
    );
  }

  private async post(
    channel: Channel,
    url: string,
    payload: unknown,
    _timestamp: number,
    eventKey: string,
  ): Promise<void> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("alert delivery timed out"));
        }, this.timeoutMs);
      });
      const response = await Promise.race([
        this.fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }),
        timeout,
      ]);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
    } catch (error) {
      this.log("warn", "alert delivery failed", {
        channel,
        key: eventKey,
        error: redactSecretsInString(errorMessage(error), this.secrets),
      });
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }
}
