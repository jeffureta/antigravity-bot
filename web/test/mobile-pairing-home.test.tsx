import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PairingLockScreen } from "../src/components/grok-bot/PairingLockScreen";
import { GrokBotMobileApp } from "../src/components/grok-bot/GrokBotMobileApp";
import { MobileChat } from "../src/components/grok-bot/MobileChat";
import { MobileChatList } from "../src/components/grok-bot/MobileChatList";
import { GrokBotStoreProvider } from "../src/lib/grok-bot/store";
import type { GrokBotAgent, GrokBotContent } from "../src/lib/grok-bot/types";
import * as formatModule from "../src/lib/grok-bot/format";
import * as syncStatusModule from "../src/lib/grok-bot/syncStatus";

const WEB_SRC_DIR = path.resolve(__dirname, "../src");

afterEach(() => {
  cleanup();
});

describe("Increment A: CSS --color-white integrity & theme-aware PairingLockScreen", () => {
  beforeEach(() => {
    document.documentElement.className = "";
    delete document.documentElement.dataset.theme;
    window.localStorage.clear();
  });

  it("does not override Tailwind v4 --color-white with bare HSL channels in tokens.css", () => {
    const tokensCss = fs.readFileSync(
      path.join(WEB_SRC_DIR, "styles/tokens.css"),
      "utf-8",
    );
    expect(tokensCss).not.toMatch(/--color-white\s*:/);
    expect(tokensCss).toContain("--color-hsl-white:0 0% 100%");
    expect(tokensCss).toContain("--background:var(--color-hsl-white)");
  });

  it("renders PairingLockScreen with semantic Antigravity theme tokens, 6-digit PIN filter, and theme toggle", () => {
    const onPaired = vi.fn();
    const { container } = render(<PairingLockScreen onPaired={onPaired} />);

    const screenEl = container.querySelector("[data-pairing-screen]");
    const cardEl = container.querySelector("[data-pairing-card]");
    expect(screenEl).toBeTruthy();
    expect(cardEl).toBeTruthy();

    const src = fs.readFileSync(
      path.join(WEB_SRC_DIR, "components/grok-bot/PairingLockScreen.tsx"),
      "utf-8",
    );
    expect(src).not.toContain("bg-[#07080e]");
    expect(src).not.toMatch(/text-white\//);

    const input = screen.getByLabelText("6-Digit Pairing PIN") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "12a34b56" } });
    expect(input.value).toBe("123456");

    const toggle = screen.getByRole("button", { name: /Switch to (light|dark) theme/i });
    fireEvent.click(toggle);
    expect(document.documentElement.dataset.theme).toBeTruthy();
  });
});

describe("Increment B: stripMarkdownPreview & SyncStatusContext", () => {
  it("strips markdown formatting cleanly from chat previews", () => {
    const strip = (formatModule as Record<string, unknown>).stripMarkdownPreview as (
      text: string,
    ) => string;
    expect(typeof strip).toBe("function");

    expect(strip("Currently in London, it is **9°C–10°C (48°F–50°F)** ...")).toBe(
      "Currently in London, it is 9°C–10°C (48°F–50°F) ...",
    );
    expect(strip("## Heading\n- *italic* item with `code` and [link](https://example.com)")).toBe(
      "Heading italic item with code and link",
    );
    expect(strip("```ts\nconst x = 1;\n```\nDone!")).toBe("const x = 1; Done!");
  });

  it("provides SyncStatusContext with online defaults and custom retry callback", () => {
    const { SyncStatusProvider, useSyncStatus } = syncStatusModule as {
      SyncStatusProvider: React.ComponentType<{
        connectionState: "online" | "reconnecting" | "offline";
        onRetry: () => void;
        children: React.ReactNode;
      }>;
      useSyncStatus: () => {
        connectionState: "online" | "reconnecting" | "offline";
        onRetry: () => void;
      };
    };
    expect(typeof SyncStatusProvider).toBe("function");
    expect(typeof useSyncStatus).toBe("function");

    function Probe() {
      const { connectionState, onRetry } = useSyncStatus();
      return (
        <button onClick={onRetry} type="button">
          {connectionState}
        </button>
      );
    }

    const { rerender } = render(<Probe />);
    expect(screen.getByRole("button").textContent).toBe("online");

    const retrySpy = vi.fn();
    rerender(
      <SyncStatusProvider connectionState="reconnecting" onRetry={retrySpy}>
        <Probe />
      </SyncStatusProvider>,
    );
    const btn = screen.getByRole("button");
    expect(btn.textContent).toBe("reconnecting");
    fireEvent.click(btn);
    expect(retrySpy).toHaveBeenCalledTimes(1);
  });
});

function makeMobileHubAgents(): GrokBotAgent[] {
  return [
    {
      id: "assistant",
      botId: "assistant",
      name: "Assistant",
      title: "Generalist",
      hue: "cobalt",
      isPinned: true,
      lastEntry: {
        kind: "text",
        text: "Currently in London, it is **9°C–10°C (48°F–50°F)**",
      },
      lastActivityAt: Date.now() - 60_000,
      hasUnread: true,
      unreadCount: 2,
      isRunning: false,
      isComposingMessage: false,
      status: null,
      isGroup: false,
      memberIds: [],
    },
    {
      id: "builder",
      botId: "builder",
      name: "Builder",
      title: "Engineering",
      hue: "emerald",
      isPinned: false,
      lastEntry: null,
      lastActivityAt: Date.now() - 86_400_000,
      hasUnread: false,
      isRunning: false,
      isComposingMessage: false,
      status: null,
      isGroup: false,
      memberIds: [],
    },
  ];
}

