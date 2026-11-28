import { useEffect, useRef } from "react";
import type {
  ActiveTurnSnapshot,
  ApprovalDecision,
  AuthStatusResponse,
  BotRecord,
  DaemonHealth,
  ModelOption,
  PairingInfoResponse,
  SseTurnEvent,
  TranscriptRecord,
} from "../../../../shared/types";
import type {
  GrokBotReplyAdapter,
  GrokBotReplyStreamEvent,
  GrokBotReplyStreamInput,
} from "../grok-bot/types";

export interface HydrateBotsPayload {
  bots: BotRecord[];
  transcripts: Record<string, TranscriptRecord[]>;
  activeTurns: Record<string, ActiveTurnSnapshot>;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const antigravityApi = {
  getAuthStatus: () => apiJson<AuthStatusResponse>("/api/auth/status"),
  pairWithPin: (pin: string) =>
    apiJson<{ ok: boolean }>("/api/auth/pair", {
      method: "POST",
      body: JSON.stringify({ pin }),
    }),
  pairWithBootstrap: (bootstrapToken: string) =>
    apiJson<{ ok: boolean }>("/api/auth/pair", {
      method: "POST",
      body: JSON.stringify({ bootstrapToken }),
    }),
  getPairingInfo: () => apiJson<PairingInfoResponse>("/api/auth/pairing"),
  rotatePairing: () =>
    apiJson<PairingInfoResponse>("/api/auth/rotate", { method: "POST" }),
  getHealth: () => apiJson<DaemonHealth>("/api/health"),
  getModels: (refresh = false) =>
    apiJson<{ models: ModelOption[] }>(`/api/models${refresh ? "?refresh=1" : ""}`),
  getBots: () => apiJson<HydrateBotsPayload>("/api/bots"),
  createBot: (input: { name: string; title?: string; systemPrompt?: string }) =>
    apiJson<{ bot: BotRecord }>("/api/bots", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateBot: (botId: string, patch: Record<string, unknown>) =>
    apiJson<{ bot: BotRecord }>(`/api/bots/${encodeURIComponent(botId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteBot: (botId: string) =>
    apiJson<{ ok: boolean }>(`/api/bots/${encodeURIComponent(botId)}`, {
      method: "DELETE",
    }),
  resetSession: (botId: string, clearTranscript = false) =>
    apiJson<{ ok: boolean; bot: BotRecord }>(
      `/api/bots/${encodeURIComponent(botId)}/reset-session`,
      {
        method: "POST",
        body: JSON.stringify({ clearTranscript }),
      },
    ),
  cancelTurn: (botId: string) =>
    apiJson<{ ok: boolean }>(`/api/bots/${encodeURIComponent(botId)}/cancel`, {
      method: "POST",
    }),
  resolveApproval: (
    approvalId: string,
    payload: { optionId?: string; cancelled?: boolean },
  ) =>
    apiJson<{ ok: boolean; decision: ApprovalDecision }>(
      `/api/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
};

async function* parseSseStream(
  response: Response,
  signal: AbortSignal,
): AsyncIterable<GrokBotReplyStreamEvent> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let accumulatedThinking = "";

  try {
    while (true) {
      if (signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let sepIndex: number;
      while ((sepIndex = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, sepIndex).trim();
        buffer = buffer.slice(sepIndex + 2);
        if (!frame) continue;

        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const jsonText = line.slice(5).trim();
          if (!jsonText) continue;
          let ev: SseTurnEvent;
          try {
            ev = JSON.parse(jsonText) as SseTurnEvent;
          } catch {
            continue;
          }

          if (ev.type === "thinking") {
            accumulatedThinking += ev.text;
            yield {
              type: "thinking",
              text: accumulatedThinking,
              done: ev.done,
              durationMs: ev.durationMs,
            };
          } else if (ev.type === "text-delta") {
            yield { type: "text-delta", delta: ev.delta };
          } else if (ev.type === "tool-call") {
            yield ev;
          } else if (ev.type === "approval") {
            yield ev;
          } else if (ev.type === "approval-resolved") {
            yield ev;
          } else if (ev.type === "error") {
            yield {
              type: "done",
              content: ev.authRequired
                ? `Antigravity authentication required. Run \`agy acp --login\` on your Mac.\n\n(${ev.message})`
                : `Error: ${ev.message}`,
            };
          } else if (ev.type === "done") {
            yield { type: "done", content: ev.content };
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export const antigravityReplyAdapter: GrokBotReplyAdapter = {
  async stream(input: GrokBotReplyStreamInput) {
    const res = await fetch(
      `/api/bots/${encodeURIComponent(input.agentId)}/turns`,
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: input.message.text,
        }),
        signal: input.signal,
      },
    );

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errData.error ?? `Turn failed (${res.status})`);
    }

    return parseSseStream(res, input.signal);
  },
};

export function useWakeResync(
  enabled: boolean,
  onSync: () => Promise<void> | void,
): void {
  const syncingRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;

    const triggerSync = async () => {
      if (syncingRef.current) return;
      syncingRef.current = true;
      try {
        await onSync();
      } catch {
        // Ignore transient offline sync failures
      } finally {
        syncingRef.current = false;
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void triggerSync();
      }
    };

    const onWake = () => {
      void triggerSync();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
    };
  }, [enabled, onSync]);
}
