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

describe("ACP worker pool, approvals, and scale-to-zero", () => {
  it("strips &_a_m_p_;_ artifacts cleanly", () => {
    expect(cleanAntigravityTextStart("&_a_m_p_;_ Hello")).toBe("Hello");
    expect(cleanAntigravityTextStart("&_a_m_p_;_&_a_m_p_;_World")).toBe("World");
  });

  it("streams turns, resolves approvals, and scales workers to zero on idle", async () => {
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
    const turnPromise = pool.runTurn(assistant, "NEED_APPROVAL", (ev) => {
      events.push(ev);
      if (ev.type === "approval") {
        approvalBroker.resolveApproval(ev.approvalId, { optionId: "allow_once" });
      }
    });

    await turnPromise;

    expect(events.some((e) => e.type === "thinking")).toBe(true);
    expect(events.some((e) => e.type === "approval")).toBe(true);
    expect(events.some((e) => e.type === "tool-call" && e.status === "completed")).toBe(true);
    const doneEv = events.find((e) => e.type === "done");
    expect(doneEv?.type === "done" && doneEv.content).toBe("Result: selected");

    // Verify ACP session ID persisted in SQLite
    expect(db.getBot("assistant")?.antigravity.acpSessionId).toMatch(/^sess-/);
    expect(pool.getActiveWorkerCount()).toBe(1);

    // 2. Wait for 120ms scale-to-zero idle reaper
    await new Promise((r) => setTimeout(r, 260));
    expect(pool.getActiveWorkerCount()).toBe(0);

    // 3. Follow-up turn lazily respawns and resumes persisted session
    const events2: SseTurnEvent[] = [];
    await pool.runTurn(db.getBot("assistant")!, "Hello again", (ev) => events2.push(ev));
    const done2 = events2.find((e) => e.type === "done");
    expect(done2?.type === "done" && done2.content).toBe("Echo: Hello again");
  });
});
