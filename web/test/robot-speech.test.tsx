import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearRobotSpeechForTests,
  robotSpeechEngine,
} from "../src/lib/voice/robotSpeechEngine";
import { AgentSettingsPanel } from "../src/components/grok-bot/AgentSettingsPanel";
import { GrokBotStoreProvider } from "../src/lib/grok-bot/store";
import type { GrokBotContent } from "../src/lib/grok-bot/types";

describe("RobotSpeechEngine & Voice UI", () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearRobotSpeechForTests();
    vi.restoreAllMocks();
  });

  it("persists voice preset, speed, and autoRead settings", () => {
    expect(robotSpeechEngine.getSettings()).toEqual({
      preset: "zarvox",
      rate: 1.0,
      autoRead: false,
    });

    robotSpeechEngine.updateSettings({
      preset: "trinoids",
      rate: 1.25,
      autoRead: true,
    });

    expect(robotSpeechEngine.getSettings()).toEqual({
      preset: "trinoids",
      rate: 1.25,
      autoRead: true,
    });
    expect(window.localStorage.getItem("agybot-voice-settings-v1")).toContain(
      "trinoids",
    );
  });

  it("falls back to window.speechSynthesis when /api/tts fails and stops cleanly", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    let activeUtterance: any = null;
    const speakMock = vi.fn((utterance: SpeechSynthesisUtterance) => {
      activeUtterance = utterance;
    });
    const cancelMock = vi.fn(() => {
      activeUtterance?.onend?.(new Event("end") as any);
    });

    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: speakMock,
        cancel: cancelMock,
        getVoices: () => [],
      },
    });
    (globalThis as any).SpeechSynthesisUtterance = class MockUtterance {
      text: string;
      rate = 1;
      pitch = 1;
      onend: ((ev: any) => void) | null = null;
      onerror: ((ev: any) => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    };

    const promise = robotSpeechEngine.speak({
      entryId: "msg-1",
      agentId: "assistant",
      text: "Hello world",
    });

    await waitFor(() => {
      expect(speakMock).toHaveBeenCalledTimes(1);
    });
    expect(robotSpeechEngine.getPlayback().speakingEntryId).toBe("msg-1");

    robotSpeechEngine.stop();
    expect(cancelMock).toHaveBeenCalled();
    expect(robotSpeechEngine.getPlayback().status).toBe("idle");
    await promise;
  });

  it("renders Voice (Read Out Loud) controls in AgentSettingsPanel", () => {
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
    const select = screen.getByLabelText("Robot voice preset") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "fred" } });
    expect(robotSpeechEngine.getSettings().preset).toBe("fred");
  });
});
