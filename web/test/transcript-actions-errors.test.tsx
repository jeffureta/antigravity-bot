import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { classifyTurnError } from "../../shared/errorFormatting";
import { ContextMenu } from "../src/components/grok-bot/ContextMenu";
import { GrokBotTranscript } from "../src/components/grok-bot/GrokBotTranscript";
import { GrokBotStoreProvider } from "../src/lib/grok-bot/store";
import type { GrokBotContent, GrokBotTranscriptEntry } from "../src/lib/grok-bot/types";

function makeTranscriptContent(entries: GrokBotTranscriptEntry[]): GrokBotContent {
  return {
    appName: "Antigravity Bot",
    viewer: { name: "You", initials: "YO" },
    replies: [],
    settings: [],
    agents: [
      {
        agent: {
          id: "assistant",
          botId: "assistant",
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
        transcript: entries,
      },
    ],
  };
}

describe("Message action bar, user Speak removal, and Error Card", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Element.prototype.scrollTo = vi.fn();
  });

  it("omits Speak from user messages in both inline bar and context menu, while keeping Speak/Copy/... on assistant messages", async () => {
    const entries: GrokBotTranscriptEntry[] = [
      {
        kind: "message",
        id: "usr-1",
        role: "user",
        content: "My user prompt",
        timestampMs: 1000,
      },
      {
        kind: "send-message",
        id: "ast-1",
        timestampMs: 2000,
        message: { type: "text", content: "Assistant reply" },
      },
    ];

    render(
      <GrokBotStoreProvider activeAgentId="assistant" content={makeTranscriptContent(entries)}>
        <div className="baby-grok-bot">
          <GrokBotTranscript entries={entries} />
          <ContextMenu />
        </div>
      </GrokBotStoreProvider>,
    );

    const userRow = document.querySelector('.baby-grok-bot-entry[data-role="user"]');
    const agentRow = document.querySelector('.baby-grok-bot-entry[data-role="agent"]');
    expect(userRow).toBeTruthy();
    expect(agentRow).toBeTruthy();

    // User row has NO Speak button, only Copy & More
    expect(userRow?.querySelector(".baby-grok-bot-message-action--speak")).toBeNull();
    expect(userRow?.querySelector('button[aria-label="Copy message"]')).toBeTruthy();
    expect(userRow?.querySelector('button[aria-label="More message actions"]')).toBeTruthy();

    // Assistant row HAS Speak, Copy, More
    expect(agentRow?.querySelector(".baby-grok-bot-message-action--speak")).toBeTruthy();
    expect(agentRow?.querySelector('button[aria-label="Copy message"]')).toBeTruthy();
    expect(agentRow?.querySelector('button[aria-label="More message actions"]')).toBeTruthy();

    // Opening "..." context menu on user message must NOT include "Read aloud"
    fireEvent.click(userRow!.querySelector('button[aria-label="More message actions"]')!);
    await waitFor(() => {
      expect(screen.getByRole("menu")).toBeTruthy();
    });
    expect(screen.queryByRole("menuitem", { name: /Read aloud/i })).toBeNull();
    expect(screen.getByRole("menuitem", { name: /Copy message/i })).toBeTruthy();

    // Opening "..." context menu on assistant message DOES include "Read aloud"
    fireEvent.click(agentRow!.querySelector('button[aria-label="More message actions"]')!);
    await waitFor(() => {
      expect(screen.getByRole("menuitem", { name: /Read aloud/i })).toBeTruthy();
    });
  });

  it("renders ErrorCard with plain-English explanation, Copy Debug Token, Technical Details, and Retry/Reset actions", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const structured = classifyTurnError({
      message: "Session not found: c5836729-2f35-441f-81c3-7a797d9d9ddc",
      botId: "assistant",
      sessionId: "c5836729-2f35-441f-81c3-7a797d9d9ddc",
      phase: "session/prompt",
      rpcMethod: "session/prompt",
      rpcCode: -32603,
    });

    const entries: GrokBotTranscriptEntry[] = [
      {
        kind: "message",
        id: "usr-failed",
        role: "user",
        content: "Please fix this",
        timestampMs: 1000,
        deliveryStatus: "failed",
        deliveryError: "Not delivered",
      },
      {
        kind: "error",
        id: "err-1",
        timestampMs: 2000,
        error: structured,
        failedMessageText: "Please fix this",
      },
    ];

    render(
      <GrokBotStoreProvider activeAgentId="assistant" content={makeTranscriptContent(entries)}>
        <GrokBotTranscript entries={entries} />
      </GrokBotStoreProvider>,
    );

    expect(screen.getByText("Agent session expired")).toBeTruthy();
    expect(screen.getByText("E_ACP_SESSION_NOT_FOUND")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Reset Session/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Not delivered.*Retry/i })).toBeTruthy();

    // Copy Debug Token
    const copyTokenBtn = screen.getByRole("button", { name: /Copy Debug Token/i });
    fireEvent.click(copyTokenBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(structured.debugToken);
    });

    // Toggle Technical Details
    const detailsBtn = screen.getByRole("button", { name: /Technical Details/i });
    fireEvent.click(detailsBtn);
    expect(screen.getByText(/c5836729-2f35-441f-81c3-7a797d9d9ddc/)).toBeTruthy();
  });
});
