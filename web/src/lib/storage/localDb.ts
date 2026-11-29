import type {
  ActiveTurnSnapshot,
  BotRecord,
  StructuredTurnError,
  TranscriptRecord,
} from "../../../../shared/types";
import type {
  GrokBotAgent,
  GrokBotContent,
  GrokBotMessageAttachment,
  GrokBotTranscriptEntry,
} from "../grok-bot/types";
import type { AgentHue } from "../types";

export const LOCAL_DB_NAME = "antigravity-bot-local";
export const LOCAL_DB_VERSION = 1;
const FALLBACK_STORAGE_PREFIX = "agybot-local-fallback-v1:";

export interface PendingMessageRecord {
  id: string;
  botId: string;
  content: string;
  attachments?: GrokBotMessageAttachment[];
  timestampMs: number;
  status: "pending" | "failed";
  errorSummary?: string;
}

export interface LocalMetaState {
  syncRev: number;
  activeAgentId: string | null;
  lastSyncedAt: number;
  wasAuthenticated: boolean;
}

export function mapTranscriptRecord(rec: TranscriptRecord): GrokBotTranscriptEntry | null {
  const p = rec.payload;
  switch (rec.kind) {
    case "message":
      return {
        kind: "message",
        id: rec.id,
        role: (p.role as "user" | "assistant") ?? "user",
        content: String(p.content ?? ""),
        timestampMs: rec.timestampMs,
        deliveryStatus: "sent",
      };
    case "send-message":
      return {
        kind: "send-message",
        id: rec.id,
        timestampMs: rec.timestampMs,
        streaming: Boolean(p.streaming),
        interrupted: Boolean(p.interrupted),
        message: { type: "text", content: String(p.content ?? "") },
      };
    case "thinking":
      return {
        kind: "thinking",
        id: rec.id,
        timestampMs: rec.timestampMs,
        text: String(p.text ?? ""),
        status: (p.status as "thinking" | "complete" | "stopped") ?? "complete",
      };
    case "tool-call":
      return {
        kind: "tool-call",
        id: rec.id,
        timestampMs: rec.timestampMs,
        toolCallId: String(p.toolCallId ?? rec.id),
        title: String(p.title ?? "Tool call"),
        toolKind: typeof p.toolKind === "string" ? p.toolKind : undefined,
        status: (p.status as any) ?? "completed",
        inputSummary: typeof p.inputSummary === "string" ? p.inputSummary : undefined,
        output: typeof p.output === "string" ? p.output : undefined,
      };
    case "approval":
      return {
        kind: "approval",
        id: rec.id,
        timestampMs: rec.timestampMs,
        approvalId: String(p.approvalId ?? rec.id),
        toolTitle: String(p.toolTitle ?? "Approval requested"),
        toolDetail: typeof p.toolDetail === "string" ? p.toolDetail : undefined,
        options: Array.isArray(p.options) ? (p.options as any[]) : [],
        decision: (p.decision as any) ?? null,
      };
    case "error": {
      const structured = p.structured as StructuredTurnError | undefined;
      if (!structured) return null;
      return {
        kind: "error",
        id: rec.id,
        timestampMs: rec.timestampMs,
        error: structured,
        failedMessageText:
          typeof p.failedMessageText === "string" ? p.failedMessageText : undefined,
      };
    }
    default:
      return null;
  }
}

export function buildGrokBotContent(
  bots: BotRecord[],
  transcripts: Record<string, TranscriptRecord[]>,
  activeTurns: Record<string, ActiveTurnSnapshot>,
): GrokBotContent {
  return {
    appName: "Antigravity Bot",
    viewer: { name: "You", initials: "YO" },
    replies: [],
    settings: [
      {
        id: "notifications",
        label: "Completion alerts",
        description: "Show unread dot when a background bot finishes",
        isEnabled: true,
      },
    ],
    agents: bots.map((bot) => {
      const entries = (transcripts[bot.id] ?? [])
        .map(mapTranscriptRecord)
        .filter((e): e is GrokBotTranscriptEntry => Boolean(e));

      const active = activeTurns[bot.id];
      if (active) {
        if (active.thinkingText) {
          entries.push({
            kind: "thinking",
            id: `live-th-${active.turnId}`,
            text: active.thinkingText,
            status: active.thinkingDone ? "complete" : "thinking",
            timestampMs: active.startedAt,
          });
        }
        if (active.outputText) {
          entries.push({
            kind: "send-message",
            id: `live-msg-${active.turnId}`,
            streaming: true,
            timestampMs: active.startedAt,
            message: { type: "text", content: active.outputText },
          });
        }
      }

      const agent: GrokBotAgent = {
        id: bot.id,
        botId: bot.id,
        name: bot.name,
        title: bot.title,
        description: bot.description,
        hue: bot.hue as AgentHue,
        avatarModel: bot.avatarModel as GrokBotAgent["avatarModel"],
        lastEntry: bot.lastEntryText
          ? { kind: "text", text: bot.lastEntryText }
          : null,
        lastActivityAt: bot.lastActivityAt,
        hasUnread: bot.hasUnread,
        unreadCount: bot.unreadCount,
        isPinned: bot.isPinned,
        isRunning: Boolean(active),
        isComposingMessage: Boolean(active),
        status: active?.pendingApproval
          ? { icon: "clock", label: "Approval needed" }
          : null,
        isGroup: false,
        memberIds: [],
        antigravity: bot.antigravity,
      };

      return { agent, transcript: entries };
    }),
  };
}

