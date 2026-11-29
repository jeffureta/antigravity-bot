import crypto from "node:crypto";
import { classifyTurnError } from "../../../shared/errorFormatting.js";
import type {
  ActiveTurnSnapshot,
  BotRecord,
  SseTurnEvent,
  TranscriptRecord,
} from "../../../shared/types.js";
import {
  MAX_CONCURRENT_WORKERS,
  WORKER_IDLE_TIMEOUT_MS,
} from "../config.js";
import type { MemoryGovernor } from "../capacity/memoryGovernor.js";
import type { BotDatabase } from "../db/database.js";
import type { ApprovalBroker } from "./approvalBroker.js";
import {
  AgyBotWorker,
  computeWorkerConfigHash,
  isAgyAuthError,
} from "./agyProcess.js";
import { JsonRpcError } from "./jsonRpcClient.js";

export interface SyncBroadcaster {
  publishTranscriptUpsert(entry: TranscriptRecord, syncRev: number): void;
  publishTurnEvent(botId: string, event: SseTurnEvent, originClientId?: string): void;
}

export class LowMemoryHeadroomError extends Error {
  public readonly headroomMb: number | null;
  public readonly minHeadroomMb: number;

  constructor(headroomMb: number | null, minHeadroomMb: number) {
    super(
      `Insufficient Mac RAM headroom (${headroomMb ?? "?"} MB < ${minHeadroomMb} MB) to spawn another Antigravity worker.`,
    );
    this.name = "LowMemoryHeadroomError";
    this.headroomMb = headroomMb;
    this.minHeadroomMb = minHeadroomMb;
  }
}

interface ActiveTurnState {
  snapshot: ActiveTurnSnapshot;
  events: SseTurnEvent[];
  subscribers: Set<(event: SseTurnEvent) => void>;
  thinkingEntryId: string;
  assistantEntryId: string;
  originClientId?: string;
  lastFlushAt: number;
  lastFlushedLen: number;
  flushedShutdown: boolean;
}

export interface WorkerPoolOptions {
  db: BotDatabase;
  approvalBroker: ApprovalBroker;
  memoryGovernor: MemoryGovernor;
  syncHub?: SyncBroadcaster;
  agyBin?: string;
  extraArgs?: string[];
  maxConcurrentWorkers?: number;
  idleTimeoutMs?: number;
}

export class AgyWorkerPool {
  private readonly db: BotDatabase;
  private readonly approvalBroker: ApprovalBroker;
  private readonly memoryGovernor: MemoryGovernor;
  private readonly syncHub?: SyncBroadcaster;
  private readonly agyBin?: string;
  private readonly extraArgs?: string[];
  private readonly maxWorkers: number;
  private readonly idleTimeoutMs: number;

  private readonly workers = new Map<string, AgyBotWorker>();
  private readonly idleTimers = new Map<string, NodeJS.Timeout>();
  private readonly busyBots = new Set<string>();
  private readonly activeTurns = new Map<string, ActiveTurnState>();
  private shuttingDown = false;

  constructor(options: WorkerPoolOptions) {
    this.db = options.db;
    this.approvalBroker = options.approvalBroker;
    this.memoryGovernor = options.memoryGovernor;
    this.syncHub = options.syncHub;
    this.agyBin = options.agyBin;
    this.extraArgs = options.extraArgs;
    this.maxWorkers = options.maxConcurrentWorkers ?? MAX_CONCURRENT_WORKERS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? WORKER_IDLE_TIMEOUT_MS;
  }

  public getActiveWorkerCount(): number {
    let count = 0;
    for (const worker of this.workers.values()) {
      if (worker.isAlive()) count++;
    }
    return count;
  }

  public getActiveWorkerPids(): number[] {
    const pids: number[] = [];
    for (const worker of this.workers.values()) {
      const pid = worker.getPid();
      if (pid && worker.isAlive()) pids.push(pid);
    }
    return pids;
  }

