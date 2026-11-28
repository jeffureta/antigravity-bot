import { useCallback, useEffect, useState } from "react";
import type {
  ActiveTurnSnapshot,
  BotRecord,
  TranscriptRecord,
} from "../../shared/types";
import { GrokBotApp } from "./grok-bot";
import { ConnectPhoneModal } from "./components/grok-bot/ConnectPhoneModal";
import { PairingLockScreen } from "./components/grok-bot/PairingLockScreen";
import {
  antigravityApi,
  antigravityReplyAdapter,
  useWakeResync,
} from "./lib/api/antigravityClient";
import type {
  GrokBotAgent,
  GrokBotContent,
  GrokBotTranscriptEntry,
} from "./lib/grok-bot/types";
import type { AgentHue } from "./lib/types";
import { resolveThemeValue, syncDocumentTheme } from "./lib/theme";

function mapTranscriptRecord(rec: TranscriptRecord): GrokBotTranscriptEntry | null {
  const p = rec.payload;
  switch (rec.kind) {
    case "message":
      return {
        kind: "message",
        id: rec.id,
        role: (p.role as "user" | "assistant") ?? "user",
        content: String(p.content ?? ""),
        timestampMs: rec.timestampMs,
      };
    case "send-message":
      return {
        kind: "send-message",
        id: rec.id,
        timestampMs: rec.timestampMs,
        message: { type: "text", content: String(p.content ?? "") },
      };
    case "thinking":
      return {
        kind: "thinking",
        id: rec.id,
        timestampMs: rec.timestampMs,
        text: String(p.text ?? ""),
        status: (p.status as "thinking" | "complete" | "stopped") ?? "complete",
      };
    case "tool-call":
      return {
        kind: "tool-call",
        id: rec.id,
        timestampMs: rec.timestampMs,
        toolCallId: String(p.toolCallId ?? rec.id),
        title: String(p.title ?? "Tool call"),
        toolKind: typeof p.toolKind === "string" ? p.toolKind : undefined,
        status: (p.status as any) ?? "completed",
        inputSummary: typeof p.inputSummary === "string" ? p.inputSummary : undefined,
        output: typeof p.output === "string" ? p.output : undefined,
      };
    case "approval":
      return {
        kind: "approval",
        id: rec.id,
        timestampMs: rec.timestampMs,
        approvalId: String(p.approvalId ?? rec.id),
        toolTitle: String(p.toolTitle ?? "Approval requested"),
        toolDetail: typeof p.toolDetail === "string" ? p.toolDetail : undefined,
        options: Array.isArray(p.options) ? (p.options as any[]) : [],
        decision: (p.decision as any) ?? null,
      };
    default:
      return null;
  }
}

export function buildGrokBotContent(
  bots: BotRecord[],
  transcripts: Record<string, TranscriptRecord[]>,
  activeTurns: Record<string, ActiveTurnSnapshot>,
): GrokBotContent {
  return {
    appName: "Antigravity Bot",
    viewer: { name: "You", initials: "YO" },
    replies: [],
    settings: [
      {
        id: "notifications",
        label: "Completion alerts",
        description: "Show unread dot when a background bot finishes",
        isEnabled: true,
      },
    ],
    agents: bots.map((bot) => {
      const entries = (transcripts[bot.id] ?? [])
        .map(mapTranscriptRecord)
        .filter((e): e is GrokBotTranscriptEntry => Boolean(e));

      const active = activeTurns[bot.id];
      if (active) {
        if (active.thinkingText) {
          entries.push({
            kind: "thinking",
            id: `live-th-${active.turnId}`,
            text: active.thinkingText,
            status: active.thinkingDone ? "complete" : "thinking",
            timestampMs: active.startedAt,
          });
        }
        if (active.outputText) {
          entries.push({
            kind: "send-message",
            id: `live-msg-${active.turnId}`,
            streaming: true,
            timestampMs: active.startedAt,
            message: { type: "text", content: active.outputText },
          });
        }
      }

      const agent: GrokBotAgent = {
        id: bot.id,
        botId: bot.id,
        name: bot.name,
        title: bot.title,
        description: bot.description,
        hue: bot.hue as AgentHue,
        avatarModel: bot.avatarModel as GrokBotAgent["avatarModel"],
        lastEntry: bot.lastEntryText
          ? { kind: "text", text: bot.lastEntryText }
          : null,
        lastActivityAt: bot.lastActivityAt,
        hasUnread: bot.hasUnread,
        unreadCount: bot.unreadCount,
        isPinned: bot.isPinned,
        isRunning: Boolean(active),
        isComposingMessage: Boolean(active),
        status: active?.pendingApproval
          ? { icon: "clock", label: "Approval needed" }
          : null,
        isGroup: false,
        memberIds: [],
        antigravity: bot.antigravity,
      };

      return { agent, transcript: entries };
    }),
  };
}

