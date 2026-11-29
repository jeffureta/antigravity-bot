import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  AntigravityBotConfig,
  BotAvatarModel,
  BotRecord,
  PermissionPolicy,
  PushSubscriptionInput,
  PushSubscriptionRecord,
  TranscriptRecord,
} from "../../../shared/types.js";
import { ensureDirSecure } from "../config.js";

export interface CreateBotInput {
  id?: string;
  name: string;
  title?: string;
  description?: string;
  hue?: string;
  avatarModel?: BotAvatarModel;
  systemPrompt?: string;
  modelId?: string | null;
  permissionPolicy?: PermissionPolicy;
  workspacePath?: string;
  sandboxEnabled?: boolean;
  isolatedMode?: boolean;
}

export interface UpdateBotInput {
  name?: string;
  title?: string;
  description?: string;
  hue?: string;
  avatarModel?: BotAvatarModel;
  isPinned?: boolean;
  isHidden?: boolean;
  hasUnread?: boolean;
  unreadCount?: number;
  lastEntryText?: string | null;
  lastActivityAt?: number;
  antigravity?: Partial<AntigravityBotConfig>;
}

const HUE_PALETTE = ["cobalt", "emerald", "amber", "violet", "rose", "teal"];
const SHAPE_PALETTE = ["orb", "spark", "hex", "prism", "wave", "ring"];

