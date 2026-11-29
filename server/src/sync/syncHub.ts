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
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private getSyncRevFn: () => number = () => 0;

  constructor(getSyncRevFn?: () => number, heartbeatIntervalMs: number = 25_000) {
    if (getSyncRevFn) this.getSyncRevFn = getSyncRevFn;
    if (heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        if (this.subscribers.size === 0) return;
        this.broadcast({
          type: "heartbeat",
          syncRev: this.getSyncRevFn(),
          ts: Date.now(),
        });
      }, heartbeatIntervalMs);
      this.heartbeatTimer.unref();
    }
  }

  public setSyncRevReader(fn: () => number): void {
    this.getSyncRevFn = fn;
  }

  public subscribe(sub: SyncSubscriber): () => void {
    this.subscribers.add(sub);
    return () => {
      this.subscribers.delete(sub);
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
      }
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