  public getActiveTurnSnapshot(botId: string): ActiveTurnSnapshot | null {
    return this.activeTurns.get(botId)?.snapshot ?? null;
  }

  public isBotBusy(botId: string): boolean {
    return this.busyBots.has(botId);
  }

  public subscribeToActiveTurn(
    botId: string,
    listener: (event: SseTurnEvent) => void,
  ): { replay: SseTurnEvent[]; unsubscribe: () => void } | null {
    const state = this.activeTurns.get(botId);
    if (!state) return null;
    state.subscribers.add(listener);
    return {
      replay: [...state.events],
      unsubscribe: () => {
        state.subscribers.delete(listener);
      },
    };
  }

  public async invalidateBot(botId: string): Promise<void> {
    this.clearIdleTimer(botId);
    const worker = this.workers.get(botId);
    if (worker) {
      this.workers.delete(botId);
      await worker.shutdown();
    }
  }

  public async cancelTurn(botId: string): Promise<void> {
    const worker = this.workers.get(botId);
    if (worker) {
      await worker.cancelTurn();
    }
  }

  public async shutdownAll(): Promise<void> {
    this.shuttingDown = true;
    for (const timer of this.idleTimers.values()) {
      clearTimeout(timer);
    }
    this.idleTimers.clear();

    // Flush all active streaming turns to SQLite before tearing down processes
    for (const turnState of this.activeTurns.values()) {
      this.flushPartialTurn(turnState, true);
    }

    const list = [...this.workers.values()];
    this.workers.clear();
    await Promise.all(list.map((w) => w.shutdown()));
  }

  private persistAndBroadcast(entry: TranscriptRecord): void {
    const result = this.db.upsertTranscriptEntry(entry);
    const syncRev =
      typeof result === "number" ? result : (this.db as { getSyncRev?: () => number }).getSyncRev?.() ?? 0;
    this.syncHub?.publishTranscriptUpsert(entry, syncRev);
  }

  private flushPartialTurn(turnState: ActiveTurnState, interrupted: boolean): void {
    const { snapshot } = turnState;
    if (interrupted) {
      turnState.flushedShutdown = true;
    }

    if (snapshot.thinkingText) {
      this.persistAndBroadcast({
        id: turnState.thinkingEntryId,
        botId: snapshot.botId,
        kind: "thinking",
        timestampMs: snapshot.startedAt,
        payload: {
          text: snapshot.thinkingText,
          status: interrupted ? "stopped" : snapshot.thinkingDone ? "complete" : "thinking",
        },
      });
    }

    if (snapshot.outputText) {
      this.persistAndBroadcast({
        id: turnState.assistantEntryId,
        botId: snapshot.botId,
        kind: "send-message",
        timestampMs: Date.now(),
        payload: {
          content: snapshot.outputText,
          streaming: !interrupted,
          ...(interrupted ? { interrupted: true } : {}),
        },
      });
      if (interrupted) {
        this.db.updateBot(snapshot.botId, {
          lastEntryText: snapshot.outputText.replace(/\s+/g, " ").trim().slice(0, 120),
          lastActivityAt: Date.now(),
        });
      }
    }

    turnState.lastFlushAt = Date.now();
    turnState.lastFlushedLen = snapshot.outputText.length;
  }

