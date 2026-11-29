import { describe, expect, it, vi } from "vitest";
import { SyncHub } from "../src/sync/syncHub.js";

describe("SyncHub low-power zero-idle architecture", () => {
  it("does not run heartbeat timer when subscriber count is zero", () => {
    vi.useFakeTimers();
    try {
      const getSyncRev = vi.fn(() => 42);
      const hub = new SyncHub(getSyncRev, 1000);

      expect(hub.getSubscriberCount()).toBe(0);
      expect(hub.isHeartbeatTimerActive()).toBe(false);

      vi.advanceTimersByTime(5000);
      expect(getSyncRev).not.toHaveBeenCalled();

      hub.closeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it("activates heartbeat timer on first subscriber and sends heartbeats", () => {
    vi.useFakeTimers();
    try {
      const getSyncRev = vi.fn(() => 42);
      const hub = new SyncHub(getSyncRev, 1000);

      const received: any[] = [];
      const unsub = hub.subscribe({
        clientId: "client-1",
        send: (ev) => received.push(ev),
      });

      expect(hub.getSubscriberCount()).toBe(1);
      expect(hub.isHeartbeatTimerActive()).toBe(true);

      vi.advanceTimersByTime(1100);
      expect(received.length).toBe(1);
      expect(received[0].type).toBe("heartbeat");
      expect(received[0].syncRev).toBe(42);

      unsub();
      expect(hub.getSubscriberCount()).toBe(0);
      expect(hub.isHeartbeatTimerActive()).toBe(false);

      vi.advanceTimersByTime(3000);
      expect(received.length).toBe(1);

      hub.closeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it("deduplicates connections from the same clientId by closing previous subscriber", () => {
    const hub = new SyncHub(() => 1, 1000);
    const closeSpy1 = vi.fn();
    const closeSpy2 = vi.fn();

    hub.subscribe({
      clientId: "iphone-client",
      send: vi.fn(),
      close: closeSpy1,
    });
    expect(hub.getSubscriberCount()).toBe(1);

    hub.subscribe({
      clientId: "iphone-client",
      send: vi.fn(),
      close: closeSpy2,
    });

    expect(closeSpy1).toHaveBeenCalledTimes(1);
    expect(closeSpy2).not.toHaveBeenCalled();
    expect(hub.getSubscriberCount()).toBe(1);

    hub.closeAll();
  });
});
