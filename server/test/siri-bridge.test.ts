import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatForSpeech,
  parseVoiceInput,
  SiriBridgeService,
} from "../src/siri/siriBridge.js";
import { BotDatabase } from "../src/db/database.js";
import { ApprovalBroker } from "../src/acp/approvalBroker.js";
import { MemoryGovernor } from "../src/capacity/memoryGovernor.js";
import { AgyWorkerPool } from "../src/acp/workerPool.js";

describe("siriBridge speech formatter and turn orchestration", () => {
  it("formats markdown into clean spoken text and handles code snippets & links", () => {
    const raw = `
### Task Summary
Here is what I found:
\`\`\`bash
npm run build
\`\`\`
Check out [Antigravity Docs](https://antigravity.google) for more **important** details! Also visit https://example.com for info.
`;
    const speech = formatForSpeech(raw, 200);
    expect(speech).not.toContain("```");
    expect(speech).not.toContain("###");
    expect(speech).not.toContain("**");
    expect(speech).not.toContain("https://");
    expect(speech).toContain("I've included a code snippet in Antigravity Bot.");
    expect(speech).toContain("Antigravity Docs");
    expect(speech).toContain("a link in Antigravity Bot");
  });

  it("parses voice commands and bot routing prefixes", () => {
    const bots = [
      { id: "siri-voice", name: "Siri Voice" },
      { id: "builder", name: "Builder" },
      { id: "researcher", name: "Researcher" },
    ] as any;

    expect(parseVoiceInput("Status.", bots)).toEqual({
      kind: "command",
      command: "status",
      botId: null,
      cleanPrompt: "",
    });

    expect(parseVoiceInput("New chat", bots)).toEqual({
      kind: "command",
      command: "new_chat",
      botId: null,
      cleanPrompt: "",
    });

    expect(parseVoiceInput("Tell Builder to build the project", bots)).toEqual({
      kind: "prompt",
      command: null,
      botId: "builder",
      cleanPrompt: "build the project",
    });

    expect(parseVoiceInput("Tell me a funny joke", bots)).toEqual({
      kind: "prompt",
      command: null,
      botId: null,
      cleanPrompt: "Tell me a funny joke",
    });
  });

  it("orchestrates Siri turns: synchronous completion, approval handoff, and timeout fallback", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "siri-bridge-"));
    const db = new BotDatabase(path.join(dir, "db.sqlite"), path.join(dir, "ws"));
    const approvalBroker = new ApprovalBroker();
    const memoryGovernor = new MemoryGovernor(512, () => "page size of 16384 bytes\nPages free: 50000.");
    const fakeCliPath = path.resolve(__dirname, "fake-acp-cli.mjs");

    const workerPool = new AgyWorkerPool({
      db,
      approvalBroker,
      memoryGovernor,
      agyBin: fakeCliPath,
    });

    const pushed: Array<{ title: string; body: string }> = [];
    const fakePushService = {
      notifyAll: async (req: any) => {
        pushed.push(req);
        return { ok: true, deliveredCount: 1, prunedCount: 0 };
      },
    } as any;

    const siriBridge = new SiriBridgeService({
      db,
      workerPool,
      approvalBroker,
      pushService: fakePushService,
      defaultDeadlineMs: 3000,
    });

    // 1. Synchronous completion
    const res1 = await siriBridge.handleAsk({
      prompt: "Say hello",
    });
    expect(res1.ok).toBe(true);
    expect(res1.status).toBe("completed");
    expect(res1.speech).toContain("Echo: Say hello");

    // 2. Approval prompt handoff
    const res2 = await siriBridge.handleAsk({
      prompt: "Run ls -la NEED_APPROVAL",
    });
    expect(res2.ok).toBe(true);
    expect(res2.status).toBe("needs_approval");
    expect(res2.speech).toContain("approval");
    expect(res2.approvalId).toBeTruthy();

    // Resolve the approval so the bot finishes turn 2 before turn 3 starts
    approvalBroker.resolveApproval(res2.approvalId!, { optionId: "allow_once" });
    await new Promise((r) => setTimeout(r, 100));

    // 3. Timeout handoff (SLOW_STREAM)
    const res3 = await siriBridge.handleAsk({
      prompt: "Do heavy work SLOW_STREAM",
      timeoutMs: 1000,
    });
    expect(res3.ok).toBe(true);
    expect(res3.status).toBe("pending");
    expect(res3.speech).toContain("still working on that");

    await workerPool.shutdownAll();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
