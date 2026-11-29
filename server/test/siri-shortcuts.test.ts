import { describe, expect, it } from "vitest";
import {
  generateAskAntigravityShortcutXml,
  generateAskGeminiShortcutXml,
  generateChatLoopShortcutXml,
  materializeShortcutFile,
} from "../src/siri/shortcutBuilder.js";

describe("Apple Shortcuts generator and macOS signer", () => {
  it("generates Ask Antigravity XML with Bearer auth, Cloudflare endpoint, and Gemini failover", () => {
    const xml = generateAskAntigravityShortcutXml({
      baseUrl: "https://bot.example.com",
      siriToken: "test-token-12345",
    });

    expect(xml).toContain("Ask Antigravity");
    expect(xml).toContain("https://bot.example.com/api/siri/ask");
    expect(xml).toContain("Bearer test-token-12345");
    expect(xml).toContain("generativelanguage.googleapis.com");
    expect(xml).toContain("gemini-3.8-flash");
    expect(xml).toContain("WFWorkflowImportQuestions");
    expect(xml).toContain("WFWorkflowActions");
  });

  it("generates Ask Gemini XML with direct low-latency Gemini Interactions call", () => {
    const xml = generateAskGeminiShortcutXml();

    expect(xml).toContain("Ask Gemini");
    expect(xml).toContain("generativelanguage.googleapis.com");
    expect(xml).toContain("gemini-3.8-flash");
    expect(xml).toContain("thinking_level");
    expect(xml).toContain("low");
  });

  it("generates Chat Loop XML with bounded repeat and stop-phrase breaks", () => {
    const xml = generateChatLoopShortcutXml({
      baseUrl: "https://bot.example.com",
      siriToken: "test-token-12345",
    });

    expect(xml).toContain("Chat with Antigravity");
    expect(xml).toContain("is.workflow.actions.repeat.count");
    expect(xml).toContain("https://bot.example.com/api/siri/ask");
  });

  it("materializes shortcut files using plutil and shortcuts sign fallback", async () => {
    const fakeRunner = (cmd: string) => {
      if (cmd.includes("shortcuts sign")) {
        return "Signed shortcut created";
      }
      return "";
    };

    const xml = generateAskGeminiShortcutXml();
    const result = await materializeShortcutFile(xml, {
      runner: fakeRunner,
      signMode: "mock",
    });

    expect(result.data).toBeInstanceOf(Buffer);
    expect(result.data.length).toBeGreaterThan(0);
  });
});