function makeMobileHubContent(agents: GrokBotAgent[]): GrokBotContent {
  return {
    appName: "Antigravity Bot",
    viewer: { name: "You", initials: "YO" },
    replies: [],
    settings: [],
    agents: agents.map((agent) => ({ agent, transcript: [] })),
  };
}

describe("Increment C: Modern Mobile Hub, Inline Sync Status, Search & Bottom Thumb Bar", () => {
  it("renders spacious cards with stripped markdown, inline status + retry, quick-start prompts, and bottom thumb bar", () => {
    const agents = makeMobileHubAgents();
    const onOpenAgent = vi.fn();
    const onOpenCreate = vi.fn();
    const onOpenSettings = vi.fn();
    const onToggleTheme = vi.fn();
    const onQuickPrompt = vi.fn();
    const onRetry = vi.fn();

    const { SyncStatusProvider } = syncStatusModule;

    render(
      <GrokBotStoreProvider activeAgentId="assistant" content={makeMobileHubContent(agents)}>
        <SyncStatusProvider connectionState="reconnecting" onRetry={onRetry}>
          <MobileChatList
            activeAgentId="assistant"
            agents={agents}
            isDark={true}
            onOpenAgent={onOpenAgent}
            onOpenCreate={onOpenCreate}
            onOpenSettings={onOpenSettings}
            onQuickPrompt={onQuickPrompt}
            onToggleTheme={onToggleTheme}
            title="Antigravity Bot"
            viewer={{ name: "You", initials: "YO" }}
          />
        </SyncStatusProvider>
      </GrokBotStoreProvider>,
    );

    // Stripped markdown preview (no raw **)
    expect(screen.getByText(/Currently in London, it is 9°C–10°C/)).toBeTruthy();
    expect(screen.queryByText(/\*\*9°C/)).toBeNull();

    // Inline status & Retry button
    expect(screen.getByText(/Reconnecting to MacBook Air/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    // Wired YO profile button -> opens Settings
    fireEvent.click(screen.getByRole("button", { name: /You profile/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Bottom thumb dock controls
    const nav = screen.getByRole("navigation", { name: /Mobile navigation/i });
    expect(nav).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^Settings$/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: /Switch to light theme/i }));
    expect(onToggleTheme).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /^New$/i }));
    expect(onOpenCreate).toHaveBeenCalledTimes(1);

    // Search toggle & filtering
    fireEvent.click(screen.getByRole("button", { name: /^Search$/i }));
    const searchInput = screen.getByPlaceholderText(/Search bots/i);
    fireEvent.change(searchInput, { target: { value: "Build" } });
    expect(screen.queryByText("Assistant")).toBeNull();
    expect(screen.getByText("Builder")).toBeTruthy();

    // Clear search -> Quick Start returns & prompt triggers onQuickPrompt
    fireEvent.change(searchInput, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Close search/i }));

    const quickStartBtn = screen.getByRole("button", { name: /Summarize my priorities/i });
    fireEvent.click(quickStartBtn);
    expect(onQuickPrompt).toHaveBeenCalledWith(
      "assistant",
      expect.stringMatching(/Summarize my priorities/i),
    );
  });
});

describe("Increment D: Empty Chat Welcome Hero, Race-Free Prefill & Mobile Chat Status Strip", () => {
  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn();
  });

  it("opens chat and prefills MobileComposer without auto-sending when tapping a Quick-Start prompt on Mobile Home", () => {
    const streamSpy = vi.fn();
    const agents = makeMobileHubAgents();

    render(
      <GrokBotStoreProvider
        activeAgentId="assistant"
        content={makeMobileHubContent(agents)}
        integrations={{ reply: { stream: streamSpy } }}
      >
        <GrokBotMobileApp />
      </GrokBotStoreProvider>,
    );

    const quickStartBtn = screen.getByRole("button", {
      name: /Summarize my priorities/i,
    });
    fireEvent.click(quickStartBtn);

    // Should navigate to chat screen and prefill MobileComposer without calling stream
    const root = document.querySelector("[data-grok-bot-mobile-app]");
    expect(root?.getAttribute("data-mobile-screen")).toBe("chat");
    const textbox = screen.getByRole("textbox");
    expect(textbox.textContent).toContain("Summarize my priorities");
    expect(streamSpy).not.toHaveBeenCalled();
  });

  it("renders centered welcome hero in empty MobileChat, prefills on starter chip click, and shows inline status strip", () => {
    const streamSpy = vi.fn();
    const retrySpy = vi.fn();
    const agents = makeMobileHubAgents();
    const builder = agents[1];
    const { SyncStatusProvider } = syncStatusModule;

    render(
      <GrokBotStoreProvider
        activeAgentId="builder"
        content={makeMobileHubContent(agents)}
        integrations={{ reply: { stream: streamSpy } }}
      >
        <SyncStatusProvider connectionState="offline" onRetry={retrySpy}>
          <MobileChat
            agent={builder}
            agents={agents}
            entries={[]}
            onBack={vi.fn()}
          />
        </SyncStatusProvider>
      </GrokBotStoreProvider>,
    );

    // Inline status strip with Retry
    expect(screen.getByText(/Offline · Showing cached history/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    expect(retrySpy).toHaveBeenCalledTimes(1);

    // Centered empty chat welcome hero
    const hero = document.querySelector("[data-mobile-empty-hero]");
    expect(hero).toBeTruthy();

    const starterChip = hero!.querySelector("button");
    expect(starterChip).toBeTruthy();
    const chipText = starterChip!.textContent?.trim() ?? "";
    fireEvent.click(starterChip!);

    const textbox = screen.getByRole("textbox");
    expect(textbox.textContent).toContain(chipText);
    expect(streamSpy).not.toHaveBeenCalled();
  });
});


