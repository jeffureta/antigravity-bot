import { useEffect, useRef } from "react";
import { classifyTurnError } from "../../../../shared/errorFormatting";
import type {
  ActiveTurnSnapshot,
  ApprovalDecision,
  AuthStatusResponse,
  BotRecord,
  DaemonHealth,
  ModelOption,
  PairingInfoResponse,
  PushNotifyResponse,
  PushStatusResponse,
  PushSubscriptionInput,
  SiriSetupInfo,
  SseTurnEvent,
  StructuredTurnError,
  SyncDeltaResponse,
  SyncStreamEvent,
  TranscriptRecord,
} from "../../../../shared/types";
import type {
  GrokBotReplyAdapter,
  GrokBotReplyStreamEvent,
  GrokBotReplyStreamInput,
} from "../grok-bot/types";

export const CLIENT_INSTANCE_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? `web-${crypto.randomUUID()}`
    : `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export class ApiHttpError extends Error {
  public readonly status: number;
  public readonly body: Record<string, unknown>;

  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.body = body;
  }
}

export function isNetworkOrRestartError(err: unknown): boolean {
  if (err instanceof ApiHttpError) {
    return err.status === 502 || err.status === 503 || err.status === 504;
  }
  if (err instanceof TypeError) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /failed to fetch|network|load failed|connection/i.test(msg);
}

export interface HydrateBotsPayload {
  syncRev: number;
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
      "X-Client-Id": CLIENT_INSTANCE_ID,
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiHttpError(
      res.status,
      typeof data.error === "string" ? data.error : `Request failed (${res.status})`,
      data,
    );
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
  getSyncChanges: (sinceRev: number) =>
    apiJson<SyncDeltaResponse>(`/api/sync/changes?sinceRev=${Math.max(0, Math.floor(sinceRev))}`),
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
  getSiriSetup: () => apiJson<SiriSetupInfo>("/api/siri/setup"),
  updateSiriConfig: (publicUrl: string | null) =>
    apiJson<{ ok: boolean }>("/api/siri/config", {
      method: "PATCH",
      body: JSON.stringify({ publicUrl }),
    }),
  rotateSiriToken: () =>
    apiJson<{ ok: boolean; siriToken: string }>("/api/siri/token/rotate", {
      method: "POST",
    }),
  getPushStatus: () => apiJson<PushStatusResponse>("/api/push/status"),
  subscribePush: (input: PushSubscriptionInput) =>
    apiJson<{ ok: boolean }>("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  unsubscribePush: (endpoint: string) =>
    apiJson<{ ok: boolean }>("/api/push/subscribe", {
      method: "DELETE",
      body: JSON.stringify({ endpoint }),
    }),
  sendTestPush: (title: string, body: string) =>
    apiJson<PushNotifyResponse>("/api/push/notify", {
      method: "POST",
      body: JSON.stringify({ title, body }),
    }),
};

async function* parseSseStream(
  response: Response,
  signal: AbortSignal,
  botId: string,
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
            const structured: StructuredTurnError =
              ev.structured ??
              classifyTurnError({
                message: ev.message,
                botId,
                code: ev.code,
                authRequired: ev.authRequired,
                phase: "sse/turn",
              });
            yield {
              type: "error",
              entryId: ev.entryId,
              error: structured,
            };
          } else if (ev.type === "done") {
            yield { type: "done", content: ev.content, acpSessionId: ev.acpSessionId };
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export async function subscribeToActiveTurnEvents(
  botId: string,
  signal: AbortSignal,
): Promise<AsyncIterable<GrokBotReplyStreamEvent>> {
  const res = await fetch(`/api/bots/${encodeURIComponent(botId)}/events`, {
    credentials: "include",
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    throw new ApiHttpError(res.status, `Failed to attach to active turn (${res.status})`);
  }
  return parseSseStream(res, signal, botId);
}

export function openSyncStream(
  onEvent: (event: SyncStreamEvent) => void,
  onConnectionChange: (connected: boolean, unauthorized?: boolean) => void,
): () => void {
  let closed = false;
  let retryAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;
  let isCurrentlyConnected = false;

  const notifyDisconnected = (unauthorized = false) => {
    isCurrentlyConnected = false;
    if (graceTimer) clearTimeout(graceTimer);
    if (unauthorized) {
      onConnectionChange(false, true);
      return;
    }
    // 1.5s grace period: avoid transient banner flicker during socket reconnects or navigation blips
    graceTimer = setTimeout(() => {
      if (!isCurrentlyConnected && !closed) {
        onConnectionChange(false, false);
      }
    }, 1500);
  };

  const scheduleReconnect = () => {
    if (closed) return;
    const delays = [1500, 3000, 6000, 12000];
    const delay = delays[Math.min(retryAttempt, delays.length - 1)];
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      void connect();
    }, delay);
  };

  const connect = async () => {
    if (closed) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      // Don't poll or burn background radio/timers when tab or PWA is backgrounded
      return;
    }

    activeController = new AbortController();
    try {
      const res = await fetch(
        `/api/sync/stream?clientId=${encodeURIComponent(CLIENT_INSTANCE_ID)}`,
        {
          credentials: "include",
          cache: "no-store",
          signal: activeController.signal,
        },
      );

      if (res.status === 401) {
        notifyDisconnected(true);
        return;
      }

      if (!res.ok || !res.body) {
        notifyDisconnected(false);
        scheduleReconnect();
        return;
      }

      retryAttempt = 0;
      isCurrentlyConnected = true;
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      onConnectionChange(true, false);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!closed) {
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
            const raw = line.slice(5).trim();
            if (!raw) continue;
            try {
              const ev = JSON.parse(raw) as SyncStreamEvent;
              onEvent(ev);
            } catch {
              // Ignore malformed SSE frame
            }
          }
        }
      }

      if (!closed) {
        notifyDisconnected(false);
        scheduleReconnect();
      }
    } catch {
      if (!closed) {
        notifyDisconnected(false);
        scheduleReconnect();
      }
    }
  };

  const onVisibilityChange = () => {
    if (closed) return;
    if (document.visibilityState === "visible") {
      if (!isCurrentlyConnected) {
        if (retryTimer) clearTimeout(retryTimer);
        void connect();
      }
    } else {
      // Suspend active socket when backgrounded to preserve MacBook Air battery & iOS background resource limit
      activeController?.abort();
      if (retryTimer) clearTimeout(retryTimer);
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  void connect();

  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (graceTimer) clearTimeout(graceTimer);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    activeController?.abort();
  };
}

export const antigravityReplyAdapter: GrokBotReplyAdapter = {
  async stream(input: GrokBotReplyStreamInput) {
    const res = await fetch(
      `/api/bots/${encodeURIComponent(input.agentId)}/turns`,
      {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "X-Client-Id": CLIENT_INSTANCE_ID,
        },
        body: JSON.stringify({
          text: input.message.text,
          clientMessageId: input.clientMessageId,
        }),
        signal: input.signal,
      },
    );

    if (!res.ok) {
      const errData = (await res.json().catch(() => ({}))) as { error?: string };
      throw new ApiHttpError(
        res.status,
        errData.error ?? `Turn failed (${res.status})`,
        errData,
      );
    }

    return parseSseStream(res, input.signal, input.agentId);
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
