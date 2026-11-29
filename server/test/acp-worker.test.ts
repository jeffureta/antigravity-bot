import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { SseTurnEvent } from "../../shared/types.js";
import { ApprovalBroker } from "../src/acp/approvalBroker.js";
import { cleanAntigravityTextStart } from "../src/acp/agyProcess.js";
import { AgyWorkerPool } from "../src/acp/workerPool.js";
import { MemoryGovernor } from "../src/capacity/memoryGovernor.js";
import { BotDatabase } from "../src/db/database.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_ACP = path.join(__dirname, "fake-acp-cli.mjs");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

describe("ACP worker pool, approvals, session recovery, and shutdown flush", () => {
  it("strips &_a_m_p_;_ artifacts cleanly", () => {
    expect(cleanAntigravityTextStart("&_a_m_p_;_ Hello")).toBe("Hello");
    expect(cleanAntigravityTextStart("&_a_m_p_;_&_a_m_p_;_World")).toBe("World");
  });

  it("streams turns, resolves approvals, and resumes persisted session after worker respawn", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-acp-"));
    const db = new BotDatabase(path.join(dir, "db.sqlite"), path.join(dir, "ws"));
    const approvalBroker = new ApprovalBroker();
    const memoryGovernor = new MemoryGovernor(128, () => "page size of 16384 bytes\nPages free: 50000.");

    const pool = new AgyWorkerPool({
      db,
      approvalBroker,
      memoryGovernor,
      agyBin: process.execPath,
      extraArgs: [FAKE_ACP],
      maxConcurrentWorkers: 2,
      idleTimeoutMs: 120,
    });

    cleanups.push(async () => {
      await pool.shutdownAll();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const assistant = db.getBot("assistant")!;
    const events: SseTurnEvent[] = [];

    // 1. Turn with interactive approval
    await pool.runTurn(assistant, "NEED_APPROVAL", (ev) => {
      events.push(ev);
      if (ev.type === "approval") {
        approvalBroker.resolveApproval(ev.approvalId, { optionId: "allow_once" });
      }
    });

    expect(events.some((e) => e.type === "thinking")).toBe(true);
    expect(events.some((e) => e.type === "approval")).toBe(true);
    expect(events.some((e) => e.type === "tool-call" && e.status === "completed")).toBe(true);
    const doneEv = events.find((e) => e.type === "done");
    expect(doneEv?.type === "done" && doneEv.content).toBe("Result: selected");

    // Verify ACP session ID persisted in SQLite
    const savedSessionId = db.getBot("assistant")?.antigravity.acpSessionId;
    expect(savedSessionId).toMatch(/^sess-/);
    expect(pool.getActiveWorkerCount()).toBe(1);

    // 2. Wait for 120ms scale-to-zero idle reaper
    await new Promise((r) => setTimeout(r, 260));
    expect(pool.getActiveWorkerCount()).toBe(0);

    // 3. Follow-up turn lazily respawns; fake-acp-cli enforces session/resume before session/prompt
    const events2: SseTurnEvent[] = [];
    await pool.runTurn(db.getBot("assistant")!, "Hello again", (ev) => events2.push(ev));
    const done2 = events2.find((e) => e.type === "done");
    expect(done2?.type === "done" && done2.content).toBe("Echo: Hello again");

    // 4. Even a brand-new WorkerPool (simulating server restart) with an existing DB sessionId works
    const pool2 = new AgyWorkerPool({
      db,
      approvalBroker,
      memoryGovernor,
      agyBin: process.execPath,
      extraArgs: [FAKE_ACP],
      maxConcurrentWorkers: 2,
      idleTimeoutMs: 120,
    });
    cleanups.push(() => pool2.shutdownAll());

    const events3: SseTurnEvent[] = [];
    await pool2.runTurn(db.getBot("assistant")!, "After restart", (ev) => events3.push(ev));
    const done3 = events3.find((e) => e.type === "done");
    expect(done3?.type === "done" && done3.content).toBe("Echo: After restart");
  });

  it("auto-recovers once when session/prompt encounters a stale Session not found error", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-stale-"));
    const db = new BotDatabase(path.join(dir, "db.sqlite"), path.join(dir, "ws"));
    const approvalBroker = new ApprovalBroker();
    const memoryGovernor = new MemoryGovernor(128, () => "page size of 16384 bytes\nPages free: 50000.");

    const pool = new AgyWorkerPool({
      db,
      approvalBroker,
      memoryGovernor,
      agyBin: process.execPath,
      extraArgs: [FAKE_ACP],
    });

    cleanups.push(async () => {
      await pool.shutdownAll();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const events: SseTurnEvent[] = [];
    await pool.runTurn(db.getBot("assistant")!, "FORCE_STALE_SESSION", (ev) => events.push(ev));

    const doneEv = events.find((e) => e.type === "done");
    expect(doneEv?.type === "done" && doneEv.content).toBe("Echo: FORCE_STALE_SESSION");
    expect(events.some((e) => e.type === "error")).toBe(false);
  });

  it("persists structured Error Card entries in SQLite on unrecoverable failure", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-fatal-"));
    const db = new BotDatabase(path.join(dir, "db.sqlite"), path.join(dir, "ws"));
    const approvalBroker = new ApprovalBroker();
    const memoryGovernor = new MemoryGovernor(128, () => "page size of 16384 bytes\nPages free: 50000.");

    const pool = new AgyWorkerPool({
      db,
      approvalBroker,
      memoryGovernor,
      agyBin: process.execPath,
      extraArgs: [FAKE_ACP],
    });

    cleanups.push(async () => {
      await pool.shutdownAll();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const events: SseTurnEvent[] = [];
    await pool.runTurn(db.getBot("assistant")!, "FORCE_FATAL_ERROR", (ev) => events.push(ev));

    const errEv = events.find((e) => e.type === "error");
    expect(errEv?.type).toBe("error");
    if (errEv?.type === "error") {
      expect(errEv.authRequired).toBe(true);
      expect(errEv.structured?.code).toBe("E_ACP_AUTH_REQUIRED");
      expect(errEv.structured?.debugToken).toContain("AGY_ERR_V1");
    }

    const transcript = db.listTranscript("assistant");
    const errEntry = transcript.find((e) => e.kind === "error");
    expect(errEntry).toBeTruthy();
    expect((errEntry?.payload as any).structured?.code).toBe("E_ACP_AUTH_REQUIRED");
  });

  it("flushes active streaming output to SQLite as interrupted during graceful shutdownAll", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-flush-"));
    const db = new BotDatabase(path.join(dir, "db.sqlite"), path.join(dir, "ws"));
    const approvalBroker = new ApprovalBroker();
    const memoryGovernor = new MemoryGovernor(128, () => "page size of 16384 bytes\nPages free: 50000.");

    const pool = new AgyWorkerPool({
      db,
      approvalBroker,
      memoryGovernor,
      agyBin: process.execPath,
      extraArgs: [FAKE_ACP],
    });

    cleanups.push(async () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const events: SseTurnEvent[] = [];
    const turnPromise = pool.runTurn(db.getBot("assistant")!, "SLOW_STREAM", (ev) => {
      events.push(ev);
    });

    // Wait until partial text-delta arrives
    await new Promise<void>((resolve) => {
      const check = () => {
        if (events.some((e) => e.type === "text-delta")) resolve();
        else setTimeout(check, 20);
      };
      check();
    });

    await pool.shutdownAll();
    await turnPromise;

    const transcript = db.listTranscript("assistant");
    const assistantMsg = transcript.find((e) => e.kind === "send-message");
    expect(assistantMsg).toBeTruthy();
    expect(String((assistantMsg?.payload as any).content)).toContain(
      "Partial stream content before shutdown",
    );
    expect((assistantMsg?.payload as any).interrupted).toBe(true);
  });
});
