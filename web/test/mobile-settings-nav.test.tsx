import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GrokBotMobileApp } from "../src/components/grok-bot/GrokBotMobileApp";
import { GrokBotStoreProvider, useGrokBotActions } from "../src/lib/grok-bot/store";
import type { GrokBotAgent, GrokBotContent } from "../src/lib/grok-bot/types";

afterEach(() => {
  cleanup();
});

function makeTestAgents(): GrokBotAgent[] {
  return [
    {
      id: "assistant",
      botId: "assistant",
      name: "Assistant",
      title: "Everyday AI Partner",
      hue: "cobalt",
      isPinned: true,
      lastEntry: null,
      lastActivityAt: Date.now(),
      hasUnread: false,
      isRunning: false,
      isComposingMessage: false,
      status: null,
      isGroup: false,
      memberIds: [],
    },
  ];
}

function makeTestContent(agents: GrokBotAgent[]): GrokBotContent {
  return {
    appName: "Antigravity Bot",
    viewer: { name: "You", initials: "YO" },
    replies: [],
    settings: [],
    agents: agents.map((agent) => ({ agent, transcript: [] })),
  };
}

function TestSettingsHarness() {
  const actions = useGrokBotActions();
  return (
    <>
      <button onClick={() => actions.openSettings("assistant")} type="button">
        Trigger Settings
      </button>
      <GrokBotMobileApp />
    </>
  );
}

describe("Mobile Settings Safe-Area Navigation & Dismissal", () => {
  it("renders non-collapsing safe-area header with prominent Back, centered title, Done button, and closes on Back", () => {
    const agents = makeTestAgents();

    render(
      <GrokBotStoreProvider activeAgentId="assistant" content={makeTestContent(agents)}>
        <TestSettingsHarness />
      </GrokBotStoreProvider>,
    );

    // Open settings via action button
    fireEvent.click(screen.getByRole("button", { name: "Trigger Settings" }));

    const dialog = screen.getByRole("dialog", { name: /Bot Settings/i });
    expect(dialog).toBeTruthy();

    // Check Back button
    const backBtn = screen.getByRole("button", { name: /Back to main menu|Back to chats/i });
    expect(backBtn).toBeTruthy();

    // Check Done button
    const doneBtn = screen.getByRole("button", { name: /^Done$/i });
    expect(doneBtn).toBeTruthy();

    // Check Header element styling class
    const header = dialog.querySelector("header");
    expect(header).toBeTruthy();
    expect(header?.classList.contains("baby-grok-bot-mobile-settings-header")).toBe(true);

    // Clicking Back closes the dialog
    fireEvent.click(backBtn);
    expect(screen.queryByRole("dialog", { name: /Bot Settings/i })).toBeNull();
  });

  it("closes Mobile Settings on Escape key", () => {
    const agents = makeTestAgents();

    render(
      <GrokBotStoreProvider activeAgentId="assistant" content={makeTestContent(agents)}>
        <TestSettingsHarness />
      </GrokBotStoreProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Trigger Settings" }));
    expect(screen.getByRole("dialog", { name: /Bot Settings/i })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    expect(screen.queryByRole("dialog", { name: /Bot Settings/i })).toBeNull();
  });

  it("closes Mobile Settings on left-edge swipe-right gesture", () => {
    const agents = makeTestAgents();

    render(
      <GrokBotStoreProvider activeAgentId="assistant" content={makeTestContent(agents)}>
        <TestSettingsHarness />
      </GrokBotStoreProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Trigger Settings" }));
    const dialog = screen.getByRole("dialog", { name: /Bot Settings/i });
    expect(dialog).toBeTruthy();

    // Swipe starts near left edge (x=15 <= 40) and drags right (dx=90 >= 60, dy=10 <= 40)
    fireEvent.touchStart(dialog, { touches: [{ clientX: 15, clientY: 100 }] });
    fireEvent.touchEnd(dialog, { changedTouches: [{ clientX: 105, clientY: 110 }] });

    expect(screen.queryByRole("dialog", { name: /Bot Settings/i })).toBeNull();
  });
});