  public async runTurn(
    bot: BotRecord,
    userText: string,
    onEvent: (event: SseTurnEvent) => void,
    options?: { originClientId?: string },
  ): Promise<void> {
    if (this.busyBots.has(bot.id)) {
      throw new Error(`Bot "${bot.name}" already has an active turn in progress.`);
    }

    this.clearIdleTimer(bot.id);
    this.busyBots.add(bot.id);

    const turnId = `turn-${crypto.randomUUID()}`;
    const turnState: ActiveTurnState = {
      snapshot: {
        botId: bot.id,
        turnId,
        startedAt: Date.now(),
        thinkingText: "",
        thinkingDone: false,
        outputText: "",
        toolCalls: [],
        pendingApproval: null,
      },
      events: [],
      subscribers: new Set([onEvent]),
      thinkingEntryId: `th-${turnId}`,
      assistantEntryId: `msg-${turnId}`,
      originClientId: options?.originClientId,
      lastFlushAt: Date.now(),
      lastFlushedLen: 0,
      flushedShutdown: false,
    };
    this.activeTurns.set(bot.id, turnState);

    const broadcast = (event: SseTurnEvent) => {
      turnState.events.push(event);
      this.applyEventToSnapshot(turnState.snapshot, event);
      for (const sub of turnState.subscribers) {
        try {
          sub(event);
        } catch {
          // Ignore broken subscriber
        }
      }
      this.syncHub?.publishTurnEvent(bot.id, event, turnState.originClientId);

      // Periodic throttled incremental flush for resilience during updates/crashes
      const now = Date.now();
      if (
        event.type === "text-delta" &&
        (now - turnState.lastFlushAt >= 500 ||
          turnState.snapshot.outputText.length - turnState.lastFlushedLen >= 256)
      ) {
        this.flushPartialTurn(turnState, false);
      }
    };

    try {
      const worker = await this.acquireWorker(bot);
      const { finalText, sessionId } = await worker.runTurn(userText, broadcast);

      if (turnState.snapshot.thinkingText) {
        this.persistAndBroadcast({
          id: turnState.thinkingEntryId,
          botId: bot.id,
          kind: "thinking",
          timestampMs: turnState.snapshot.startedAt,
          payload: {
            text: turnState.snapshot.thinkingText,
            status: "complete",
          },
        });
      }

      if (finalText) {
        const assistantEntry: TranscriptRecord = {
          id: turnState.assistantEntryId,
          botId: bot.id,
          kind: "send-message",
          timestampMs: Date.now(),
          payload: {
            content: finalText,
            streaming: false,
          },
        };
        this.persistAndBroadcast(assistantEntry);
        this.db.updateBot(bot.id, {
          lastEntryText: finalText.replace(/\s+/g, " ").trim().slice(0, 120),
          lastActivityAt: Date.now(),
        });
      }

      broadcast({ type: "done", content: finalText, acpSessionId: sessionId });
    } catch (err) {
      if (this.shuttingDown && turnState.flushedShutdown) {
        return;
      }

      const worker = this.workers.get(bot.id);
      const rpcInfo = worker?.getLastRpcPhase() ?? { phase: "workerPool/runTurn", rpcMethod: null };
      const authRequired = isAgyAuthError(err);
      const code =
        err instanceof LowMemoryHeadroomError ? "E_LOW_MEMORY_HEADROOM" : undefined;
      const rawMessage = err instanceof Error ? err.message : String(err);

      const structured = classifyTurnError({
        message: rawMessage,
        botId: bot.id,
        sessionId: worker?.sessionId ?? bot.antigravity.acpSessionId,
        phase: rpcInfo.phase,
        rpcMethod: rpcInfo.rpcMethod,
        rpcCode: err instanceof JsonRpcError ? err.code : null,
        code,
        stderrTail: worker?.getStderrTail() ?? null,
        authRequired,
      });

      const errorEntryId = `err-${turnId}`;
      this.persistAndBroadcast({
        id: errorEntryId,
        botId: bot.id,
        kind: "error",
        timestampMs: Date.now(),
        payload: {
          structured,
        },
      });

      broadcast({
        type: "error",
        entryId: errorEntryId,
        code: structured.code,
        authRequired: Boolean(structured.authRequired),
        message: rawMessage,
        structured,
      });
    } finally {
      this.busyBots.delete(bot.id);
      this.activeTurns.delete(bot.id);
      this.scheduleIdleReap(bot.id);
    }
  }

