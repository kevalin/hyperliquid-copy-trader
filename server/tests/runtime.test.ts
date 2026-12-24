import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppDatabase } from "../src/db/index.js";
import { CopyRuntime } from "../src/engine/runtime.js";
import type {
  TaskLifecycleService,
  TaskStateEvent,
} from "../src/engine/taskLifecycle.js";
import type { WebSocketLike } from "../src/exchange/leaderHub.js";
import type { AlertNotifier, AlertEvent } from "../src/alerts/alertNotifier.js";

const T0 = 1_700_000_000_000;
const LEADER_A = "0x1111111111111111111111111111111111111111";
const LEADER_B = "0x2222222222222222222222222222222222222222";

class FakeSocket implements WebSocketLike {
  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) {
      return;
    }
    this.readyState = 3;
    this.emit("close", {});
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  fillMessage(data: unknown): void {
    this.emit("message", { data: JSON.stringify(data) });
  }
}

interface RunCall {
  readonly triggerSource: string;
  readonly triggeredAt?: number | undefined;
}

describe("CopyRuntime", () => {
  let db: AppDatabase;
  let sockets: FakeSocket[];
  let runs: RunCall[];
  let listener: ((event: TaskStateEvent) => void | Promise<void>) | undefined;
  let runtime: CopyRuntime | null;
  let getRunnerCalls: number[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    db = new AppDatabase(":memory:");
    sockets = [];
    runs = [];
    listener = undefined;
    getRunnerCalls = [];
    runtime = null;
  });

  afterEach(async () => {
    await runtime?.shutdown();
    runtime = null;
    db.close();
    vi.useRealTimers();
  });

  function insertTask(
    walletId: number,
    leader: string,
    status: string,
  ): number {
    const result = db.raw
      .prepare(
        `INSERT INTO copy_tasks (
          wallet_id, leader_address, mode, ratio, max_notional_usd,
          max_leverage, max_slippage, status, created_at, updated_at
        ) VALUES (?, ?, 'sync', '1', '1000', 5, '0.01', ?, ?, ?)`,
      )
      .run(walletId, leader, status, T0, T0);
    return Number(result.lastInsertRowid);
  }

  function createRuntime(options: {
    readonly hubOptions?: Record<string, unknown>;
    readonly alerts?: AlertNotifier;
    readonly stallThresholdMs?: number;
    readonly wsOutageAlertMs?: number;
  } = {}) {
    const fakeLifecycle = {
      setTaskStateListener: (
        next: ((event: TaskStateEvent) => void | Promise<void>) | undefined,
      ) => {
        listener = next;
      },
      getRunner: (taskId: number) => {
        getRunnerCalls.push(taskId);
        return {
          runReconcile: async (opts: RunCall) => {
            runs.push(opts);
          },
        };
      },
    } as unknown as TaskLifecycleService;
    const created = new CopyRuntime({
      db,
      lifecycle: fakeLifecycle,
      now: () => Date.now(),
      alerts: options.alerts,
      stallThresholdMs: options.stallThresholdMs,
      wsOutageAlertMs: options.wsOutageAlertMs,
      hubOptions: {
        url: "wss://example.test/ws",
        createSocket: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        heartbeatIntervalMs: 60_000,
        watchdogTimeoutMs: 120_000,
        reconnectDelayMs: 500,
        ...options.hubOptions,
      },
      debounceMs: 50,
      maxWaitMs: 100,
      periodicIntervalMs: 1_000,
      enablePeriodicTimer: false,
    });
    return created;
  }

  it("subscribes running tasks on startup and debounces leader fills into one reconcile", async () => {
    const taskA = insertTask(1, LEADER_A, "running");
    insertTask(2, LEADER_B, "paused");
    runtime = createRuntime();
    await runtime.start();

    expect(runtime.activeTaskIds).toEqual([taskA]);
    expect(getRunnerCalls).toEqual([taskA]);
    expect(sockets).toHaveLength(1);
    sockets[0]?.open();
    expect(sockets[0]?.sent.map((value) => JSON.parse(value))).toEqual([
      {
        method: "subscribe",
        subscription: { type: "userFills", user: LEADER_A },
      },
    ]);

    sockets[0]?.fillMessage({
      channel: "userFills",
      data: {
        user: LEADER_A,
        fills: [
          {
            coin: "BTC",
            side: "A",
            sz: "0.1",
            px: "50000",
            startPosition: "0",
            time: T0 + 100,
            oid: 1,
          },
          {
            coin: "ETH",
            side: "B",
            sz: "1",
            px: "3000",
            startPosition: "1",
            time: T0 + 80,
            oid: 2,
          },
          {
            coin: "BTC",
            side: "B",
            sz: "0.05",
            px: "50010",
            startPosition: "0.1",
            time: T0 + 40,
            oid: 3,
          },
        ],
      },
    });
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(49);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toEqual([
      { triggerSource: "ws_fill", triggeredAt: T0 + 40 },
    ]);
    expect(runtime.priceReference.get(LEADER_A, "BTC")).toEqual({
      price: "50010",
      side: "buy",
      time: T0 + 40,
    });
    expect(runtime.priceReference.getPrice(LEADER_A, "ETH")).toBe("3000");
  });

  it("ignores non-main coins and reconciles active tasks periodically or after reconnect", async () => {
    const taskA = insertTask(1, LEADER_A, "running");
    const taskB = insertTask(2, LEADER_B, "running");
    runtime = createRuntime();
    await runtime.start();
    expect(runtime.activeTaskIds).toEqual([taskA, taskB]);
    sockets[0]?.open();

    sockets[0]?.fillMessage({
      channel: "userFills",
      data: {
        user: LEADER_A,
        fills: [
          {
            coin: "@100",
            side: "B",
            sz: "1",
            startPosition: "0",
            time: T0 + 10,
            oid: 4,
          },
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(runs).toEqual([]);

    runtime.periodicTick();
    await vi.advanceTimersByTimeAsync(50);
    expect(runs).toHaveLength(2);
    expect(runs.every((run) => run.triggerSource === "timer")).toBe(true);
    runs = [];

    runtime.handleReconnect([LEADER_B.toUpperCase().replace("0X", "0x")]);
    await vi.advanceTimersByTimeAsync(50);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.triggerSource).toBe("timer");
  });

  it("tracks lifecycle transitions: starting subscribes, pausing unsubscribes and discards writes", async () => {
    insertTask(1, LEADER_A, "running");
    const taskB = insertTask(2, LEADER_B, "stopped");
    runtime = createRuntime();
    await runtime.start();
    sockets[0]?.open();
    expect(runtime.activeTaskIds).toHaveLength(1);

    db.raw
      .prepare("UPDATE copy_tasks SET status = 'running' WHERE id = ?")
      .run(taskB);
    await listener?.({ taskId: taskB, status: "running", previousStatus: "stopped" });
    expect(runtime.activeTaskIds).toContain(taskB);
    expect(sockets[0]?.sent.map((value) => JSON.parse(value))).toContainEqual({
      method: "subscribe",
      subscription: { type: "userFills", user: LEADER_B },
    });

    await listener?.({ taskId: taskB, status: "paused", previousStatus: "running" });
    expect(runtime.activeTaskIds).not.toContain(taskB);
    expect(sockets[0]?.sent.at(-1)).toBe(
      JSON.stringify({
        method: "unsubscribe",
        subscription: { type: "userFills", user: LEADER_B },
      }),
    );

    sockets[0]?.fillMessage({
      channel: "userFills",
      data: {
        user: LEADER_B,
        fills: [
          {
            coin: "SOL",
            side: "B",
            sz: "1",
            startPosition: "0",
            time: T0 + 20,
            oid: 5,
          },
        ],
      },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(runs).toEqual([]);
  });

  it("alerts on wall-clock stall, forces reconnect and reconciles all tasks", async () => {
    const events: AlertEvent[] = [];
    const alerts = {
      async notify(event: AlertEvent) {
        events.push(event);
      },
    } as unknown as AlertNotifier;
    const taskA = insertTask(1, LEADER_A, "running");
    runtime = createRuntime({ alerts });
    await runtime.start();
    sockets[0]?.open();

    vi.setSystemTime(T0 + 46_000);
    runtime.periodicTick();
    expect(events).toContainEqual(
      expect.objectContaining({
        key: "SYSTEM_STALL",
        severity: "error",
        details: expect.objectContaining({
          gapMs: 46_000,
          thresholdMs: 45_000,
          previousTickAt: T0,
          activeTasks: 1,
        }),
      }),
    );
    expect(sockets[0]?.readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets).toHaveLength(2);
    expect(runs).toContainEqual({
      triggerSource: "timer",
      triggeredAt: T0 + 46_000,
    });
    expect(taskA).toBe(1);
  });

  it("alerts once when WS stays disconnected past 60s and resets after reconnect", async () => {
    const events: AlertEvent[] = [];
    const alerts = {
      async notify(event: AlertEvent) {
        events.push(event);
      },
    } as unknown as AlertNotifier;
    insertTask(1, LEADER_A, "running");
    runtime = createRuntime({ alerts, stallThresholdMs: 10_000_000 });
    await runtime.start();
    sockets[0]?.open();
    sockets[0]?.close();
    const wsAlerts = () =>
      events.filter((event) => event.key === "WS_DISCONNECTED");

    vi.setSystemTime(T0 + 25_000);
    runtime.periodicTick();
    vi.setSystemTime(T0 + 85_000);
    runtime.periodicTick();
    expect(wsAlerts()).toHaveLength(0);

    vi.setSystemTime(T0 + 85_001);
    runtime.periodicTick();
    expect(wsAlerts()).toHaveLength(1);
    expect(wsAlerts()[0]).toMatchObject({
      key: "WS_DISCONNECTED",
      severity: "error",
      details: {
        disconnectedSince: T0 + 25_000,
        durationMs: 60_001,
        thresholdMs: 60_000,
        activeTasks: 1,
      },
    });

    vi.setSystemTime(T0 + 200_000);
    runtime.periodicTick();
    expect(wsAlerts()).toHaveLength(1);

    runtime.handleReconnect([LEADER_A]);
    vi.setSystemTime(T0 + 200_001);
    runtime.periodicTick();
    vi.setSystemTime(T0 + 260_002);
    runtime.periodicTick();
    expect(wsAlerts()).toHaveLength(2);
  });

  it("skips subscription failures without throwing and closes resources on shutdown", async () => {
    insertTask(1, LEADER_A, "running");
    runtime = createRuntime({ hubOptions: { maxLeaders: 1 } });
    await runtime.start();
    expect(runtime.activeTaskIds).toHaveLength(1);

    const second = insertTask(2, LEADER_B, "running");
    // Bypass the state listener's task status requirement: make task B active
    // by updating status before activation. Task A already holds the only
    // allowed leader slot.
    db.raw
      .prepare("UPDATE copy_tasks SET status = 'running' WHERE id = ?")
      .run(second);
    await runtime.activateTask(second);
    expect(runtime.activeTaskIds).toHaveLength(1);

    await runtime.shutdown();
    runtime = null;
    expect(sockets.every((socket) => socket.readyState === 3)).toBe(true);
    expect(listener).toBeUndefined();
  });
});