export function mergeTranscriptEntries(
  existing: GrokBotTranscriptEntry[],
  incoming: GrokBotTranscriptEntry[],
): GrokBotTranscriptEntry[] {
  if (incoming.length === 0) return existing;
  const byId = new Map<string, GrokBotTranscriptEntry>();
  const order: string[] = [];

  for (const item of existing) {
    byId.set(item.id, item);
    order.push(item.id);
  }
  for (const item of incoming) {
    if (!byId.has(item.id)) {
      order.push(item.id);
    }
    byId.set(item.id, item);
  }

  return order
    .map((id) => byId.get(id)!)
    .sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0));
}

export function reconcileTranscriptWithPending(
  serverEntries: GrokBotTranscriptEntry[],
  pendingRecords: PendingMessageRecord[],
): {
  entries: GrokBotTranscriptEntry[];
  confirmedIds: string[];
} {
  const serverIds = new Set(serverEntries.map((e) => e.id));
  const confirmedIds: string[] = [];
  const unresolvedEntries: GrokBotTranscriptEntry[] = [];

  for (const pending of pendingRecords) {
    if (serverIds.has(pending.id)) {
      confirmedIds.push(pending.id);
    } else {
      unresolvedEntries.push({
        kind: "message",
        id: pending.id,
        role: "user",
        content: pending.content,
        attachments: pending.attachments,
        timestampMs: pending.timestampMs,
        deliveryStatus: "failed",
        deliveryError: pending.errorSummary ?? "Not delivered",
      });
    }
  }

  return {
    entries: mergeTranscriptEntries(serverEntries, unresolvedEntries),
    confirmedIds,
  };
}

class LocalDatabase {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private memoryFallback = new Map<string, Map<string, unknown>>();

  private hasIndexedDb(): boolean {
    return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
  }

  private getMemoryStore(storeName: string): Map<string, unknown> {
    let map = this.memoryFallback.get(storeName);
    if (!map) {
      map = new Map<string, unknown>();
      if (typeof window !== "undefined" && window.localStorage) {
        try {
          const raw = window.localStorage.getItem(`${FALLBACK_STORAGE_PREFIX}${storeName}`);
          if (raw) {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            for (const [k, v] of Object.entries(parsed)) {
              map.set(k, v);
            }
          }
        } catch {
          // Ignore storage errors
        }
      }
      this.memoryFallback.set(storeName, map);
    }
    return map;
  }

