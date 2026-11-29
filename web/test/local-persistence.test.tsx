import { render, screen, waitFor, act } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  localDb,
  mergeTranscriptEntries,
  reconcileTranscriptWithPending,
  type PendingMessageRecord,
} from "../src/lib/storage/localDb";
import {
  GrokBotStoreProvider,
  useActiveTranscript,
  useGrokBotActions,
  useGrokBotStore,
} from "../src/lib/grok-bot/store";
import type { GrokBotContent, GrokBotTranscriptEntry } from "../src/lib/grok-bot/types";
import type { SyncDeltaResponse } from "../../shared/types";

function makeBaseContent(): GrokBotContent {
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
        transcript: [
          {
            kind: "message",
            id: "usr-1",
            role: "user",
            content: "Initial prompt",
            timestampMs: 1000,
          },
        ],
      },
    ],
  };
}

describe("IndexedDB local persistence, delta sync & offline-first recovery", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await localDb.clearAllForTests();
    vi.restoreAllMocks();
  });

  it("persists per-device drafts, pending messages, and reconciles clientMessageId cleanly", async () => {
    await localDb.saveDraft("assistant", "Draft message in progress");
    expect(await localDb.getDraft("assistant")).toBe("Draft message in progress");
    await localDb.clearDraft("assistant");
    expect(await localDb.getDraft("assistant")).toBe("");

    const pending: PendingMessageRecord[] = [
      {
        id: "usr-confirmed",
        botId: "assistant",
        content: "Already saved by server",
        timestampMs: 1500,
        status: "failed",
        errorSummary: "Timeout",
      },
      {
        id: "usr-unsent",
        botId: "assistant",
        content: "Lost during server restart",
        timestampMs: 2000,
        status: "failed",
        errorSummary: "Server restarting",
      },
    ];

    const serverEntries: GrokBotTranscriptEntry[] = [
      {
        kind: "message",
        id: "usr-confirmed",
        role: "user",
        content: "Already saved by server",
        timestampMs: 1500,
      },
    ];

    const { entries, confirmedIds } = reconcileTranscriptWithPending(serverEntries, pending);
    expect(confirmedIds).toEqual(["usr-confirmed"]);
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      id: "usr-unsent",
      kind: "message",
      role: "user",
      content: "Lost during server restart",
      deliveryStatus: "failed",
    });

    const merged = mergeTranscriptEntries(entries, [
      {
        kind: "send-message",
        id: "msg-reply-1",
        timestampMs: 2500,
        message: { type: "text", content: "Reply from another device" },
      },
    ]);
    expect(merged.map((e) => e.id)).toEqual([
      "usr-confirmed",
      "usr-unsent",
      "msg-reply-1",
    ]);
  });

  it("saves outgoing user message to localDb before HTTP send and marks Not delivered on failure", async () => {
    const failingAdapter = {
      stream: vi.fn(async () => {
        throw new Error("TypeError: Failed to fetch");
      }),
    };

    function Harness() {
      const actions = useGrokBotActions();
      const transcript = useActiveTranscript();
      return (
        <div>
          <button onClick={() => actions.sendMessage("Do not lose me")} type="button">
            Send
          </button>
          <div data-testid="entries">
            {transcript.map((e) => (
              <div data-kind={e.kind} data-status={(e as any).deliveryStatus ?? ""} key={e.id}>
                {e.kind === "message"
                  ? e.content
                  : e.kind === "error"
                    ? e.error.code
                    : ""}
              </div>
            ))}
          </div>
        </div>
      );
    }

    render(
      <GrokBotStoreProvider
        activeAgentId="assistant"
        content={makeBaseContent()}
        integrations={{ reply: failingAdapter }}
      >
        <Harness />
      </GrokBotStoreProvider>,
    );

    await act(async () => {
      screen.getByText("Send").click();
    });

    await waitFor(() => {
      const failedMsg = document.querySelector('[data-kind="message"][data-status="failed"]');
      expect(failedMsg?.textContent).toBe("Do not lose me");
      const errCard = document.querySelector('[data-kind="error"]');
      expect(errCard?.textContent).toBe("E_NETWORK_UNREACHABLE");
    });

    const pending = await localDb.listPendingMessages("assistant");
    expect(pending).toHaveLength(1);
    expect(pending[0].content).toBe("Do not lose me");
    expect(pending[0].status).toBe("failed");
  });

  it("applies multi-device SyncDeltaResponse and live SyncStreamEvent without duplicating entries", async () => {
    let capturedActions: ReturnType<typeof useGrokBotActions> | null = null;

    function Harness() {
      const { state, actions } = useGrokBotStore();
      capturedActions = actions;
      const transcript = state.transcripts["assistant"] ?? [];
      return (
        <ul data-testid="list">
          {transcript.map((e) => (
            <li key={e.id}>{e.id}</li>
          ))}
        </ul>
      );
    }

    render(
      <GrokBotStoreProvider activeAgentId="assistant" content={makeBaseContent()}>
        <Harness />
      </GrokBotStoreProvider>,
    );

    const delta: SyncDeltaResponse = {
      syncRev: 5,
      bots: [],
      updatedEntries: [
        {
          id: "usr-from-ipad",
          botId: "assistant",
          kind: "message",
          timestampMs: 2000,
          payload: { role: "user", content: "Sent from iPad Air M2" },
        },
      ],
      clearedBotIds: [],
      activeTurns: {},
    };

    await act(async () => {
      capturedActions!.applySyncDelta(delta);
      capturedActions!.applyLiveSyncEvent({
        type: "transcript-upsert",
        syncRev: 5,
        entry: delta.updatedEntries[0],
      });
    });

    const items = Array.from(document.querySelectorAll('[data-testid="list"] li')).map(
      (li) => li.textContent,
    );
    expect(items).toEqual(["usr-1", "usr-from-ipad"]);
  });
});
