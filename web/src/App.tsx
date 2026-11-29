import { useCallback, useEffect, useRef, useState } from "react";
import type { SyncStreamEvent } from "../../shared/types";
import { GrokBotApp } from "./grok-bot";
import { ConnectPhoneModal } from "./components/grok-bot/ConnectPhoneModal";
import { PairingLockScreen } from "./components/grok-bot/PairingLockScreen";
import {
  antigravityApi,
  antigravityReplyAdapter,
  ApiHttpError,
  isNetworkOrRestartError,
  openSyncStream,
  useWakeResync,
} from "./lib/api/antigravityClient";
import { useGrokBotActions } from "./lib/grok-bot/store";
import { SyncStatusProvider } from "./lib/grok-bot/syncStatus";
import type {
  GrokBotAgent,
  GrokBotContent,
  GrokBotTranscriptEntry,
} from "./lib/grok-bot/types";
import {
  buildGrokBotContent,
  localDb,
  reconcileTranscriptWithPending,
  type PendingMessageRecord,
} from "./lib/storage/localDb";
import type { AgentHue } from "./lib/types";
import { resolveThemeValue, syncDocumentTheme } from "./lib/theme";

export { buildGrokBotContent };

function groupPendingByBot(
  pending: PendingMessageRecord[],
): Record<string, PendingMessageRecord[]> {
  const map: Record<string, PendingMessageRecord[]> = {};
  for (const item of pending) {
    if (!map[item.botId]) map[item.botId] = [];
    map[item.botId].push(item);
  }
  return map;
}

