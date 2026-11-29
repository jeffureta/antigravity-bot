import type {
  BotRecord,
  SseTurnEvent,
  SyncStreamEvent,
  TranscriptRecord,
} from "../../../shared/types.js";
import type { SyncBroadcaster } from "../acp/workerPool.js";

export interface SyncSubscriber {
  clientId: string;
  send: (event: SyncStreamEvent) => void;
  close?: () => void;
}

export class SyncHub implements SyncBroadcaster {
  private readonly subscribers = new Set<SyncSubscriber>();
  private readonly clientMap = new Map<string, SyncSubscriber>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly heartbeatIntervalMs: number;
  private getSyncRevFn: () => number = () => 0;

  constructor(getSyncRevFn?: () => number, heartbeatIntervalMs: number = 25_000) {
    if (getSyncRevFn) this.getSyncRevFn = getSyncRevFn;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
  }

  public isHeartbeatTimerActive(): boolean {
    return this.heartbeatTimer !== null;
  }

  private startHeartbeatIfNeeded(): void {
    if (this.heartbeatTimer !== null || this.heartbeatIntervalMs <= 0 || this.subscribers.size === 0) {
      return;
    }
    this.heartbeatTimer = setInterval(() => {
      if (this.subscribers.size === 0) {
        this.stopHeartbeat();
        return;
      }
      this.broadcast({
        type: "heartbeat",
        syncRev: this.getSyncRevFn(),
        ts: Date.now(),
      });
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  public setSyncRevReader(fn: () => number): void {
    this.getSyncRevFn = fn;
  }

  public subscribe(sub: SyncSubscriber): () => void {
    // If a connection from this clientId already exists, close it cleanly first to prevent leaking sockets
    const existing = this.clientMap.get(sub.clientId);
    if (existing) {
      try {
        existing.close?.();
      } catch {
        // Ignore
      }
      this.subscribers.delete(existing);
      this.clientMap.delete(sub.clientId);
    }

    this.subscribers.add(sub);
    this.clientMap.set(sub.clientId, sub);
    this.startHeartbeatIfNeeded();

    return () => {
      this.subscribers.delete(sub);
      if (this.clientMap.get(sub.clientId) === sub) {
        this.clientMap.delete(sub.clientId);
      }
      if (this.subscribers.size === 0) {
        this.stopHeartbeat();
      }
    };
  }

  public getSubscriberCount(): number {
    return this.subscribers.size;
  }

  public broadcast(event: SyncStreamEvent): void {
    for (const sub of [...this.subscribers]) {
      try {
        sub.send(event);
      } catch {
        this.subscribers.delete(sub);
        if (this.clientMap.get(sub.clientId) === sub) {
          this.clientMap.delete(sub.clientId);
        }
      }
    }
    if (this.subscribers.size === 0) {
      this.stopHeartbeat();
    }
  }

  public publishTranscriptUpsert(entry: TranscriptRecord, syncRev: number): void {
    this.broadcast({ type: "transcript-upsert", syncRev, entry });
  }

  public publishTranscriptClear(botId: string, syncRev: number): void {
    this.broadcast({ type: "transcript-clear", syncRev, botId });
  }

  public publishBotUpsert(bot: BotRecord, syncRev: number): void {
    this.broadcast({ type: "bot-upsert", syncRev, bot });
  }

  public publishBotDelete(botId: string, syncRev: number): void {
    this.broadcast({ type: "bot-delete", syncRev, botId });
  }

  public publishTurnEvent(
    botId: string,
    event: SseTurnEvent,
    originClientId?: string,
  ): void {
    this.broadcast({ type: "turn-event", botId, originClientId, event });
  }

  public closeAll(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const sub of [...this.subscribers]) {
      try {
        sub.close?.();
      } catch {
        // Ignore
      }
    }
    this.subscribers.clear();
  }
}
