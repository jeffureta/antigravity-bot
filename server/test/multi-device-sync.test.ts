import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { SyncDeltaResponse, SyncStreamEvent } from "../../shared/types.js";
import { ApprovalBroker } from "../src/acp/approvalBroker.js";
import { ModelCatalogService } from "../src/acp/modelCatalog.js";
import { AgyWorkerPool } from "../src/acp/workerPool.js";
import { PairingAuthService } from "../src/auth/pairingAuth.js";
import { MemoryGovernor } from "../src/capacity/memoryGovernor.js";
import { BotDatabase } from "../src/db/database.js";
import { createAppServer } from "../src/http/server.js";
import { SyncHub } from "../src/sync/syncHub.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

describe("Multi-device SQLite monotonic revisions & SyncHub SSE", () => {
  it("migrates legacy SQLite schema additively and tracks incremental changes + clears", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-sync-mig-"));
    const dbPath = path.join(dir, "legacy.sqlite");

    // Seed a legacy v1 SQLite database without updated_rev, sync_meta, or sync_clears
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE bots (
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
      CREATE TABLE transcript_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        timestamp_ms INTEGER NOT NULL,
        payload_json TEXT NOT NULL
      );
    `);
    legacy
      .prepare(
        `INSERT INTO bots (id, name, avatar_model_json, workspace_path, last_activity_at, created_at, updated_at)
         VALUES ('assistant', 'Assistant', '{"shape":"orb"}', ?, 1000, 1000, 1000)`,
      )
      .run(path.join(dir, "ws"));
    legacy
      .prepare(
        `INSERT INTO transcript_entries (id, bot_id, kind, timestamp_ms, payload_json)
         VALUES ('legacy-1', 'assistant', 'message', 1000, '{"role":"user","content":"Old message"}')`,
      )
      .run();
    legacy.close();

    // Open with BotDatabase -> should migrate safely without losing 'legacy-1'
    const db = new BotDatabase(dbPath, path.join(dir, "ws"));
    cleanups.push(() => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const initialEntries = db.listTranscript("assistant");
    expect(initialEntries).toHaveLength(1);
    expect(initialEntries[0].id).toBe("legacy-1");

    const rev0 = db.getSyncRev();
    expect(rev0).toBeGreaterThanOrEqual(1);

    // Upsert a new entry and update the legacy entry
    const res1 = db.upsertTranscriptEntry({
      id: "new-2",
      botId: "assistant",
      kind: "send-message",
      timestampMs: 2000,
      payload: { content: "New reply" },
    });
    expect(res1.syncRev).toBeGreaterThan(rev0);

    const delta = db.listTranscriptChangesSince(rev0);
    expect(delta.syncRev).toBe(res1.syncRev);
    expect(delta.updatedEntries.map((e) => e.id)).toEqual(["new-2"]);
    expect(delta.clearedBotIds).toEqual([]);

    // Clear transcript -> tracked in clearedBotIds since rev0
    db.clearTranscript("assistant");
    const deltaAfterClear = db.listTranscriptChangesSince(rev0);
    expect(deltaAfterClear.clearedBotIds).toContain("assistant");
  });

  it("broadcasts live updates over /api/sync/stream and serves /api/sync/changes deltas across devices", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-sync-http-"));
    const db = new BotDatabase(path.join(dir, "db.sqlite"), path.join(dir, "ws"));
    const auth = new PairingAuthService(path.join(dir, "pairing.json"));
    const approvalBroker = new ApprovalBroker();
    const memoryGovernor = new MemoryGovernor(128, () => "page size of 16384 bytes\nPages free: 50000.");
    const syncHub = new SyncHub();
    const workerPool = new AgyWorkerPool({
      db,
      approvalBroker,
      memoryGovernor,
      syncHub,
      agyBin: process.execPath,
      extraArgs: [path.join(path.dirname(new URL(import.meta.url).pathname), "fake-acp-cli.mjs")],
    });
    const modelCatalog = new ModelCatalogService("echo");

    const server = createAppServer({
      db,
      auth,
      workerPool,
      approvalBroker,
      modelCatalog,
      memoryGovernor,
      syncHub,
      port: 0,
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${port}`;

    cleanups.push(async () => {
      syncHub.closeAll();
      await workerPool.shutdownAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    // Connect two simulated devices (iPad Air M2 & iPhone 15 Pro) to /api/sync/stream
    const ac = new AbortController();
    const streamRes = await fetch(`${baseUrl}/api/sync/stream?clientId=ipad-air-m2`, {
      signal: ac.signal,
    });
    expect(streamRes.status).toBe(200);

    const receivedEvents: SyncStreamEvent[] = [];
    const reader = streamRes.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    const pumpPromise = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let sep: number;
          while ((sep = buf.indexOf("\n\n")) !== -1) {
            const frame = buf.slice(0, sep).trim();
            buf = buf.slice(sep + 2);
            for (const line of frame.split("\n")) {
              if (!line.startsWith("data:")) continue;
              receivedEvents.push(JSON.parse(line.slice(5).trim()) as SyncStreamEvent);
            }
          }
        }
      } catch {
        // Aborted on cleanup
      }
    })();

    // Wait for hello event
    await new Promise<void>((resolve) => {
      const check = () => {
        if (receivedEvents.some((e) => e.type === "hello")) resolve();
        else setTimeout(check, 15);
      };
      check();
    });
    const helloEv = receivedEvents.find((e) => e.type === "hello");
    const startRev = helloEv?.type === "hello" ? helloEv.syncRev : 0;

    // iPhone SE 2022 sends a message with clientMessageId + X-Client-Id
    const turnRes = await fetch(`${baseUrl}/api/bots/assistant/turns`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Client-Id": "iphone-se-2022",
      },
      body: JSON.stringify({
        text: "Hello from iPhone SE",
        clientMessageId: "usr-iphone-se-1",
      }),
    });
    expect(turnRes.status).toBe(200);
    await turnRes.text(); // Drain SSE

    // Wait briefly for live SSE propagation
    await new Promise((r) => setTimeout(r, 80));

    expect(
      receivedEvents.some(
        (e) => e.type === "transcript-upsert" && e.entry.id === "usr-iphone-se-1",
      ),
    ).toBe(true);
    expect(
      receivedEvents.some(
        (e) =>
          e.type === "turn-event" &&
          e.originClientId === "iphone-se-2022" &&
          e.event.type === "done",
      ),
    ).toBe(true);

    // Sleeping MacBook Air M1 wakes up and fetches incremental delta since startRev
    const deltaRes = await fetch(`${baseUrl}/api/sync/changes?sinceRev=${startRev}`);
    expect(deltaRes.status).toBe(200);
    const delta = (await deltaRes.json()) as SyncDeltaResponse;
    expect(delta.syncRev).toBeGreaterThan(startRev);
    expect(delta.updatedEntries.some((e) => e.id === "usr-iphone-se-1")).toBe(true);
    expect(
      delta.updatedEntries.some(
        (e) =>
          e.kind === "send-message" &&
          String((e.payload as any).content) === "Echo: Hello from iPhone SE",
      ),
    ).toBe(true);

    ac.abort();
    await pumpPromise;
  });
});