  private flushMemoryStore(storeName: string): void {
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
      const map = this.memoryFallback.get(storeName);
      if (!map) return;
      const obj: Record<string, unknown> = {};
      for (const [k, v] of map.entries()) {
        obj[k] = v;
      }
      window.localStorage.setItem(`${FALLBACK_STORAGE_PREFIX}${storeName}`, JSON.stringify(obj));
    } catch {
      // Ignore storage quota errors
    }
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (!this.hasIndexedDb()) return Promise.resolve(null);
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = window.indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("bots")) {
            db.createObjectStore("bots", { keyPath: "id" });
          }
          if (!db.objectStoreNames.contains("transcriptCache")) {
            db.createObjectStore("transcriptCache", { keyPath: "botId" });
          }
          if (!db.objectStoreNames.contains("pendingMessages")) {
            db.createObjectStore("pendingMessages", { keyPath: "id" });
          }
          if (!db.objectStoreNames.contains("drafts")) {
            db.createObjectStore("drafts", { keyPath: "botId" });
          }
          if (!db.objectStoreNames.contains("meta")) {
            db.createObjectStore("meta", { keyPath: "key" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  private async getOne<T>(storeName: string, key: string): Promise<T | null> {
    const db = await this.openDb();
    if (!db) {
      return (this.getMemoryStore(storeName).get(key) as T | undefined) ?? null;
    }
    return new Promise<T | null>((resolve) => {
      try {
        const tx = db.transaction(storeName, "readonly");
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async getAll<T>(storeName: string): Promise<T[]> {
    const db = await this.openDb();
    if (!db) {
      return [...this.getMemoryStore(storeName).values()] as T[];
    }
    return new Promise<T[]>((resolve) => {
      try {
        const tx = db.transaction(storeName, "readonly");
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve((req.result as T[]) ?? []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  private async putOne(storeName: string, key: string, value: unknown): Promise<void> {
    const db = await this.openDb();
    if (!db) {
      this.getMemoryStore(storeName).set(key, value);
      this.flushMemoryStore(storeName);
      return;
    }
    return new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).put(value);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async deleteOne(storeName: string, key: string): Promise<void> {
    const db = await this.openDb();
    if (!db) {
      this.getMemoryStore(storeName).delete(key);
      this.flushMemoryStore(storeName);
      return;
    }
    return new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async clearStore(storeName: string): Promise<void> {
    const db = await this.openDb();
    if (!db) {
      this.getMemoryStore(storeName).clear();
      this.flushMemoryStore(storeName);
      return;
    }
    return new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(storeName, "readwrite");
        tx.objectStore(storeName).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  // --- Drafts (Per-Device) ---
  public async getDraft(botId: string): Promise<string> {
    const rec = await this.getOne<{ botId: string; text: string }>("drafts", botId);
    return rec?.text ?? "";
  }

  public async saveDraft(botId: string, text: string): Promise<void> {
    if (!text) {
      await this.clearDraft(botId);
      return;
    }
    await this.putOne("drafts", botId, { botId, text, updatedAt: Date.now() });
  }

  public async clearDraft(botId: string): Promise<void> {
    await this.deleteOne("drafts", botId);
  }

  // --- Pending / Failed Outgoing User Messages ---
  public async savePendingMessage(record: PendingMessageRecord): Promise<void> {
    await this.putOne("pendingMessages", record.id, record);
  }

  public async updatePendingMessageStatus(
    id: string,
    status: "pending" | "failed",
    errorSummary?: string,
  ): Promise<void> {
    const existing = await this.getOne<PendingMessageRecord>("pendingMessages", id);
    if (!existing) return;
    await this.putOne("pendingMessages", id, {
      ...existing,
      status,
      errorSummary,
    });
  }

  public async deletePendingMessage(id: string): Promise<void> {
    await this.deleteOne("pendingMessages", id);
  }

  public async listPendingMessages(botId?: string): Promise<PendingMessageRecord[]> {
    const all = await this.getAll<PendingMessageRecord>("pendingMessages");
    const filtered = botId ? all.filter((m) => m.botId === botId) : all;
    return filtered.sort((a, b) => a.timestampMs - b.timestampMs);
  }

  // --- Bots & Transcript Cache ---
  public async saveBots(bots: BotRecord[]): Promise<void> {
    await this.clearStore("bots");
    for (const bot of bots) {
      await this.putOne("bots", bot.id, bot);
    }
  }

  public async getCachedBots(): Promise<BotRecord[]> {
    const bots = await this.getAll<BotRecord>("bots");
    return bots.sort((a, b) => {
      if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
      return b.lastActivityAt - a.lastActivityAt;
    });
  }

  public async saveTranscriptSnapshot(
    botId: string,
    entries: GrokBotTranscriptEntry[],
  ): Promise<void> {
    await this.putOne("transcriptCache", botId, {
      botId,
      entries,
      updatedAt: Date.now(),
    });
  }

  public async getAllTranscriptSnapshots(): Promise<Record<string, GrokBotTranscriptEntry[]>> {
    const rows = await this.getAll<{ botId: string; entries: GrokBotTranscriptEntry[] }>(
      "transcriptCache",
    );
    const out: Record<string, GrokBotTranscriptEntry[]> = {};
    for (const row of rows) {
      out[row.botId] = row.entries ?? [];
    }
    return out;
  }

  // --- Meta ---
  public async getMeta(): Promise<LocalMetaState> {
    const syncRev = await this.getOne<{ key: string; value: number }>("meta", "syncRev");
    const activeAgentId = await this.getOne<{ key: string; value: string }>(
      "meta",
      "activeAgentId",
    );
    const lastSyncedAt = await this.getOne<{ key: string; value: number }>(
      "meta",
      "lastSyncedAt",
    );
    const wasAuthenticated = await this.getOne<{ key: string; value: boolean }>(
      "meta",
      "wasAuthenticated",
    );
    return {
      syncRev: Number(syncRev?.value ?? 0),
      activeAgentId: activeAgentId?.value ?? null,
      lastSyncedAt: Number(lastSyncedAt?.value ?? 0),
      wasAuthenticated: Boolean(wasAuthenticated?.value ?? false),
    };
  }

  public async setMetaValue<K extends keyof LocalMetaState>(
    key: K,
    value: LocalMetaState[K],
  ): Promise<void> {
    await this.putOne("meta", key, { key, value });
  }

  public async clearAuthCache(): Promise<void> {
    await this.clearStore("bots");
    await this.clearStore("transcriptCache");
    await this.clearStore("meta");
  }

  public async clearAllForTests(): Promise<void> {
    await this.clearStore("bots");
    await this.clearStore("transcriptCache");
    await this.clearStore("pendingMessages");
    await this.clearStore("drafts");
    await this.clearStore("meta");
    this.memoryFallback.clear();
  }
}

export const localDb = new LocalDatabase();
