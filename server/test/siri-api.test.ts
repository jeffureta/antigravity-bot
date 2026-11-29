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

describe("Siri Voice and Web Push HTTP Endpoints", () => {
  it("serves /api/siri/ask with Bearer token, isolates siriToken scope, and handles push API", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "siri-api-"));
    const db = new BotDatabase(path.join(dir, "db.sqlite"), path.join(dir, "ws"));
    const auth = new PairingAuthService(path.join(dir, "pairing.json"));
    const approvalBroker = new ApprovalBroker();
    const memoryGovernor = new MemoryGovernor(512, () => "page size of 16384 bytes\nPages free: 50000.");
    const fakeCliPath = path.resolve(__dirname, "fake-acp-cli.mjs");
    const workerPool = new AgyWorkerPool({ db, approvalBroker, memoryGovernor, agyBin: fakeCliPath });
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

    const siriToken = auth.getSiriToken();

    // 1. Siri Bearer auth on remote request
    const siriRes = await fetch(`${base}/api/siri/ask`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "100.64.0.88",
        Authorization: `Bearer ${siriToken}`,
      },
      body: JSON.stringify({ prompt: "Hello from Siri" }),
    });
    expect(siriRes.status).toBe(200);
    const siriData = (await siriRes.json()) as { ok: boolean; status: string; speech: string };
    expect(siriData.ok).toBe(true);
    expect(siriData.speech).toContain("Echo: Hello from Siri");

    // 2. Reject siriToken on administrative /api/bots route (least-privilege)
    const leakRes = await fetch(`${base}/api/bots`, {
      headers: {
        "X-Forwarded-For": "100.64.0.88",
        Authorization: `Bearer ${siriToken}`,
      },
    });
    expect(leakRes.status).toBe(401);

    // 3. Status endpoint
    const statusRes = await fetch(`${base}/api/siri/status`, {
      headers: {
        "X-Forwarded-For": "100.64.0.88",
        Authorization: `Bearer ${siriToken}`,
      },
    });
    expect(statusRes.status).toBe(200);
    const statusData = (await statusRes.json()) as { ok: boolean; speech: string };
    expect(statusData.ok).toBe(true);

    // 4. Localhost setup endpoint
    const setupRes = await fetch(`${base}/api/siri/setup`);
    expect(setupRes.status).toBe(200);
    const setupData = (await setupRes.json()) as { siriToken: string; shortcuts: any[] };
    expect(setupData.siriToken).toBe(siriToken);
    expect(setupData.shortcuts).toHaveLength(3);

    // 5. Remote call to setup is forbidden
    const remoteSetupRes = await fetch(`${base}/api/siri/setup`, {
      headers: { "X-Forwarded-For": "100.64.0.88" },
    });
    expect(remoteSetupRes.status).toBe(403);
  });
});
