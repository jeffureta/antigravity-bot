import { describe, expect, it, vi } from "vitest";
import {
  ROBOT_VOICE_PRESETS,
  stripMarkdownForSpeech,
  synthesizeSpeech,
} from "../src/tts/robotVoiceService.js";

describe("RobotVoiceService", () => {
  it("strips markdown syntax, fenced code blocks, and URLs cleanly for speech", () => {
    const md = [
      "# Status Update",
      "Check [the docs](https://example.com/docs) and https://foo.bar/baz.",
      "Here is `inlineCode()` and **bold** text:",
      "```ts",
      "const x = 1;",
      "```",
      "- Item one",
    ].join("\n");

    const plain = stripMarkdownForSpeech(md);
    expect(plain).not.toContain("```");
    expect(plain).not.toContain("const x = 1");
    expect(plain).toContain("Code block omitted.");
    expect(plain).toContain("the docs");
    expect(plain).not.toContain("https://");
    expect(plain).toContain("inlineCode()");
    expect(plain).toContain("bold");
  });

  it("validates preset allowlist and clamps rate and max text length", async () => {
    expect(ROBOT_VOICE_PRESETS.map((p) => p.id)).toEqual([
      "zarvox",
      "trinoids",
      "fred",
      "cyber-dsp",
    ]);

    const runner = vi.fn(async (_args: string[], outPath: string) => {
      const fs = await import("node:fs");
      fs.writeFileSync(outPath, Buffer.from("FAKE_M4A_DATA"));
    });

    await expect(
      synthesizeSpeech({ text: "hello", voice: "invalid-voice" as any }, { runSay: runner }),
    ).rejects.toThrow(/Unsupported voice preset/i);

    const longText = "a".repeat(3000);
    const res = await synthesizeSpeech(
      { text: longText, voice: "zarvox", rate: 999 },
      { runSay: runner },
    );

    expect(res.contentType).toBe("audio/mp4");
    expect(res.audio.toString()).toBe("FAKE_M4A_DATA");
    expect(runner).toHaveBeenCalledTimes(1);
    const args = runner.mock.calls[0][0];
    expect(args).toContain("Zarvox");
    expect(args).toContain("300"); // clamped max rate
    // Text argument length capped <= 2500
    expect(args[args.length - 1].length).toBeLessThanOrEqual(2500);
  });
});