  private async acquireWorker(bot: BotRecord): Promise<AgyBotWorker> {
    const desiredHash = computeWorkerConfigHash(bot);
    const existing = this.workers.get(bot.id);

    if (existing) {
      if (existing.configHash === desiredHash && existing.isAlive()) {
        existing.updateBotSnapshot(bot);
        existing.lastUsedAt = Date.now();
        return existing;
      }
      this.workers.delete(bot.id);
      await existing.shutdown();
    }

    // Evict LRU idle workers if at maxWorkers
    while (this.workers.size >= this.maxWorkers) {
      const evicted = await this.evictOldestIdleWorker(bot.id);
      if (!evicted) break;
    }

    // Check 8GB M1 RAM headroom before spawning a new agy acp process
    let mem = this.memoryGovernor.checkHeadroom();
    if (!mem.ok) {
      await this.evictOldestIdleWorker(bot.id);
      mem = this.memoryGovernor.checkHeadroom();
      if (!mem.ok) {
        throw new LowMemoryHeadroomError(mem.headroomMb, mem.minHeadroomMb);
      }
    }

    const worker = new AgyBotWorker({
      bot,
      agyBin: this.agyBin,
      extraArgs: this.extraArgs,
      approvalBroker: this.approvalBroker,
      onPersistSessionId: (botId, sessionId) => {
        this.db.updateBot(botId, { antigravity: { acpSessionId: sessionId } });
      },
      onPersistTranscriptEntry: (entry) => {
        this.persistAndBroadcast(entry);
      },
    });

    this.workers.set(bot.id, worker);
    return worker;
  }

  private async evictOldestIdleWorker(excludeBotId: string): Promise<boolean> {
    let oldestId: string | null = null;
    let oldestTime = Infinity;

    for (const [id, worker] of this.workers.entries()) {
      if (id === excludeBotId || this.busyBots.has(id)) continue;
      if (worker.lastUsedAt < oldestTime) {
        oldestTime = worker.lastUsedAt;
        oldestId = id;
      }
    }

    if (!oldestId) return false;
    this.clearIdleTimer(oldestId);
    const target = this.workers.get(oldestId);
    this.workers.delete(oldestId);
    if (target) {
      await target.shutdown();
    }
    return true;
  }

  private scheduleIdleReap(botId: string): void {
    this.clearIdleTimer(botId);
    if (this.idleTimeoutMs <= 0 || this.shuttingDown) return;

    const timer = setTimeout(() => {
      this.idleTimers.delete(botId);
      if (this.busyBots.has(botId)) return;
      const worker = this.workers.get(botId);
      if (worker) {
        this.workers.delete(botId);
        void worker.shutdown();
      }
    }, this.idleTimeoutMs);
    timer.unref();
    this.idleTimers.set(botId, timer);
  }

  private clearIdleTimer(botId: string): void {
    const existing = this.idleTimers.get(botId);
    if (existing) {
      clearTimeout(existing);
      this.idleTimers.delete(botId);
    }
  }

  private applyEventToSnapshot(snapshot: ActiveTurnSnapshot, event: SseTurnEvent): void {
    switch (event.type) {
      case "thinking":
        snapshot.thinkingText += event.text;
        if (event.done) snapshot.thinkingDone = true;
        break;
      case "text-delta":
        snapshot.thinkingDone = true;
        snapshot.outputText += event.delta;
        break;
      case "tool-call": {
        const idx = snapshot.toolCalls.findIndex((t) => t.toolCallId === event.toolCallId);
        const item = {
          toolCallId: event.toolCallId,
          title: event.title,
          toolKind: event.toolKind,
          status: event.status,
          inputSummary: event.inputSummary,
          output: event.output,
        };
        if (idx >= 0) snapshot.toolCalls[idx] = item;
        else snapshot.toolCalls.push(item);
        break;
      }
      case "approval":
        snapshot.pendingApproval = {
          approvalId: event.approvalId,
          botId: snapshot.botId,
          entryId: event.entryId,
          toolTitle: event.toolTitle,
          toolDetail: event.toolDetail,
          options: event.options,
          createdAt: Date.now(),
        };
        break;
      case "approval-resolved":
        if (snapshot.pendingApproval?.approvalId === event.approvalId) {
          snapshot.pendingApproval = null;
        }
        break;
      default:
        break;
    }
  }
}