function slugifyId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${base || "bot"}-${suffix}`;
}

export class BotDatabase {
  private readonly db: DatabaseSync;
  private readonly workspacesDir: string;

  constructor(dbPath: string, workspacesDir: string) {
    ensureDirSecure(path.dirname(dbPath));
    ensureDirSecure(workspacesDir);
    this.workspacesDir = workspacesDir;
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -8000;
      PRAGMA foreign_keys = ON;
    `);
    this.migrate();
    this.seedStarterBotsIfEmpty();
  }

  public close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        hue TEXT NOT NULL DEFAULT 'cobalt',
        avatar_model_json TEXT NOT NULL,
        system_prompt TEXT NOT NULL DEFAULT '',
        model_id TEXT,
        permission_policy TEXT NOT NULL DEFAULT 'ask',
        workspace_path TEXT NOT NULL,
        sandbox_enabled INTEGER NOT NULL DEFAULT 1,
        isolated_mode INTEGER NOT NULL DEFAULT 0,
        acp_session_id TEXT,
        is_pinned INTEGER NOT NULL DEFAULT 0,
        is_hidden INTEGER NOT NULL DEFAULT 0,
        has_unread INTEGER NOT NULL DEFAULT 0,
        unread_count INTEGER NOT NULL DEFAULT 0,
        last_entry_text TEXT,
        last_activity_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS transcript_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        timestamp_ms INTEGER NOT NULL,
        updated_rev INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_transcript_bot_seq
        ON transcript_entries(bot_id, seq);

      CREATE TABLE IF NOT EXISTS sync_meta (
        key TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        label TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS sync_clears (
        bot_id TEXT PRIMARY KEY,
        cleared_rev INTEGER NOT NULL
      );
    `);

    const cols = this.db.prepare("PRAGMA table_info(transcript_entries)").all() as Array<{
      name: string;
    }>;
    const hasUpdatedRev = cols.some((c) => c.name === "updated_rev");
    if (!hasUpdatedRev) {
      this.db.exec(`
        ALTER TABLE transcript_entries ADD COLUMN updated_rev INTEGER NOT NULL DEFAULT 0;
      `);
    }

    this.db.exec(`
      UPDATE transcript_entries SET updated_rev = seq WHERE updated_rev = 0;
      CREATE INDEX IF NOT EXISTS idx_transcript_updated_rev
        ON transcript_entries(updated_rev);
      INSERT OR IGNORE INTO sync_meta (key, value)
      VALUES (
        'rev',
        COALESCE((SELECT MAX(MAX(seq), MAX(updated_rev)) FROM transcript_entries), 0)
      );
    `);
  }

  public getSyncRev(): number {
    const row = this.db
      .prepare("SELECT value FROM sync_meta WHERE key = 'rev'")
      .get() as { value: number } | undefined;
    return Number(row?.value ?? 0);
  }

  private nextSyncRev(): number {
    this.db
      .prepare("UPDATE sync_meta SET value = value + 1 WHERE key = 'rev'")
      .run();
    return this.getSyncRev();
  }

  private seedStarterBotsIfEmpty(): void {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM bots").get() as { count: number };
    if (row.count > 0) return;

    const now = Date.now();
    const starters: Array<CreateBotInput & { id: string; createdOffset: number; isPinned?: boolean }> = [
      {
        id: "assistant",
        name: "Assistant",
        title: "Everyday AI Partner",
        description: "Helpful, concise Antigravity assistant for daily questions, writing, and quick tasks.",
        hue: "cobalt",
        avatarModel: { shape: "orb", motion: "idle", seed: 11 },
        systemPrompt:
          "You are Assistant, a crisp, helpful personal AI partner running on Antigravity. Be concise, accurate, and proactive.",
        permissionPolicy: "ask",
        sandboxEnabled: true,
        isolatedMode: false,
        isPinned: true,
        createdOffset: 2,
      },
      {
        id: "builder",
        name: "Builder",
        title: "Principal Software Engineer",
        description: "Writes code, edits files, and runs tests safely inside its sandboxed workspace.",
        hue: "emerald",
        avatarModel: { shape: "hex", motion: "idle", seed: 29 },
        systemPrompt:
          "You are Builder, an expert software engineer. Write clean, well-tested code, explain diffs concisely, and verify changes before reporting success.",
        permissionPolicy: "ask",
        sandboxEnabled: true,
        isolatedMode: false,
        createdOffset: 1,
      },
      {
        id: "researcher",
        name: "Researcher",
        title: "Deep Synthesis & Briefs",
        description: "Investigates topics thoroughly, compares options, and delivers structured takeaways.",
        hue: "violet",
        avatarModel: { shape: "prism", motion: "idle", seed: 47 },
        systemPrompt:
          "You are Researcher, an analytical research partner. Cross-check claims, highlight tradeoffs clearly, and summarize findings in structured markdown.",
        permissionPolicy: "ask",
        sandboxEnabled: true,
        isolatedMode: false,
        createdOffset: 0,
      },
    ];

    for (const starter of starters) {
      const bot = this.createBot(starter, now - starter.createdOffset * 1000);
      if (starter.isPinned) {
        this.updateBot(bot.id, { isPinned: true });
      }
    }
  }

  private rowToBot(row: Record<string, unknown>): BotRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      title: String(row.title ?? ""),
      description: String(row.description ?? ""),
      hue: String(row.hue ?? "cobalt"),
      avatarModel: JSON.parse(String(row.avatar_model_json)) as BotAvatarModel,
      isPinned: Boolean(row.is_pinned),
      isHidden: Boolean(row.is_hidden),
      hasUnread: Boolean(row.has_unread),
      unreadCount: Number(row.unread_count ?? 0),
      lastEntryText: row.last_entry_text ? String(row.last_entry_text) : null,
      lastActivityAt: Number(row.last_activity_at),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      antigravity: {
        systemPrompt: String(row.system_prompt ?? ""),
        modelId: row.model_id ? String(row.model_id) : null,
        permissionPolicy: (row.permission_policy as PermissionPolicy) ?? "ask",
        workspacePath: String(row.workspace_path),
        sandboxEnabled: Boolean(row.sandbox_enabled),
        isolatedMode: Boolean(row.isolated_mode),
        acpSessionId: row.acp_session_id ? String(row.acp_session_id) : null,
      },
    };
  }

  public listBots(): BotRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM bots ORDER BY is_pinned DESC, last_activity_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.rowToBot(r));
  }

  public getBot(id: string): BotRecord | null {
    const row = this.db.prepare("SELECT * FROM bots WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.rowToBot(row) : null;
  }

  public createBot(input: CreateBotInput, timestampMs: number = Date.now()): BotRecord {
    const id = input.id?.trim() || slugifyId(input.name);
    const workspacePath = input.workspacePath?.trim()
      ? input.workspacePath.trim()
      : path.join(this.workspacesDir, id);
    if (!fs.existsSync(workspacePath)) {
      fs.mkdirSync(workspacePath, { recursive: true });
    }

    const index = this.listBots().length;
    const hue = input.hue ?? HUE_PALETTE[index % HUE_PALETTE.length];
    const avatarModel: BotAvatarModel = input.avatarModel ?? {
      shape: SHAPE_PALETTE[index % SHAPE_PALETTE.length],
      motion: "idle",
      seed: (index + 1) * 17,
    };

    this.db
      .prepare(
        `INSERT INTO bots (
          id, name, title, description, hue, avatar_model_json,
          system_prompt, model_id, permission_policy, workspace_path,
          sandbox_enabled, isolated_mode, acp_session_id,
          is_pinned, is_hidden, has_unread, unread_count,
          last_entry_text, last_activity_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, 0, 0, NULL, ?, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        (input.title ?? "Antigravity Agent").trim(),
        (input.description ?? "").trim(),
        hue,
        JSON.stringify(avatarModel),
        input.systemPrompt ?? `You are ${input.name.trim()}, an Antigravity AI teammate.`,
        input.modelId ?? null,
        input.permissionPolicy ?? "ask",
        workspacePath,
        input.sandboxEnabled === false ? 0 : 1,
        input.isolatedMode ? 1 : 0,
        timestampMs,
        timestampMs,
        timestampMs,
      );

    this.nextSyncRev();
    return this.getBot(id)!;
  }

  public updateBot(id: string, patch: UpdateBotInput): BotRecord | null {
    const existing = this.getBot(id);
    if (!existing) return null;

    const merged: BotRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name : existing.name,
      title: patch.title !== undefined ? patch.title : existing.title,
      description: patch.description !== undefined ? patch.description : existing.description,
      hue: patch.hue !== undefined ? patch.hue : existing.hue,
      avatarModel: patch.avatarModel !== undefined ? patch.avatarModel : existing.avatarModel,
      isPinned: patch.isPinned !== undefined ? patch.isPinned : existing.isPinned,
      isHidden: patch.isHidden !== undefined ? patch.isHidden : existing.isHidden,
      hasUnread: patch.hasUnread !== undefined ? patch.hasUnread : existing.hasUnread,
      unreadCount: patch.unreadCount !== undefined ? patch.unreadCount : existing.unreadCount,
      lastEntryText: patch.lastEntryText !== undefined ? patch.lastEntryText : existing.lastEntryText,
      lastActivityAt: patch.lastActivityAt !== undefined ? patch.lastActivityAt : existing.lastActivityAt,
      updatedAt: Date.now(),
      antigravity: {
        ...existing.antigravity,
        ...(patch.antigravity ?? {}),
      },
    };

    if (merged.antigravity.workspacePath && !fs.existsSync(merged.antigravity.workspacePath)) {
      fs.mkdirSync(merged.antigravity.workspacePath, { recursive: true });
    }

    this.db
      .prepare(
        `UPDATE bots SET
          name = ?, title = ?, description = ?, hue = ?, avatar_model_json = ?,
          system_prompt = ?, model_id = ?, permission_policy = ?, workspace_path = ?,
          sandbox_enabled = ?, isolated_mode = ?, acp_session_id = ?,
          is_pinned = ?, is_hidden = ?, has_unread = ?, unread_count = ?,
          last_entry_text = ?, last_activity_at = ?, updated_at = ?
        WHERE id = ?`,
      )
      .run(
        merged.name,
        merged.title,
        merged.description,
        merged.hue,
        JSON.stringify(merged.avatarModel),
        merged.antigravity.systemPrompt,
        merged.antigravity.modelId,
        merged.antigravity.permissionPolicy,
        merged.antigravity.workspacePath,
        merged.antigravity.sandboxEnabled ? 1 : 0,
        merged.antigravity.isolatedMode ? 1 : 0,
        merged.antigravity.acpSessionId,
        merged.isPinned ? 1 : 0,
        merged.isHidden ? 1 : 0,
        merged.hasUnread ? 1 : 0,
        merged.unreadCount,
        merged.lastEntryText,
        merged.lastActivityAt,
        merged.updatedAt,
        id,
      );

    this.nextSyncRev();
    return this.getBot(id);
  }

  public deleteBot(id: string): boolean {
    const res = this.db.prepare("DELETE FROM bots WHERE id = ?").run(id);
    if (res.changes > 0) {
      this.nextSyncRev();
      return true;
    }
    return false;
  }

  public upsertPushSubscription(input: PushSubscriptionInput): PushSubscriptionRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, label, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           label = coalesce(excluded.label, push_subscriptions.label),
           last_used_at = excluded.last_used_at`,
      )
      .run(input.endpoint, input.keys.p256dh, input.keys.auth, input.label ?? null, now, now);

    return {
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      label: input.label ?? null,
      createdAt: now,
      lastUsedAt: now,
    };
  }

  public listPushSubscriptions(): PushSubscriptionRecord[] {
    const rows = this.db
      .prepare("SELECT endpoint, p256dh, auth, label, created_at, last_used_at FROM push_subscriptions ORDER BY created_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      endpoint: String(r.endpoint),
      p256dh: String(r.p256dh),
      auth: String(r.auth),
      label: r.label ? String(r.label) : null,
      createdAt: Number(r.created_at),
      lastUsedAt: r.last_used_at ? Number(r.last_used_at) : null,
    }));
  }

  public deletePushSubscription(endpoint: string): boolean {
    const res = this.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
    return res.changes > 0;
  }

  private rowToTranscript(row: Record<string, unknown>): TranscriptRecord {
    return {
      id: String(row.id),
      botId: String(row.bot_id),
      kind: row.kind as TranscriptRecord["kind"],
      timestampMs: Number(row.timestamp_ms),
      updatedRev: Number(row.updated_rev ?? 0),
      payload: JSON.parse(String(row.payload_json)) as Record<string, unknown>,
    };
  }

  public listTranscript(botId: string): TranscriptRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, bot_id, kind, timestamp_ms, updated_rev, payload_json FROM transcript_entries WHERE bot_id = ? ORDER BY seq ASC",
      )
      .all(botId) as Array<Record<string, unknown>>;

    return rows.map((r) => this.rowToTranscript(r));
  }

  public listAllTranscripts(): Record<string, TranscriptRecord[]> {
    const rows = this.db
      .prepare(
        "SELECT id, bot_id, kind, timestamp_ms, updated_rev, payload_json FROM transcript_entries ORDER BY seq ASC",
      )
      .all() as Array<Record<string, unknown>>;

    const out: Record<string, TranscriptRecord[]> = {};
    for (const r of rows) {
      const rec = this.rowToTranscript(r);
      if (!out[rec.botId]) out[rec.botId] = [];
      out[rec.botId].push(rec);
    }
    return out;
  }

  public upsertTranscriptEntry(entry: TranscriptRecord): {
    entry: TranscriptRecord;
    syncRev: number;
  } {
    const syncRev = this.nextSyncRev();
    this.db
      .prepare(
        `INSERT INTO transcript_entries (id, bot_id, kind, timestamp_ms, updated_rev, payload_json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind,
           timestamp_ms = excluded.timestamp_ms,
           updated_rev = excluded.updated_rev,
           payload_json = excluded.payload_json`,
      )
      .run(
        entry.id,
        entry.botId,
        entry.kind,
        entry.timestampMs,
        syncRev,
        JSON.stringify(entry.payload),
      );
    return {
      entry: { ...entry, updatedRev: syncRev },
      syncRev,
    };
  }

  public clearTranscript(botId: string): number {
    this.db.prepare("DELETE FROM transcript_entries WHERE bot_id = ?").run(botId);
    const syncRev = this.nextSyncRev();
    this.db
      .prepare(
        `INSERT INTO sync_clears (bot_id, cleared_rev)
         VALUES (?, ?)
         ON CONFLICT(bot_id) DO UPDATE SET cleared_rev = excluded.cleared_rev`,
      )
      .run(botId, syncRev);
    return syncRev;
  }

  public listTranscriptChangesSince(sinceRev: number): {
    syncRev: number;
    fullReset: boolean;
    updatedEntries: TranscriptRecord[];
    clearedBotIds: string[];
  } {
    const syncRev = this.getSyncRev();
    const safeSince = Number.isFinite(sinceRev) && sinceRev >= 0 ? Math.floor(sinceRev) : 0;

    if (safeSince > syncRev) {
      // Client cursor is ahead of DB (e.g. DB reset) -> full resync
      const rows = this.db
        .prepare(
          "SELECT id, bot_id, kind, timestamp_ms, updated_rev, payload_json FROM transcript_entries ORDER BY seq ASC",
        )
        .all() as Array<Record<string, unknown>>;
      return {
        syncRev,
        fullReset: true,
        updatedEntries: rows.map((r) => this.rowToTranscript(r)),
        clearedBotIds: [],
      };
    }

    const updatedRows = this.db
      .prepare(
        "SELECT id, bot_id, kind, timestamp_ms, updated_rev, payload_json FROM transcript_entries WHERE updated_rev > ? ORDER BY seq ASC",
      )
      .all(safeSince) as Array<Record<string, unknown>>;

    const clearRows = this.db
      .prepare("SELECT bot_id FROM sync_clears WHERE cleared_rev > ?")
      .all(safeSince) as Array<{ bot_id: string }>;

    return {
      syncRev,
      fullReset: false,
      updatedEntries: updatedRows.map((r) => this.rowToTranscript(r)),
      clearedBotIds: clearRows.map((r) => String(r.bot_id)),
    };
  }
}