export default function App() {
  const [authState, setAuthState] = useState<{
    checked: boolean;
    authenticated: boolean;
    isLocalhost: boolean;
    error: string | null;
  }>({
    checked: false,
    authenticated: false,
    isLocalhost: false,
    error: null,
  });
  const [content, setContent] = useState<GrokBotContent | null>(null);
  const [phoneModalOpen, setPhoneModalOpen] = useState(false);

  const loadWorkspace = useCallback(async () => {
    const data = await antigravityApi.getBots();
    setContent(
      buildGrokBotContent(data.bots, data.transcripts, data.activeTurns),
    );
  }, []);

  const bootstrapAuthAndData = useCallback(async () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const pairToken = params.get("pair");
      if (pairToken) {
        try {
          await antigravityApi.pairWithBootstrap(pairToken);
          params.delete("pair");
          const nextSearch = params.toString();
          window.history.replaceState(
            {},
            "",
            `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}`,
          );
        } catch (err) {
          setAuthState({
            checked: true,
            authenticated: false,
            isLocalhost: false,
            error: err instanceof Error ? err.message : "QR pairing expired",
          });
          return;
        }
      }

      const status = await antigravityApi.getAuthStatus();
      setAuthState({
        checked: true,
        authenticated: status.authenticated,
        isLocalhost: status.isLocalhost,
        error: null,
      });

      if (status.authenticated) {
        await loadWorkspace();
      }
    } catch (err) {
      setAuthState({
        checked: true,
        authenticated: false,
        isLocalhost: false,
        error: err instanceof Error ? err.message : "Connection failed",
      });
    }
  }, [loadWorkspace]);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem("baby-grok-bot-theme") as
        | "auto"
        | "cursor-light"
        | "antigravity-onyx"
        | "antigravity-midnight"
        | "antigravity-tokyo-night"
        | "cursor-dark"
        | null;
      const systemDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
      syncDocumentTheme(resolveThemeValue(stored ?? "auto", Boolean(systemDark)));
    } catch {
      syncDocumentTheme("antigravity-onyx");
    }
  }, []);

  useEffect(() => {
    void bootstrapAuthAndData();
  }, [bootstrapAuthAndData]);

  useEffect(() => {
    const handler = () => setPhoneModalOpen(true);
    window.addEventListener("agybot:open-phone-modal", handler);
    return () => window.removeEventListener("agybot:open-phone-modal", handler);
  }, []);

  useWakeResync(authState.authenticated, loadWorkspace);

  if (!authState.checked) {
    return (
      <div className="flex h-dvh items-center justify-center bg-[#07080e] text-[13px] text-white/60">
        Connecting to Antigravity Bot...
      </div>
    );
  }

  if (!authState.authenticated) {
    return (
      <PairingLockScreen
        initialError={authState.error}
        onPaired={() => {
          setAuthState((s) => ({ ...s, authenticated: true, error: null }));
          void loadWorkspace();
        }}
      />
    );
  }

  if (!content) {
    return (
      <div className="flex h-dvh items-center justify-center bg-[#07080e] text-[13px] text-white/60">
        Loading bots...
      </div>
    );
  }

  return (
    <div className="h-dvh">
      <GrokBotApp
        activeConversationId={content.agents[0]?.agent.id}
        className="h-full"
        content={content}
        integrations={{ reply: antigravityReplyAdapter }}
      />
      {authState.isLocalhost ? (
        <ConnectPhoneModal
          onClose={() => setPhoneModalOpen(false)}
          open={phoneModalOpen}
        />
      ) : null}
    </div>
  );
}
