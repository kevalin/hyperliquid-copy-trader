import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LeaderDataHub,
  LeaderHubError,
  type LeaderDataHubOptions,
  type LeaderFillEvent,
  type WebSocketLike,
} from "../src/exchange/leaderHub.js";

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

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  fillMessage(data: unknown): void {
    this.emit("message", { data: JSON.stringify(data) });
  }
}

describe("LeaderDataHub", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(options: Partial<LeaderDataHubOptions> = {}) {
    const sockets: FakeSocket[] = [];
    const hub = new LeaderDataHub({
      url: "wss://example.test/ws",
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      heartbeatIntervalMs: 1000,
      watchdogTimeoutMs: 2500,
      reconnectDelayMs: 500,
      ...options,
    });
    return { hub, sockets };
  }

  it("shares one socket and subscribes each leader once", () => {
    const { hub, sockets } = setup();
    const eventsA: LeaderFillEvent[] = [];
    const eventsB: LeaderFillEvent[] = [];
    hub.subscribe(LEADER_A, (event) => eventsA.push(event));
    hub.subscribe(LEADER_A, () => undefined);
    hub.subscribe(LEADER_B, (event) => eventsB.push(event));

    expect(sockets).toHaveLength(1);
    sockets[0]?.open();
    const sent = sockets[0]?.sent.map((value) => JSON.parse(value)) ?? [];
    expect(sent).toEqual([
      {
        method: "subscribe",
        subscription: { type: "userFills", user: LEADER_A },
      },
      {
        method: "subscribe",
        subscription: { type: "userFills", user: LEADER_B },
      },
    ]);

    sockets[0]?.fillMessage({
      channel: "userFills",
      data: {
        user: LEADER_A,
        isSnapshot: true,
        fills: [{ coin: "BTC", side: "B", sz: "1", startPosition: "0", time: 1 }],
      },
    });
    expect(eventsA).toHaveLength(0);

    sockets[0]?.fillMessage({
      channel: "userFills",
      data: {
        user: LEADER_A,
        fills: [
          {
            coin: "BTC",
            side: "A",
            sz: "0.5",
            startPosition: "0.5",
            time: 2,
            oid: 9,
          },
        ],
      },
    });
    expect(eventsA).toHaveLength(1);
    expect(eventsA[0]).toMatchObject({
      leaderAddress: LEADER_A,
      fills: [
        {
          coin: "BTC",
          side: "sell",
          sz: "0.5",
          startPosition: "0.5",
          time: 2,
          oid: 9,
        },
      ],
    });
    expect(eventsB).toHaveLength(0);
  });

  it("reconnects after close, resubscribes and signals catch-up", () => {
    const reconnectLeaders: string[][] = [];
    const { hub, sockets } = setup({
      onReconnect: (leaders: string[]) => reconnectLeaders.push(leaders),
    });
    hub.subscribe(LEADER_A, () => undefined);
    sockets[0]?.open();
    sockets[0]?.close();

    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    sockets[1]?.open();

    expect(reconnectLeaders).toEqual([[LEADER_A]]);
    expect(sockets[1]?.sent.map((v) => JSON.parse(v))).toEqual([
      {
        method: "subscribe",
        subscription: { type: "userFills", user: LEADER_A },
      },
    ]);
  });

  it("sends heartbeats and forces reconnect when watchdog expires", () => {
    const { hub, sockets } = setup();
    hub.subscribe(LEADER_A, () => undefined);
    sockets[0]?.open();

    vi.advanceTimersByTime(1000);
    expect(sockets[0]?.sent.some((v) => v.includes('"ping"'))).toBe(true);
    expect(sockets).toHaveLength(1);

    vi.advanceTimersByTime(2000); // 3s since open > 2.5s watchdog
    expect(sockets[0]?.readyState).toBe(3);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
  });

  it("sends unsubscribe when the last listener leaves", () => {
    const { hub, sockets } = setup();
    const listener = () => undefined;
    hub.subscribe(LEADER_A, listener);
    sockets[0]?.open();
    hub.unsubscribe(LEADER_A, listener);
    expect(hub.subscribedLeaders).toEqual([]);
    const last = JSON.parse(sockets[0]?.sent.at(-1) ?? "{}");
    expect(last).toEqual({
      method: "unsubscribe",
      subscription: { type: "userFills", user: LEADER_A },
    });
  });

  it("parses fill prices and exposes the latest fill per leader and coin", () => {
    const { hub, sockets } = setup();
    const events: LeaderFillEvent[] = [];
    hub.subscribe(LEADER_A, (event) => events.push(event));
    sockets[0]?.open();
    sockets[0]?.fillMessage({
      channel: "userFills",
      data: {
        user: LEADER_A,
        fills: [
          {
            coin: "ETH",
            side: "B",
            sz: "1.5",
            px: "3000.25",
            startPosition: "0",
            time: 10,
            oid: 1,
          },
        ],
      },
    });
    expect(events[0]?.fills[0]).toMatchObject({
      coin: "ETH",
      side: "buy",
      sz: "1.5",
      px: "3000.25",
      time: 10,
    });
    expect(hub.getLatestFill(LEADER_A, "ETH")).toMatchObject({
      coin: "ETH",
      px: "3000.25",
      side: "buy",
      time: 10,
    });
    expect(hub.getLatestFillPrice(LEADER_A, "eth")).toBe("3000.25");
    expect(hub.getLatestFill(LEADER_A, "BTC")).toBeNull();
    expect(hub.getLatestFill(LEADER_B, "ETH")).toBeNull();
  });

  it("exposes connection state and forceReconnect closes the socket", () => {
    const { hub, sockets } = setup();
    hub.subscribe(LEADER_A, () => undefined);
    expect(hub.isConnected).toBe(false);
    sockets[0]?.open();
    expect(hub.isConnected).toBe(true);
    hub.forceReconnect();
    expect(hub.isConnected).toBe(false);
    expect(sockets[0]?.readyState).toBe(3);
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    expect(hub.isConnected).toBe(false);
    sockets[1]?.open();
    expect(hub.isConnected).toBe(true);
  });

  it("enforces the maximum number of subscribed leader addresses", () => {
    const { hub } = setup({ maxLeaders: 1 });
    hub.subscribe(LEADER_A, () => undefined);
    expect(() => hub.subscribe(LEADER_B, () => undefined)).toThrow(LeaderHubError);
    expect(() => hub.subscribe("0xbad", () => undefined)).toThrow(LeaderHubError);
  });
});
