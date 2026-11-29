import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  browserSpeechEngine,
  chunkTextForSpeech,
  clearBrowserSpeechForTests,
  filterHumanVoices,
  selectBestHumanVoice,
} from "../src/lib/voice/browserSpeechEngine";
import { AgentSettingsPanel } from "../src/components/grok-bot/AgentSettingsPanel";
import { GrokBotStoreProvider } from "../src/lib/grok-bot/store";
import type { GrokBotContent } from "../src/lib/grok-bot/types";

function mockVoice(name: string, lang = "en-US", voiceURI = name): SpeechSynthesisVoice {
  return {
    name,
    lang,
    voiceURI,
    default: false,
    localService: true,
  };
}

describe("BrowserSpeechEngine & Human Voice UI", () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearBrowserSpeechForTests();
    vi.restoreAllMocks();
  });

  it("filters out robotic/novelty voices and selects the best natural human voice", () => {
    const voices = [
      mockVoice("Zarvox", "en-US"),
      mockVoice("Trinoids", "en-US"),
      mockVoice("Fred", "en-US"),
      mockVoice("Albert", "en-US"),
      mockVoice("Samantha", "en-US"),
      mockVoice("Samantha (Enhanced)", "en-US"),
      mockVoice("Google US English", "en-US"),
    ];

    const human = filterHumanVoices(voices);
    expect(human.map((v) => v.name)).toEqual([
      "Samantha",
      "Samantha (Enhanced)",
      "Google US English",
    ]);

    const best = selectBestHumanVoice(voices, "auto", "en-US");
    expect(best?.name).toBe("Samantha (Enhanced)");
  });

  it("chunks long replies into sentence segments and speaks with natural pitch (1.0) via window.speechSynthesis", async () => {
    const chunks = chunkTextForSpeech(
      "First sentence is clear. Second sentence adds detail. " + "Word ".repeat(60) + "End.",
      120,
    );
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(120);
    }

    const spokenUtterances: Array<{ text: string; pitch: number; rate: number; voice: any }> = [];
    const speakMock = vi.fn((u: any) => {
      spokenUtterances.push({ text: u.text, pitch: u.pitch, rate: u.rate, voice: u.voice });
      queueMicrotask(() => u.onend?.(new Event("end")));
    });
    const cancelMock = vi.fn();

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: speakMock,
        cancel: cancelMock,
        getVoices: () => [mockVoice("Samantha (Enhanced)", "en-US"), mockVoice("Zarvox", "en-US")],
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    (globalThis as any).SpeechSynthesisUtterance = class MockUtterance {
      text: string;
      rate = 1;
      pitch = 1;
      voice: any = null;
      onend: ((ev: any) => void) | null = null;
      onerror: ((ev: any) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await browserSpeechEngine.speak({
      entryId: "ast-1",
      agentId: "assistant",
      text: "Hello human. This is a natural voice test.",
    });

    // Must NOT hit any server /api/tts endpoint
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(speakMock).toHaveBeenCalled();
    expect(spokenUtterances[0].pitch).toBe(1);
    expect(spokenUtterances[0].voice?.name).toBe("Samantha (Enhanced)");
  });

  it("persists Browser voice settings and renders Browser voice dropdown in AgentSettingsPanel", () => {
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: vi.fn(),
        cancel: vi.fn(),
        getVoices: () => [
          mockVoice("Samantha (Enhanced)", "en-US", "samantha-enh"),
          mockVoice("Zarvox", "en-US", "zarvox"),
        ],
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const content: GrokBotContent = {
      appName: "Antigravity Bot",
      viewer: { name: "You", initials: "YO" },
      replies: [],
      settings: [],
      agents: [
        {
          agent: {
            id: "assistant",
            name: "Assistant",
            hue: "cobalt",
            isPinned: true,
            lastEntry: null,
            lastActivityAt: 1000,
            hasUnread: false,
            isRunning: false,
            isComposingMessage: false,
            status: null,
            isGroup: false,
            memberIds: [],
          },
          transcript: [],
        },
      ],
    };

    render(
      <GrokBotStoreProvider activeAgentId="assistant" content={content}>
        <AgentSettingsPanel agentId="assistant" />
      </GrokBotStoreProvider>,
    );

    expect(screen.getByText("Voice (Read Out Loud)")).toBeTruthy();
    const select = screen.getByLabelText("Browser voice") as HTMLSelectElement;
    expect(select.innerHTML).toContain("Samantha (Enhanced)");
    expect(select.innerHTML).not.toContain("Zarvox");

    fireEvent.change(select, { target: { value: "samantha-enh" } });
    expect(browserSpeechEngine.getSettings().voiceURI).toBe("samantha-enh");
    expect(window.localStorage.getItem("agybot-browser-voice-settings-v1")).toContain(
      "samantha-enh",
    );
  });
});
