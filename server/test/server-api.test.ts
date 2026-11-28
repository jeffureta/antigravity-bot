import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalBroker } from "../src/acp/approvalBroker.js";
import { ModelCatalogService } from "../src/acp/modelCatalog.js";
import { AgyWorkerPool } from "../src/acp/workerPool.js";
import { PairingAuthService } from "../src/auth/pairingAuth.js";
import { MemoryGovernor } from "../src/capacity/memoryGovernor.js";
import { BotDatabase } from "../src/db/database.js";
import { createAppServer } from "../src/http/server.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

describe("HTTP/SSE server and SQLite seeding", () => {
  it("seeds 3 starter bots, enforces remote auth, and serves API endpoints", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-api-"));
    const db = new BotDatabase(path.join(dir, "db.sqlite"), path.join(dir, "ws"));
    const auth = new PairingAuthService(path.join(dir, "pairing.json"));
    const approvalBroker = new ApprovalBroker();
    const memoryGovernor = new MemoryGovernor(512, () => "page size of 16384 bytes\nPages free: 50000.");
    const workerPool = new AgyWorkerPool({ db, approvalBroker, memoryGovernor });
    const modelCatalog = new ModelCatalogService("echo");

    const server = createAppServer({
      db,
      auth,
      workerPool,
      approvalBroker,
      modelCatalog,
      memoryGovernor,
      port: 0,
      webDistDir: path.join(dir, "missing-dist"),
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    cleanups.push(async () => {
      await workerPool.shutdownAll();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    // Localhost requests succeed without cookie
    const botsRes = await fetch(`${base}/api/bots`);
    expect(botsRes.status).toBe(200);
    const botsData = (await botsRes.json()) as { bots: Array<{ id: string; name: string }> };
    expect(botsData.bots.map((b) => b.id).sort()).toEqual(["assistant", "builder", "researcher"]);

    // Spoofed X-Forwarded-For is treated as remote -> 401
    const remoteRes = await fetch(`${base}/api/bots`, {
      headers: { "X-Forwarded-For": "100.64.0.99" },
    });
    expect(remoteRes.status).toBe(401);

    // Pair with PIN and access remotely
    const pin = auth.getCredentials().pin;
    const pairRes = await fetch(`${base}/api/auth/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "100.64.0.99" },
      body: JSON.stringify({ pin }),
    });
    expect(pairRes.status).toBe(200);
    const setCookie = pairRes.headers.get("set-cookie") ?? "";
    const cookieVal = setCookie.split(";")[0];

    const authedRemoteRes = await fetch(`${base}/api/health`, {
      headers: { "X-Forwarded-For": "100.64.0.99", Cookie: cookieVal },
    });
    expect(authedRemoteRes.status).toBe(200);
    const health = (await authedRemoteRes.json()) as { ok: boolean; activeWorkers: number };
    expect(health.ok).toBe(true);
    expect(health.activeWorkers).toBe(0);
  });
});