function SyncBridge({
  authenticated,
  connectionState,
  onConnectionChange,
  onUnauthorized,
  retryHandlerRef,
}: {
  authenticated: boolean;
  connectionState: "online" | "reconnecting" | "offline";
  onConnectionChange: (state: "online" | "reconnecting" | "offline") => void;
  onUnauthorized: () => void;
  retryHandlerRef: React.MutableRefObject<() => void>;
}) {
  const actions = useGrokBotActions();
  const syncingRef = useRef(false);
  const onUnauthorizedRef = useRef(onUnauthorized);
  const onConnectionChangeRef = useRef(onConnectionChange);

  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
    onConnectionChangeRef.current = onConnectionChange;
  });

  const catchUpDelta = useCallback(async () => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    try {
      const [meta, pending] = await Promise.all([
        localDb.getMeta(),
        localDb.listPendingMessages(),
      ]);
      const delta = await antigravityApi.getSyncChanges(meta.syncRev);
      actions.applySyncDelta(delta, groupPendingByBot(pending));
      onConnectionChangeRef.current("online");
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 401) {
        onUnauthorizedRef.current();
      } else if (isNetworkOrRestartError(err)) {
        onConnectionChangeRef.current("offline");
      }
    } finally {
      syncingRef.current = false;
    }
  }, [actions]);

  useEffect(() => {
    retryHandlerRef.current = () => {
      void catchUpDelta();
    };
  }, [catchUpDelta, retryHandlerRef]);

  useEffect(() => {
    if (!authenticated) return;
    const closeStream = openSyncStream(
      (event: SyncStreamEvent) => {
        actions.applyLiveSyncEvent(event);
      },
      (connected, unauthorized) => {
        if (unauthorized) {
          onUnauthorizedRef.current();
          return;
        }
        onConnectionChangeRef.current(connected ? "online" : "reconnecting");
        if (connected) {
          void catchUpDelta();
        }
      },
    );
    return closeStream;
  }, [authenticated, actions, catchUpDelta]);

  useWakeResync(authenticated, catchUpDelta);

  if (connectionState === "online") return null;

  return (
    <div
      className="baby-grok-bot-sync-banner"
      role="status"
      aria-live="polite"
    >
      <span>
        {connectionState === "reconnecting"
          ? "Reconnecting to MacBook Air..."
          : "Offline · Showing cached history — Reconnecting"}
      </span>
      <button
        className="baby-grok-bot-sync-banner__retry"
        onClick={() => void catchUpDelta()}
        type="button"
      >
        Retry
      </button>
    </div>
  );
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
  const [initialActiveAgentId, setInitialActiveAgentId] = useState<string | undefined>(
    undefined,
  );
  const [connectionState, setConnectionState] = useState<
    "online" | "reconnecting" | "offline"
  >("online");
  const [phoneModalOpen, setPhoneModalOpen] = useState(false);
  const retrySyncRef = useRef<() => void>(() => undefined);

  const handleUnauthorized = useCallback(async () => {
    await localDb.clearAuthCache();
    setContent(null);
    setAuthState({
      checked: true,
      authenticated: false,
      isLocalhost: false,
      error: "Session expired. Please pair again.",
    });
  }, []);

  const loadWorkspaceOnline = useCallback(async () => {
    const [data, pending, meta] = await Promise.all([
      antigravityApi.getBots(),
      localDb.listPendingMessages(),
      localDb.getMeta(),
    ]);
    const built = buildGrokBotContent(data.bots, data.transcripts, data.activeTurns);
    const pendingByBot = groupPendingByBot(pending);

    for (const item of built.agents) {
      const botPending = pendingByBot[item.agent.id] ?? [];
      if (botPending.length > 0) {
        const { entries, confirmedIds } = reconcileTranscriptWithPending(
          item.transcript,
          botPending,
        );
        item.transcript = entries;
        for (const id of confirmedIds) {
          void localDb.deletePendingMessage(id);
        }
      }
      void localDb.saveTranscriptSnapshot(item.agent.id, item.transcript);
    }

    await Promise.all([
      localDb.saveBots(data.bots),
      localDb.setMetaValue("syncRev", data.syncRev),
      localDb.setMetaValue("lastSyncedAt", Date.now()),
      localDb.setMetaValue("wasAuthenticated", true),
    ]);

    const preferredId =
      meta.activeAgentId && built.agents.some((a) => a.agent.id === meta.activeAgentId)
        ? meta.activeAgentId
        : built.agents[0]?.agent.id;
    setInitialActiveAgentId(preferredId);
    setContent(built);
    setConnectionState("online");
  }, []);

  const loadWorkspaceFromCache = useCallback(async (): Promise<boolean> => {
    const [cachedBots, cachedTranscripts, pending, meta] = await Promise.all([
      localDb.getCachedBots(),
      localDb.getAllTranscriptSnapshots(),
      localDb.listPendingMessages(),
      localDb.getMeta(),
    ]);
    if (!meta.wasAuthenticated || cachedBots.length === 0) return false;

    const pendingByBot = groupPendingByBot(pending);
    const built: GrokBotContent = {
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
      agents: cachedBots.map((bot) => {
        const base: GrokBotTranscriptEntry[] = cachedTranscripts[bot.id] ?? [];
        const { entries } = reconcileTranscriptWithPending(
          base,
          pendingByBot[bot.id] ?? [],
        );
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
          isRunning: false,
          isComposingMessage: false,
          status: null,
          isGroup: false,
          memberIds: [],
          antigravity: bot.antigravity,
        };
        return { agent, transcript: entries };
      }),
    };

    const preferredId =
      meta.activeAgentId && built.agents.some((a) => a.agent.id === meta.activeAgentId)
        ? meta.activeAgentId
        : built.agents[0]?.agent.id;
    setInitialActiveAgentId(preferredId);
    setContent(built);
    setConnectionState("offline");
    return true;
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
      if (!status.authenticated) {
        await localDb.clearAuthCache();
        setAuthState({
          checked: true,
          authenticated: false,
          isLocalhost: status.isLocalhost,
          error: null,
        });
        return;
      }

      setAuthState({
        checked: true,
        authenticated: true,
        isLocalhost: status.isLocalhost,
        error: null,
      });
      await loadWorkspaceOnline();
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 401) {
        await handleUnauthorized();
        return;
      }

      if (isNetworkOrRestartError(err)) {
        const loadedCache = await loadWorkspaceFromCache();
        if (loadedCache) {
          setAuthState({
            checked: true,
            authenticated: true,
            isLocalhost: false,
            error: null,
          });
          return;
        }
      }

      setAuthState({
        checked: true,
        authenticated: false,
        isLocalhost: false,
        error: err instanceof Error ? err.message : "Connection failed",
      });
    }
  }, [handleUnauthorized, loadWorkspaceFromCache, loadWorkspaceOnline]);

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

  if (!authState.checked) {
    return (
      <div className="flex h-dvh items-center justify-center bg-[var(--grok-bot-bg-editor)] text-[13px] text-[color:var(--cursor-text-secondary)]">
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
          void loadWorkspaceOnline();
        }}
      />
    );
  }

  if (!content) {
    return (
      <div className="flex h-dvh items-center justify-center bg-[var(--grok-bot-bg-editor)] text-[13px] text-[color:var(--cursor-text-secondary)]">
        Loading bots...
      </div>
    );
  }

  return (
    <div className="relative h-dvh">
      <SyncStatusProvider
        connectionState={connectionState}
        onRetry={() => retrySyncRef.current()}
      >
        <GrokBotApp
          activeConversationId={initialActiveAgentId ?? content.agents[0]?.agent.id}
          className="h-full"
          content={content}
          integrations={{ reply: antigravityReplyAdapter }}
        >
          <SyncBridge
            authenticated={authState.authenticated}
            connectionState={connectionState}
            onConnectionChange={setConnectionState}
            onUnauthorized={() => void handleUnauthorized()}
            retryHandlerRef={retrySyncRef}
          />
        </GrokBotApp>
      </SyncStatusProvider>
      {authState.isLocalhost ? (
        <ConnectPhoneModal
          onClose={() => setPhoneModalOpen(false)}
          open={phoneModalOpen}
        />
      ) : null}
    </div>
  );
}
