import { describe, expect, it, vi } from "vitest";

import {
  AlertNotifier,
  type AlertLog,
} from "../src/alerts/alertNotifier.js";

const T0 = 1_700_000_000_000;
const SECRET_HEX =
  "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function okResponse(): Response {
  return new Response("{}", {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("AlertNotifier", () => {
  it("is a no-op when no channel is configured", async () => {
    const fetchMock = vi.fn();
    const notifier = new AlertNotifier({
      fetch: fetchMock as unknown as typeof fetch,
      // A token without a chat id cannot deliver.
      telegramBotToken: "token-only",
      now: () => T0,
    });
    expect(notifier.enabled).toBe(false);
    await notifier.notify({
      key: "k",
      severity: "warn",
      title: "Title",
      message: "Message",
    });
    await notifier.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notifier.recentEvents).toEqual([]);
  });

  it("sends Telegram messages with secrets and private keys redacted", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return okResponse();
    });
    const token = "123456:telegram-SECRET-token";
    const notifier = new AlertNotifier({
      telegramBotToken: token,
      telegramChatId: "98765",
      now: () => T0,
      fetch: fetchMock as unknown as typeof fetch,
    });
    await notifier.notify({
      key: "order_rejected:1",
      severity: "error",
      title: "Order rejected",
      message: `failure with ${token} and key ${SECRET_HEX}`,
      details: {
        privateKey: SECRET_HEX,
        token: "details-token",
        note: `bot token ${token}`,
      },
    });
    await notifier.flush();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `https://api.telegram.org/bot${token}/sendMessage`,
    );
    expect(calls[0]?.init?.method).toBe("POST");
    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      chat_id: string;
      text: string;
    };
    expect(body.chat_id).toBe("98765");
    expect(body.text).toContain("Order rejected");
    expect(body.text).not.toContain(token);
    expect(body.text).not.toContain(SECRET_HEX);
    expect(body.text).not.toContain("details-token");
    expect(body.text).toContain("[REDACTED]");
    expect(JSON.stringify(notifier.recentEvents)).not.toContain(token);
    expect(JSON.stringify(notifier.recentEvents)).not.toContain(SECRET_HEX);
  });

  it("posts sanitized webhook payloads with timestamp and details", async () => {
    const webhook =
      "https://hooks.example.test/alert/secret-webhook-path?token=abc123";
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const notifier = new AlertNotifier({
      alertWebhookUrl: webhook,
      now: () => T0,
      fetch: vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        return okResponse();
      }) as unknown as typeof fetch,
    });
    await notifier.notify({
      key: "drawdown:1",
      severity: "warn",
      title: "Drawdown breaker",
      message: `breaker triggered; endpoint ${webhook}`,
      details: { drawdownPct: "0.16", webhookUrl: webhook },
    });
    await notifier.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(webhook);
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({
      key: "drawdown:1",
      severity: "warn",
      title: "Drawdown breaker",
      timestamp: T0,
      details: { drawdownPct: "0.16" },
    });
    expect(JSON.stringify(body)).not.toContain(webhook);
    expect(String(body.message)).toContain("[REDACTED]");
  });

  it("throttles per key even after failures and sends again after the window", async () => {
    let now = T0;
    const fetchMock = vi.fn(async () => new Response("fail", { status: 500 }));
    const logs: Array<{ message: string; context?: Record<string, unknown> }> = [];
    const log: AlertLog = (_level, message, context) => {
      logs.push({ message, ...(context ? { context } : {}) });
    };
    const webhook = "https://hooks.example.test/private-token";
    const notifier = new AlertNotifier({
      alertWebhookUrl: webhook,
      throttleMs: 60_000,
      now: () => now,
      log,
      fetch: fetchMock as unknown as typeof fetch,
    });
    const event = {
      key: "same",
      severity: "error" as const,
      title: "Rejected",
      message: "auth failure",
    };
    await notifier.notify(event);
    await notifier.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.context).toMatchObject({
      channel: "webhook",
      key: "same",
      error: "HTTP 500",
    });
    expect(JSON.stringify(logs)).not.toContain(webhook);

    now += 59_999;
    await notifier.notify(event);
    await notifier.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    now += 1;
    await notifier.notify(event);
    await notifier.flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await notifier.notify({ ...event, key: "other" });
    await notifier.flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(notifier.recentEvents.map((item) => item.key)).toEqual([
      "same",
      "same",
      "other",
    ]);
  });

  it("isolates channel failures and times out hung requests", async () => {
    const logs: Array<{ channel?: unknown; error?: unknown }> = [];
    let webhookSignal: AbortSignal | undefined;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes("api.telegram.org")) {
        return new Response("nope", { status: 502 });
      }
      webhookSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {
        // Deliberately hangs; notifier timeout must race and abort it.
      });
    });
    const notifier = new AlertNotifier({
      telegramBotToken: "tg-token",
      telegramChatId: "42",
      alertWebhookUrl: "https://hooks.example.test/slow",
      timeoutMs: 20,
      now: () => T0,
      log: (_level, _message, context) => {
        logs.push({
          channel: context?.channel,
          error: context?.error,
        });
      },
      fetch: fetchMock as unknown as typeof fetch,
    });
    await notifier.notify({
      key: "both",
      severity: "error",
      title: "Both channels",
      message: "test",
    });
    await notifier.flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(webhookSignal?.aborted).toBe(true);
    expect(logs).toContainEqual({ channel: "telegram", error: "HTTP 502" });
    expect(logs).toContainEqual({
      channel: "webhook",
      error: "alert delivery timed out",
    });
  });
});
