import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import { classifyTurnError } from "../../../../shared/errorFormatting";
import type {
  AntigravityBotConfig,
  BotRecord,
  SyncDeltaResponse,
  SyncStreamEvent,
} from "../../../../shared/types";
import {
  antigravityApi,
  ApiHttpError,
  CLIENT_INSTANCE_ID,
} from "../api/antigravityClient";
import {
  localDb,
  mapTranscriptRecord,
  mergeTranscriptEntries,
  reconcileTranscriptWithPending,
  type PendingMessageRecord,
} from "../storage/localDb";
import type { BabyGrokBotTheme } from "../types";
import { resolveThemeValue, syncDocumentTheme } from "../theme";
import { browserSpeechEngine } from "../voice/browserSpeechEngine";
import { DEFAULT_DEMO_CONTENT } from "./demoContent";
import type { GrokBotSlots } from "./extensions";
import { formatChoiceAnswer, formatSystemEvent } from "./format";
import {
  DESKTOP_PANE_COLLAPSE_AT_WIDTH,
  DESKTOP_PANE_DEFAULT_WIDTH,
  GROUP_MAX_MEMBERS,
  GROUP_MIN_MEMBERS,
  SIDEBAR_COLLAPSE_AT_WIDTH,
  SIDEBAR_EXPAND_AT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  clamp,
  desktopPaneMaxWidth,
  withoutGrokBotTransientPreview,
} from "./types";
import type {
  AgentSetting,
  AgentToolConfig,
  ComposingBeat,
  ComputerUseStatus,
  GrokBotActions,
  GrokBotAgent,
  GrokBotAsrCapability,
  GrokBotAsrPhase,
  GrokBotContent,
  GrokBotComposeMode,
  GrokBotContextMenuState,
  GrokBotGroupMember,
  GrokBotIntegrations,
  GrokBotOutgoingMessage,
  GrokBotReply,
  GrokBotReplyAdapter,
  GrokBotState,
  GrokBotStoreValue,
  GrokBotToolId,
  GrokBotTranscriptEntry,
  MultipleChoiceAnswer,
  OutboundMessageStatus,
  ScreenOverlay,
} from "./types";

const SIDEBAR_DEFAULT_WIDTH = 280;
const THEME_STORAGE_KEY = "baby-grok-bot-theme";
const EMPTY_TRANSCRIPT: GrokBotTranscriptEntry[] = [];
const DEFAULT_ASR_CAPABILITY: GrokBotAsrCapability = {
  supported: true,
  partialResults: true,
  finalResults: true,
  permission: "unknown",
};
let liveCounter = 0;

function isBabyGrokBotTheme(value: unknown): value is BabyGrokBotTheme {
  return (
    value === "auto" ||
    value === "cursor-light" ||
    value === "antigravity-onyx" ||
    value === "antigravity-midnight" ||
    value === "antigravity-tokyo-night" ||
    value === "cursor-dark"
  );
}

function readStoredTheme(): BabyGrokBotTheme {
  if (typeof window === "undefined") return "auto";
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isBabyGrokBotTheme(value) ? value : "auto";
  } catch {
    return "auto";
  }
}

function writeStoredTheme(theme: BabyGrokBotTheme): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be blocked in embedded or private contexts.
  }
}

function createDefaultAsrState() {
  return {
    phase: "idle" as const,
    capability: { ...DEFAULT_ASR_CAPABILITY },
    isListening: false,
    isSupported: true,
    transcript: "",
    interimTranscript: "",
  };
}

function isActiveAsrPhase(phase: GrokBotAsrPhase): boolean {
  return (
    phase === "requesting-permission" ||
    phase === "recording" ||
    phase === "processing"
  );
}

function createLiveId(): string {
  liveCounter += 1;
  return `live-${Date.now().toString(36)}-${liveCounter}`;
}

function summarize(text: string): string {
  return text
    .replace(/[*_`#|]/g, "")
    .replace(/\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function canonicalMemberIds(memberIds: string[]): string[] {
  return [...new Set(memberIds)].sort();
}

function groupMembersFromIds(
  agents: GrokBotAgent[],
  memberIds: string[],
): GrokBotGroupMember[] {
  return memberIds
    .map((id) => agents.find((agent) => agent.id === id))
    .filter((agent): agent is GrokBotAgent => Boolean(agent))
    .map((agent) => ({
      id: agent.id,
      name: agent.name,
      title: agent.title,
      hue: agent.hue,
      avatarModel: agent.avatarModel,
    }));
}

function agentsFromContent(content: GrokBotContent): GrokBotAgent[] {
  return content.agents.map(({ agent }) => ({
    ...agent,
    botId: agent.isGroup ? agent.botId : (agent.botId ?? agent.id),
    settings:
      agent.settings ??
      content.settings.map((setting: AgentSetting) => ({ ...setting })),
    tools:
      agent.tools ??
      content.tools?.map((tool: AgentToolConfig) => ({ ...tool })) ??
      [],
    computerId: agent.computerId ?? content.computers?.[0]?.id ?? null,
  }));
}

function botProfilesFromConversations(agents: GrokBotAgent[]): GrokBotAgent[] {
  const profiles = new Map<string, GrokBotAgent>();
  for (const agent of agents) {
    if (agent.isGroup) continue;
    const botId = agent.botId ?? agent.id;
    if (profiles.has(botId)) continue;
    profiles.set(botId, {
      ...agent,
      id: botId,
      botId,
      conversationTitle: undefined,
      lastEntry: null,
      lastActivityAt: 0,
      hasUnread: false,
      unreadCount: 0,
      isPinned: false,
      isRunning: false,
      isComposingMessage: false,
      composingBeat: undefined,
      status: null,
    });
  }
  return [...profiles.values()];
}

function findReplyScript(
  replies: GrokBotReply[],
  text: string,
): GrokBotReply | undefined {
  const normalized = text.toLowerCase();

  for (const reply of replies) {
    if (reply.match == null) continue;
    if (typeof reply.match === "string") {
      if (normalized.includes(reply.match.toLowerCase())) return reply;
      continue;
    }

    reply.match.lastIndex = 0;
    const matches = reply.match.test(text);
    reply.match.lastIndex = 0;
    if (matches) return reply;
  }

  return replies.find((reply) => reply.match == null) ?? replies.at(-1);
}

export interface GrokBotStoreActions extends GrokBotActions {
  setPanelResizing(isResizing: boolean): void;
}

export interface GrokBotStoreSnapshot extends GrokBotStoreValue, GrokBotState {
  actions: GrokBotStoreActions;
}

interface InternalGrokBotStore extends GrokBotStoreValue {
  actions: GrokBotStoreActions;
  subscribe(listener: () => void): () => void;
  getSnapshot(): GrokBotStoreSnapshot;
  activate(): void;
  deactivate(): void;
  disposeIfInactive(): void;
  setIntegrations(integrations: GrokBotIntegrations): void;
}

function createGrokBotStore(
  content: GrokBotContent,
  requestedActiveAgentId?: string,
  requestedTheme?: BabyGrokBotTheme,
  initialIntegrations: GrokBotIntegrations = {},
): InternalGrokBotStore {
  const agents = agentsFromContent(content);
  const botProfiles = botProfilesFromConversations(agents);
  const activeAgentId =
    requestedActiveAgentId &&
    agents.some((agent) => agent.id === requestedActiveAgentId)
      ? requestedActiveAgentId
      : (agents[0]?.id ?? "");

  let state: GrokBotState = {
    content,
    theme: requestedTheme ?? readStoredTheme(),
    agents,
    botProfiles,
    transcripts: Object.fromEntries(
      content.agents.map(({ agent, transcript }) => [agent.id, transcript]),
    ),
    activeAgentId,
    hiddenAgentIds: new Set<string>(),
    recentlyRevealedIds: new Set<string>(),
    isSidebarCollapsed: false,
    sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
    isDesktopPaneOpen: false,
    desktopPaneWidth: DESKTOP_PANE_DEFAULT_WIDTH,
    shellWidth: 0,
    isComposingNew: false,
    composeMode: "chat",
    composeQuery: "",
    screenOverlay: null,
    isSettingsOpen: false,
    settingsAgentId: null,
    isCreateGroupOpen: false,
    groupDraftName: "",
    groupDraftMemberIds: [],
    contextMenu: null,
    asr: createDefaultAsrState(),
    draftAgentId: null,
    isPanelResizing: false,
    scriptedComposerText: null,
    scriptedScreen: null,
  };

  let actions = {} as GrokBotStoreActions;
  let value: GrokBotStoreSnapshot = { ...state, state, actions };
  let disposed = false;
  let activeMounts = 0;
  let sidebarWasExpandedBeforePane = false;
  let scriptEpoch = 0;
  let integrations = initialIntegrations;

  const listeners = new Set<() => void>();
  const timers = new Map<ReturnType<typeof setTimeout>, () => void>();
  const scriptControllers = new Set<AbortController>();
  const agentScriptControllers = new Map<string, Set<AbortController>>();
  const activeScriptCounts = new Map<string, number>();
  const entryWaiters = new Map<string, Set<() => void>>();

  function commit(patch: Partial<GrokBotState>): void {
    if (disposed) return;
    state = { ...state, ...patch };
    value = { ...state, state, actions };
    for (const listener of listeners) listener();
  }

  function scheduleTimeout(callback: () => void, delayMs: number): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      if (timer == null) return;
      if (timers.delete(timer)) clearTimeout(timer);
      timer = undefined;
    };

    timer = setTimeout(
      () => {
        if (timer != null) timers.delete(timer);
        timer = undefined;
        callback();
      },
      Math.max(0, delayMs),
    );
    timers.set(timer, cancel);
    return cancel;
  }

  function cancelRuntime(): void {
    scriptEpoch += 1;
    for (const controller of scriptControllers) controller.abort();
    scriptControllers.clear();
    agentScriptControllers.clear();
    for (const cancel of [...timers.values()]) cancel();
    timers.clear();
    for (const waiters of entryWaiters.values()) {
      for (const waiter of [...waiters]) waiter();
    }
    entryWaiters.clear();
    activeScriptCounts.clear();
  }

  function destroy(): void {
    if (disposed) return;
    cancelRuntime();
    disposed = true;
    listeners.clear();
  }

  function setTheme(theme: BabyGrokBotTheme): void {
    if (!isBabyGrokBotTheme(theme) || state.theme === theme) return;
    commit({ theme });
    writeStoredTheme(theme);
    const systemDark =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-color-scheme: dark)").matches;
    syncDocumentTheme(resolveThemeValue(theme, Boolean(systemDark)));
  }

  function updateAgent(agentId: string, patch: Partial<GrokBotAgent>): void {
    if (!state.agents.some((agent) => agent.id === agentId)) return;
    commit({
      agents: state.agents.map((agent) =>
        agent.id === agentId ? { ...agent, ...patch } : agent,
      ),
    });
  }

  function resolveBotProfileId(agentId: string): string | null {
    const conversation = state.agents.find((agent) => agent.id === agentId);
    if (conversation && !conversation.isGroup) {
      return conversation.botId ?? conversation.id;
    }
    return state.botProfiles.some((profile) => profile.id === agentId)
      ? agentId
      : null;
  }

  function updateBot(
    agentOrBotId: string,
    patch: Partial<GrokBotAgent>,
  ): boolean {
    const botId = resolveBotProfileId(agentOrBotId);
    if (!botId || !state.botProfiles.some((profile) => profile.id === botId)) {
      return false;
    }
    commit({
      botProfiles: state.botProfiles.map((profile) =>
        profile.id === botId ? { ...profile, ...patch } : profile,
      ),
      agents: state.agents.map((agent) =>
        !agent.isGroup && (agent.botId ?? agent.id) === botId
          ? { ...agent, ...patch, id: agent.id, botId }
          : agent.isGroup &&
              agent.members?.some((member) => member.id === botId)
            ? {
                ...agent,
                members: agent.members.map((member) =>
                  member.id === botId
                    ? {
                        ...member,
                        name: patch.name ?? member.name,
                        title: patch.title ?? member.title,
                        hue: patch.hue ?? member.hue,
                        avatarModel: patch.avatarModel ?? member.avatarModel,
                      }
                    : member,
                ),
              }
            : agent,
      ),
    });
    return true;
  }

  function clearUnread(agentId: string): void {
    updateAgent(agentId, { hasUnread: false, unreadCount: 0 });
  }

  function appendEntry(agentId: string, entry: GrokBotTranscriptEntry): void {
    const transcript = state.transcripts[agentId] ?? [];
    const nextTranscript = [...transcript, entry];
    const patch: Partial<GrokBotState> = {
      transcripts: {
        ...state.transcripts,
        [agentId]: nextTranscript,
      },
    };
    if (state.draftAgentId === agentId) patch.draftAgentId = null;
    commit(patch);
    void localDb.saveTranscriptSnapshot(agentId, nextTranscript);
  }

  function updateEntry(
    agentId: string,
    entryId: string,
    updater: (entry: GrokBotTranscriptEntry) => GrokBotTranscriptEntry,
  ): void {
    const transcript = state.transcripts[agentId] ?? [];
    if (!transcript.some((entry) => entry.id === entryId)) return;
    const nextTranscript = transcript.map((entry) =>
      entry.id === entryId ? updater(entry) : entry,
    );
    commit({
      transcripts: {
        ...state.transcripts,
        [agentId]: nextTranscript,
      },
    });
    void localDb.saveTranscriptSnapshot(agentId, nextTranscript);
  }

  function findEntry(
    entryId: string,
  ): { agentId: string; entry: GrokBotTranscriptEntry } | null {
    for (const [agentId, transcript] of Object.entries(state.transcripts)) {
      const entry = transcript.find((candidate) => candidate.id === entryId);
      if (entry) return { agentId, entry };
    }
    return null;
  }

  function signalEntry(entryId: string): void {
    const waiters = entryWaiters.get(entryId);
    if (!waiters) return;
    for (const waiter of [...waiters]) waiter();
  }

  function setComputerStatus(
    entryId: string,
    status: ComputerUseStatus,
  ): boolean {
    const found = findEntry(entryId);
    if (!found || found.entry.kind !== "computer-use") return false;
    updateEntry(found.agentId, entryId, (entry) =>
      entry.kind === "computer-use" ? { ...entry, status } : entry,
    );
    signalEntry(entryId);
    return true;
  }

  function setOutboundStatus(
    entryId: string,
    status: OutboundMessageStatus,
  ): boolean {
    const found = findEntry(entryId);
    if (!found || found.entry.kind !== "outbound-message") return false;
    updateEntry(found.agentId, entryId, (entry) =>
      entry.kind === "outbound-message" ? { ...entry, status } : entry,
    );
    signalEntry(entryId);
    return true;
  }

  function sleep(delayMs: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);

    return new Promise((resolve) => {
      let settled = false;
      let cancelTimer: (() => void) | undefined;
      const onAbort = () => finish(false);

      function finish(completed: boolean): void {
        if (settled) return;
        settled = true;
        cancelTimer?.();
        signal.removeEventListener("abort", onAbort);
        resolve(completed);
      }

      signal.addEventListener("abort", onAbort, { once: true });
      cancelTimer = scheduleTimeout(() => finish(true), delayMs);
    });
  }

  type EntryWaitResult = "entry" | "timeout" | "abort";

  function waitForEntry(
    entryId: string,
    timeoutMs: number | undefined,
    signal: AbortSignal,
  ): Promise<EntryWaitResult> {
    if (signal.aborted) return Promise.resolve("abort");

    return new Promise((resolve) => {
      let settled = false;
      let cancelTimer: (() => void) | undefined;
      let waiters: Set<() => void> | undefined;
      const onAbort = () => finish("abort");
      const waiter = () => finish("entry");

      function finish(result: EntryWaitResult): void {
        if (settled) return;
        settled = true;
        cancelTimer?.();
        waiters?.delete(waiter);
        if (waiters?.size === 0) entryWaiters.delete(entryId);
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      }

      waiters = entryWaiters.get(entryId) ?? new Set<() => void>();
      waiters.add(waiter);
      entryWaiters.set(entryId, waiters);
      signal.addEventListener("abort", onAbort, { once: true });
      if (timeoutMs != null) {
        cancelTimer = scheduleTimeout(() => finish("timeout"), timeoutMs);
      }
      if (signal.aborted) finish("abort");
    });
  }

  function messageDelay(content: string, beat?: ComposingBeat): number {
    let delayMs = Math.min(1_900 + 22 * content.split(" ").length, 3_000);
    if (beat?.minMs != null) delayMs = Math.max(delayMs, beat.minMs);
    if (beat?.maxMs != null) delayMs = Math.min(delayMs, beat.maxMs);
    return delayMs;
  }

  function defaultReplySource(agentId: string) {
    const responder = state.agents.find((agent) => agent.id === agentId);
    const sourceAgent = responder?.isGroup
      ? responder.members?.[0]
      : responder;
    return {
      id: sourceAgent?.id ?? agentId,
      kind: "agent" as const,
      name: sourceAgent?.name ?? responder?.name ?? "Agent",
      hue: sourceAgent?.hue ?? responder?.hue,
      avatarShape: sourceAgent?.avatarModel?.shape,
    };
  }

  function registerController(
    agentId: string,
    controller: AbortController,
  ): void {
    scriptControllers.add(controller);
    const controllers =
      agentScriptControllers.get(agentId) ?? new Set<AbortController>();
    controllers.add(controller);
    agentScriptControllers.set(agentId, controllers);
    activeScriptCounts.set(agentId, (activeScriptCounts.get(agentId) ?? 0) + 1);
    updateAgent(agentId, { isRunning: true });
  }

  function releaseController(
    agentId: string,
    controller: AbortController,
    generation: number,
  ): void {
    scriptControllers.delete(controller);
    const controllers = agentScriptControllers.get(agentId);
    controllers?.delete(controller);
    if (controllers?.size === 0) agentScriptControllers.delete(agentId);
    const remaining = Math.max(
      0,
      (activeScriptCounts.get(agentId) ?? 1) - 1,
    );
    if (remaining === 0) activeScriptCounts.delete(agentId);
    else activeScriptCounts.set(agentId, remaining);
    if (generation === scriptEpoch && !controller.signal.aborted) {
      updateAgent(agentId, { isRunning: remaining > 0 });
    }
  }

  function startScript(agentId: string, reply: GrokBotReply): void {
    if (!state.agents.some((agent) => agent.id === agentId)) return;

    const controller = new AbortController();
    const generation = scriptEpoch;
    registerController(agentId, controller);

    void executeScript(agentId, reply, controller.signal, generation)
      .catch(() => undefined)
      .finally(() => releaseController(agentId, controller, generation));
  }

  function startReplyStream(
    agentId: string,
    message: GrokBotOutgoingMessage,
    adapter: GrokBotReplyAdapter,
    clientMessageId?: string,
  ): void {
    if (!state.agents.some((agent) => agent.id === agentId)) return;

    const controller = new AbortController();
    const generation = scriptEpoch;
    registerController(agentId, controller);
    updateAgent(agentId, {
      isComposingMessage: true,
      composingBeat: {
        state: "waiting",
        label: "Waiting for first token",
      },
      status: null,
    });

    void executeReplyStream(
      agentId,
      message,
      adapter,
      controller.signal,
      generation,
      clientMessageId,
    )
      .catch((err) => {
        if (controller.signal.aborted || generation !== scriptEpoch) return;
        const rawMessage = err instanceof Error ? err.message : String(err);
        const httpStatus = err instanceof ApiHttpError ? err.status : null;
        const structured = classifyTurnError({
          message: rawMessage,
          botId: agentId,
          httpStatus,
          phase: "http/turns",
        });

        if (clientMessageId) {
          updateEntry(agentId, clientMessageId, (entry) =>
            entry.kind === "message"
              ? {
                  ...entry,
                  deliveryStatus: "failed",
                  deliveryError: structured.title,
                }
              : entry,
          );
          void localDb.updatePendingMessageStatus(
            clientMessageId,
            "failed",
            structured.title,
          );
        }

        const transcript = state.transcripts[agentId] ?? [];
        const nextTranscript = transcript.map((entry) => {
          if (entry.kind === "thinking" && entry.status === "thinking") {
            return { ...entry, status: "stopped" as const };
          }
          if (entry.kind === "send-message" && entry.streaming) {
            return { ...entry, streaming: false };
          }
          return entry;
        });
        const errorEntry: GrokBotTranscriptEntry = {
          kind: "error",
          id: `err-${createLiveId()}`,
          timestampMs: Date.now(),
          error: structured,
          failedMessageText: message.text,
        };
        const withError = [...nextTranscript, errorEntry];
        commit({
          transcripts: { ...state.transcripts, [agentId]: withError },
        });
        void localDb.saveTranscriptSnapshot(agentId, withError);

        updateAgent(agentId, {
          isComposingMessage: false,
          composingBeat: undefined,
          status: { icon: "x-circle", label: structured.title },
          lastActivityAt: Date.now(),
        });
      })
      .finally(() => releaseController(agentId, controller, generation));
  }

  async function executeReplyStream(
    agentId: string,
    message: GrokBotOutgoingMessage,
    adapter: GrokBotReplyAdapter,
    signal: AbortSignal,
    generation: number,
    clientMessageId?: string,
  ): Promise<void> {
    const cancelled = () => signal.aborted || generation !== scriptEpoch;
    const source = defaultReplySource(agentId);
    let thinkingEntryId: string | null = null;
    let messageEntryId: string | null = null;
    let output = "";
    let canonicalContent: string | undefined;
    let streamErrorReceived = false;

    const ensureMessageEntry = () => {
      if (messageEntryId) return messageEntryId;
      messageEntryId = createLiveId();
      appendEntry(agentId, {
        kind: "send-message",
        id: messageEntryId,
        timestampMs: Date.now(),
        author: { name: source.name, hue: source.hue },
        source,
        streaming: true,
        message: { type: "text", content: "" },
      });
      return messageEntryId;
    };

    const events = await adapter.stream({
      agentId,
      conversationId: agentId,
      message,
      clientMessageId,
      signal,
    });
    if (cancelled()) return;

    if (clientMessageId) {
      updateEntry(agentId, clientMessageId, (entry) =>
        entry.kind === "message"
          ? { ...entry, deliveryStatus: "sent", deliveryError: undefined }
          : entry,
      );
      void localDb.deletePendingMessage(clientMessageId);
    }

    events: for await (const event of events) {
      if (cancelled()) return;

      switch (event.type) {
        case "thinking": {
          if (!event.text.trim()) break;
          if (!thinkingEntryId) {
            thinkingEntryId = createLiveId();
            appendEntry(agentId, {
              kind: "thinking",
              id: thinkingEntryId,
              text: event.text,
              status: event.done ? "complete" : "thinking",
              durationMs: event.durationMs,
              timestampMs: Date.now(),
            });
          } else {
            updateEntry(agentId, thinkingEntryId, (entry) =>
              entry.kind === "thinking"
                ? {
                    ...entry,
                    text: event.text,
                    status: event.done ? "complete" : entry.status,
                    durationMs: event.durationMs ?? entry.durationMs,
                  }
                : entry,
            );
          }
          break;
        }
        case "text-delta": {
          if (!event.delta) break;
          const entryId = ensureMessageEntry();
          if (!output) {
            updateAgent(agentId, {
              composingBeat: { state: "streaming", label: "Streaming" },
            });
            if (thinkingEntryId) {
              updateEntry(agentId, thinkingEntryId, (entry) =>
                entry.kind === "thinking" && entry.status === "thinking"
                  ? { ...entry, status: "complete" }
                  : entry,
              );
            }
          }
          output += event.delta;
          updateEntry(agentId, entryId, (entry) =>
            entry.kind === "send-message"
              ? {
                  ...entry,
                  message: { ...entry.message, content: output },
                }
              : entry,
          );
          break;
        }
        case "tool-call": {
          const tcId = `tc-${agentId}-${event.toolCallId}`;
          const existing = (state.transcripts[agentId] ?? []).some(
            (e) => e.id === tcId,
          );
          if (!existing) {
            appendEntry(agentId, {
              kind: "tool-call",
              id: tcId,
              toolCallId: event.toolCallId,
              title: event.title,
              toolKind: event.toolKind,
              status: event.status,
              inputSummary: event.inputSummary,
              output: event.output,
              timestampMs: Date.now(),
            });
          } else {
            updateEntry(agentId, tcId, (entry) =>
              entry.kind === "tool-call"
                ? {
                    ...entry,
                    title: event.title,
                    status: event.status,
                    inputSummary: event.inputSummary ?? entry.inputSummary,
                    output: event.output ?? entry.output,
                  }
                : entry,
            );
          }
          updateAgent(agentId, {
            composingBeat: {
              state: "working",
              label: event.title.slice(0, 36),
            },
          });
          break;
        }
        case "approval": {
          appendEntry(agentId, {
            kind: "approval",
            id: event.entryId,
            approvalId: event.approvalId,
            toolTitle: event.toolTitle,
            toolDetail: event.toolDetail,
            options: event.options,
            decision: null,
            timestampMs: Date.now(),
          });
          updateAgent(agentId, {
            status: { icon: "clock", label: "Approval needed" },
            avatarModel: {
              ...(state.agents.find((a) => a.id === agentId)?.avatarModel ?? {
                shape: "blob",
              }),
              motion: "alert",
            },
          });
          break;
        }
        case "approval-resolved": {
          updateEntry(agentId, event.entryId, (entry) =>
            entry.kind === "approval"
              ? { ...entry, decision: event.decision }
              : entry,
          );
          updateAgent(agentId, {
            status: null,
            avatarModel: {
              ...(state.agents.find((a) => a.id === agentId)?.avatarModel ?? {
                shape: "blob",
              }),
              motion: "working",
            },
          });
          break;
        }
        case "error": {
          streamErrorReceived = true;
          appendEntry(agentId, {
            kind: "error",
            id: event.entryId ?? `err-${createLiveId()}`,
            timestampMs: Date.now(),
            error: event.error,
            failedMessageText: message.text,
          });
          break events;
        }
        case "done": {
          canonicalContent = event.content;
          if (event.acpSessionId !== undefined) {
            const currentBot = state.agents.find((a) => a.id === agentId);
            if (currentBot?.antigravity) {
              updateBot(agentId, {
                antigravity: {
                  ...currentBot.antigravity,
                  acpSessionId: event.acpSessionId,
                },
              });
            }
          }
          break events;
        }
      }
    }

    if (cancelled()) return;
    if (thinkingEntryId) {
      updateEntry(agentId, thinkingEntryId, (entry) =>
        entry.kind === "thinking" && entry.status === "thinking"
          ? { ...entry, status: "complete" }
          : entry,
      );
    }
    const finalContent = canonicalContent ?? output;
    let spokenEntryId: string | null = null;
    if (messageEntryId) {
      spokenEntryId = messageEntryId;
      updateEntry(agentId, messageEntryId, (entry) =>
        entry.kind === "send-message"
          ? {
              ...entry,
              streaming: false,
              message: { ...entry.message, content: finalContent },
            }
          : entry,
      );
    } else if (finalContent) {
      const entryId = ensureMessageEntry();
      spokenEntryId = entryId;
      updateEntry(agentId, entryId, (entry) =>
        entry.kind === "send-message"
          ? {
              ...entry,
              streaming: false,
              message: { ...entry.message, content: finalContent },
            }
          : entry,
      );
    }

    if (
      finalContent &&
      spokenEntryId &&
      state.activeAgentId === agentId &&
      browserSpeechEngine.getSettings().autoRead
    ) {
      void browserSpeechEngine.speak({
        entryId: spokenEntryId,
        agentId,
        text: finalContent,
      });
    }

    const currentAgent = state.agents.find((agent) => agent.id === agentId);
    const isUnread = state.activeAgentId !== agentId;
    updateAgent(agentId, {
      isComposingMessage: false,
      composingBeat: undefined,
      status: streamErrorReceived ? { icon: "x-circle", label: "Turn error" } : null,
      ...(finalContent
        ? { lastEntry: { kind: "text" as const, text: summarize(finalContent) } }
        : {}),
      lastActivityAt: Date.now(),
      hasUnread: isUnread,
      unreadCount: isUnread ? (currentAgent?.unreadCount ?? 0) + 1 : 0,
    });
  }

  async function executeScript(
    agentId: string,
    reply: GrokBotReply,
    signal: AbortSignal,
    generation: number,
  ): Promise<void> {
    const cancelled = () => signal.aborted || generation !== scriptEpoch;

    for (const step of reply.entries) {
      if (cancelled()) return;

      switch (step.kind) {
        case "message": {
          const composingBeat = step.pending;
          let thinkingEntryId: string | undefined;

          if (step.thinking) {
            thinkingEntryId = createLiveId();
            appendEntry(agentId, {
              kind: "thinking",
              id: thinkingEntryId,
              text: step.thinking.text,
              status: "thinking",
              timestampMs: Date.now(),
            });

            const thinkingStartedAt = Date.now();
            const thinkingCompleted = await sleep(
              Math.max(0, step.thinking.durationMs ?? 1_200),
              signal,
            );
            if (!thinkingCompleted || cancelled()) return;

            updateEntry(agentId, thinkingEntryId, (entry) =>
              entry.kind === "thinking"
                ? {
                    ...entry,
                    status: "complete",
                    durationMs: Date.now() - thinkingStartedAt,
                  }
                : entry,
            );
          }

          updateAgent(agentId, {
            isComposingMessage: true,
            composingBeat,
          });

          const responder = state.agents.find((agent) => agent.id === agentId);
          const sourceAgent = responder?.isGroup
            ? responder.members?.[0]
            : responder;
          const replySource = step.source ?? {
            id: sourceAgent?.id ?? agentId,
            kind: "agent" as const,
            name: sourceAgent?.name ?? responder?.name ?? "Agent",
            hue: sourceAgent?.hue ?? responder?.hue,
            avatarShape: sourceAgent?.avatarModel?.shape,
          };
          const messageEntryId = createLiveId();
          appendEntry(agentId, {
            kind: "send-message",
            id: messageEntryId,
            timestampMs: Date.now(),
            author: { name: replySource.name, hue: replySource.hue },
            source: replySource,
            streaming: true,
            message: { type: "text", content: "" },
          });

          const characters = Array.from(step.content);
          const chunkSize = Math.max(
            1,
            Math.floor(step.chunkSize ?? 8),
          );
          const intervalMs = Math.max(16, step.intervalMs ?? 42);
          const firstTokenDelayMs = messageDelay(step.content, composingBeat);
          let cursor = 0;

          do {
            const streamed = await sleep(
              cursor === 0 ? firstTokenDelayMs : intervalMs,
              signal,
            );
            if (!streamed || cancelled()) return;

            if (cursor === 0) {
              updateAgent(agentId, {
                composingBeat: { state: "streaming", label: "Streaming" },
              });
            }
            cursor = Math.min(characters.length, cursor + chunkSize);
            updateEntry(agentId, messageEntryId, (entry) =>
              entry.kind === "send-message"
                ? {
                    ...entry,
                    streaming: cursor < characters.length,
                    message: {
                      ...entry.message,
                      content: characters.slice(0, cursor).join(""),
                    },
                  }
                : entry,
            );
          } while (cursor < characters.length);

          const currentAgent = state.agents.find(
            (agent) => agent.id === agentId,
          );
          const isUnread = state.activeAgentId !== agentId;
          updateAgent(agentId, {
            isComposingMessage: false,
            composingBeat: undefined,
            lastEntry: { kind: "text", text: summarize(step.content) },
            lastActivityAt: Date.now(),
            hasUnread: isUnread,
            unreadCount: isUnread ? (currentAgent?.unreadCount ?? 0) + 1 : 0,
          });
          break;
        }

        case "multiple-choice": {
          appendEntry(agentId, {
            kind: "multiple-choice",
            id: createLiveId(),
            question: step.question,
            hint: step.hint,
            selection: step.selection ?? "single",
            options: step.options,
            allowCustomAnswer: step.allowCustomAnswer ?? false,
            answer: null,
            timestampMs: Date.now(),
          });
          updateAgent(agentId, {
            lastEntry: { kind: "text", text: summarize(step.question) },
            lastActivityAt: Date.now(),
          });
          break;
        }

        case "computer-use": {
          const entryId = createLiveId();
          appendEntry(agentId, {
            kind: "computer-use",
            id: entryId,
            instruction: step.instruction,
            ask: step.ask,
            status: "action-needed",
            screenKind: step.screenKind,
            timestampMs: Date.now(),
          });

          let waitResult = await waitForEntry(
            entryId,
            step.autoResolveMs ?? 7_000,
            signal,
          );
          if (waitResult === "abort" || cancelled()) return;

          let found = findEntry(entryId);
          if (
            found?.entry.kind === "computer-use" &&
            found.entry.status === "handed-over"
          ) {
            waitResult = await waitForEntry(entryId, undefined, signal);
            if (waitResult === "abort" || cancelled()) return;
            found = findEntry(entryId);
          }

          if (
            found?.entry.kind === "computer-use" &&
            found.entry.status === "action-needed"
          ) {
            setComputerStatus(entryId, "done");
          }
          break;
        }

        case "complete-computer": {
          const transcript = state.transcripts[agentId] ?? [];
          for (let index = transcript.length - 1; index >= 0; index -= 1) {
            const entry = transcript[index];
            if (entry?.kind === "computer-use" && entry.status !== "done") {
              setComputerStatus(entry.id, "done");
              break;
            }
          }
          break;
        }

        case "pull-request": {
          const entryId = createLiveId();
          appendEntry(agentId, {
            kind: "pull-request",
            id: entryId,
            status: "creating",
            title: step.title,
            repository: step.repository,
            branch: step.branch,
            number: step.number,
            additions: step.additions,
            deletions: step.deletions,
            url: step.url,
            timestampMs: Date.now(),
          });
          updateAgent(agentId, {
            lastEntry: { kind: "text", text: summarize(step.title) },
            lastActivityAt: Date.now(),
          });

          const completed = await sleep(step.createMs ?? 2_400, signal);
          if (!completed || cancelled()) return;
          updateEntry(agentId, entryId, (entry) =>
            entry.kind === "pull-request"
              ? { ...entry, status: "done" }
              : entry,
          );
          break;
        }

        case "outbound-message": {
          const entryId = createLiveId();
          appendEntry(agentId, {
            kind: "outbound-message",
            id: entryId,
            status: "ready",
            subject: step.subject,
            body: step.body,
            workspace: step.workspace,
            to: step.to,
            thread: step.thread,
            from: step.from,
            channel: step.channel,
            timestampMs: Date.now(),
          });
          updateAgent(agentId, {
            lastEntry: {
              kind: "text",
              text: step.channel === "slack" ? "Slack message" : "Draft email",
            },
            lastActivityAt: Date.now(),
          });

          const waitResult = await waitForEntry(
            entryId,
            step.autoResolveMs ?? 9_000,
            signal,
          );
          if (waitResult === "abort" || cancelled()) return;

          const found = findEntry(entryId);
          if (
            found?.entry.kind === "outbound-message" &&
            found.entry.status === "ready"
          ) {
            sendOutboundMessage(entryId);
            const sent = await sleep(1_600, signal);
            if (!sent || cancelled()) return;
          }
          break;
        }

        case "system": {
          appendEntry(agentId, {
            kind: "system",
            id: createLiveId(),
            event: step.event,
            timestampMs: Date.now(),
          });
          const formatted = formatSystemEvent(step.event);
          updateAgent(agentId, {
            lastEntry: {
              kind: "text",
              text: `${formatted.lead} ${formatted.target}`.trim(),
            },
            lastActivityAt: Date.now(),
          });

          if (step.event.type === "created-routine") {
            const agent = state.agents.find(
              (candidate) => candidate.id === agentId,
            );
            updateAgent(agentId, {
              automations: [
                ...(agent?.automations ?? []),
                {
                  id: createLiveId(),
                  name: step.event.name,
                  triggerDescription:
                    step.event.triggerDescription ?? "Scheduled",
                },
              ],
            });
          }
          break;
        }

        case "rename": {
          updateAgentProfile(agentId, { name: step.name });
          appendEntry(agentId, {
            kind: "system",
            id: createLiveId(),
            event: { type: "renamed", name: step.name },
            timestampMs: Date.now(),
          });
          break;
        }

        case "react": {
          const transcript = state.transcripts[agentId] ?? [];
          const latest = transcript.at(-1);
          if (!latest) break;
          updateEntry(agentId, latest.id, (entry) =>
            entry.reactions?.includes(step.emoji)
              ? entry
              : {
                  ...entry,
                  reactions: [...(entry.reactions ?? []), step.emoji],
                },
          );
          break;
        }
      }
    }
  }

  function stopGenerating(requestedAgentId?: string): void {
    const agentId = requestedAgentId ?? state.activeAgentId;
    if (!state.agents.some((agent) => agent.id === agentId)) return;

    const controllers = agentScriptControllers.get(agentId);
    if (controllers) {
      for (const controller of [...controllers]) controller.abort();
    }
    void antigravityApi.cancelTurn(agentId).catch(() => undefined);

    const transcript = state.transcripts[agentId] ?? [];
    const stoppedAt = Date.now();
    let changed = false;
    const nextTranscript = transcript.map((entry) => {
      if (entry.kind === "thinking" && entry.status === "thinking") {
        changed = true;
        return {
          ...entry,
          status: "stopped" as const,
          durationMs: Math.max(
            0,
            stoppedAt - (entry.timestampMs ?? stoppedAt),
          ),
        };
      }
      if (entry.kind === "send-message" && entry.streaming) {
        changed = true;
        return { ...entry, streaming: false, interrupted: true };
      }
      return entry;
    });

    if (changed) {
      commit({
        transcripts: {
          ...state.transcripts,
          [agentId]: nextTranscript,
        },
      });
    }
    activeScriptCounts.delete(agentId);
    updateAgent(agentId, {
      isRunning: false,
      isComposingMessage: false,
      composingBeat: undefined,
    });
  }

  function setDesktopPaneOpen(open: boolean): void {
    if (open === state.isDesktopPaneOpen) return;
    if (open) {
      sidebarWasExpandedBeforePane = !state.isSidebarCollapsed;
      commit({ isDesktopPaneOpen: true, isSidebarCollapsed: true });
      return;
    }

    const restoreSidebar = sidebarWasExpandedBeforePane;
    sidebarWasExpandedBeforePane = false;
    commit({
      isDesktopPaneOpen: false,
      isSidebarCollapsed: restoreSidebar ? false : state.isSidebarCollapsed,
    });
  }

  function openConversation(conversationId: string): void {
    openAgent(conversationId);
  }

  function openAgent(agentId: string): void {
    if (!state.agents.some((agent) => agent.id === agentId)) return;
    const selectedConversation = state.agents.find(
      (agent) => agent.id === agentId,
    );
    const settingsTargetId = selectedConversation?.isGroup
      ? selectedConversation.id
      : (selectedConversation?.botId ?? agentId);
    if (agentId === state.activeAgentId) {
      commit({
        isComposingNew: false,
        composeQuery: "",
        settingsAgentId: state.isSettingsOpen
          ? settingsTargetId
          : state.settingsAgentId,
      });
      clearUnread(agentId);
      return;
    }

    const draftAgentId = state.draftAgentId;
    const transcripts =
      draftAgentId && draftAgentId !== agentId
        ? Object.fromEntries(
            Object.entries(state.transcripts).filter(
              ([id]) => id !== draftAgentId,
            ),
          )
        : state.transcripts;
    const nextAgents =
      draftAgentId && draftAgentId !== agentId
        ? state.agents.filter((agent) => agent.id !== draftAgentId)
        : state.agents;

    commit({
      agents: nextAgents,
      transcripts,
      activeAgentId: agentId,
      draftAgentId:
        draftAgentId && draftAgentId !== agentId ? null : state.draftAgentId,
      isComposingNew: false,
      composeQuery: "",
      settingsAgentId: state.isSettingsOpen
        ? settingsTargetId
        : state.settingsAgentId,
    });
    void localDb.setMetaValue("activeAgentId", agentId);
    clearUnread(agentId);
  }

  function sendMessage(contentValue: string | GrokBotOutgoingMessage): void {
    const outgoing =
      typeof contentValue === "string"
        ? { text: contentValue, attachments: [] }
        : contentValue;
    const message = outgoing.text.trim();
    const attachments = (outgoing.attachments ?? [])
      .map(withoutGrokBotTransientPreview)
      .map((attachment) => ({ ...attachment }));
    if (!message && attachments.length === 0) return;

    const agentId = state.activeAgentId;
    if (!state.agents.some((agent) => agent.id === agentId)) return;

    const clientMessageId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `usr-${crypto.randomUUID()}`
        : `usr-${createLiveId()}`;
    const timestampMs = Date.now();

    void localDb.savePendingMessage({
      id: clientMessageId,
      botId: agentId,
      content: message,
      attachments: attachments.length > 0 ? attachments : undefined,
      timestampMs,
      status: "pending",
    });

    appendEntry(agentId, {
      kind: "message",
      id: clientMessageId,
      role: "user",
      content: message,
      ...(attachments.length > 0 ? { attachments } : {}),
      timestampMs,
      deliveryStatus: integrations.reply ? "sending" : "sent",
      source: {
        id: "viewer",
        kind: "human",
        name: state.content.viewer.name,
      },
    });
    updateAgent(agentId, {
      lastEntry: {
        kind: "text",
        text: summarize(
          message ||
            attachments.map((attachment) => attachment.kind).join(", "),
        ),
      },
      lastActivityAt: timestampMs,
      status: null,
      ...((() => {
        const title = state.agents.find(
          (agent) => agent.id === agentId && !agent.isGroup,
        )?.conversationTitle;
        return title == null || title === "New chat";
      })()
        ? {
            conversationTitle: summarize(
              message || attachments[0]?.kind || "New chat",
            ),
          }
        : {}),
    });

    const matchText =
      message || attachments.map((attachment) => attachment.kind).join(" ");
    if (integrations.reply) {
      startReplyStream(agentId, outgoing, integrations.reply, clientMessageId);
      return;
    }
    const reply = findReplyScript(state.content.replies, matchText);
    if (reply) startScript(agentId, reply);
  }

  function retryMessage(agentId: string, entryId: string): void {
    const transcript = state.transcripts[agentId] ?? [];
    const target = transcript.find((e) => e.id === entryId);
    if (!target || target.kind !== "message" || target.role !== "user") return;
    if (!integrations.reply) return;

    void localDb.savePendingMessage({
      id: target.id,
      botId: agentId,
      content: target.content,
      attachments: target.attachments,
      timestampMs: target.timestampMs ?? Date.now(),
      status: "pending",
    });

    updateEntry(agentId, entryId, (entry) =>
      entry.kind === "message"
        ? { ...entry, deliveryStatus: "sending", deliveryError: undefined }
        : entry,
    );

    startReplyStream(
      agentId,
      { text: target.content, attachments: target.attachments ?? [] },
      integrations.reply,
      entryId,
    );
  }

  function dismissFailedMessage(agentId: string, entryId: string): void {
    const transcript = state.transcripts[agentId] ?? [];
    const nextTranscript = transcript.filter((e) => e.id !== entryId);
    commit({
      transcripts: { ...state.transcripts, [agentId]: nextTranscript },
    });
    void localDb.deletePendingMessage(entryId);
    void localDb.saveTranscriptSnapshot(agentId, nextTranscript);
  }

  function openScreen(
    origin: ScreenOverlay["origin"],
    mode: ScreenOverlay["mode"],
  ): void {
    commit({ screenOverlay: { origin, mode } });
  }

  function closeScreen(): void {
    commit({ screenOverlay: null });
  }

  function answerChoice(entryId: string, answer: MultipleChoiceAnswer): void {
    const found = findEntry(entryId);
    if (!found || found.entry.kind !== "multiple-choice") return;
    if (found.entry.answer != null || found.entry.isDismissed) return;
    if (answer == null) return;

    const choice = found.entry;
    updateEntry(found.agentId, entryId, (entry) =>
      entry.kind === "multiple-choice" ? { ...entry, answer } : entry,
    );

    const text = formatChoiceAnswer(answer, choice.options);
    if (!text) return;

    appendEntry(found.agentId, {
      kind: "message",
      id: createLiveId(),
      role: "user",
      content: text,
      timestampMs: Date.now(),
    });
    updateAgent(found.agentId, {
      lastEntry: { kind: "text", text: summarize(text) },
      lastActivityAt: Date.now(),
    });

    const reply = findReplyScript(state.content.replies, text);
    if (reply) startScript(found.agentId, reply);
  }

  function dismissChoice(entryId: string): void {
    const found = findEntry(entryId);
    if (!found || found.entry.kind !== "multiple-choice") return;
    updateEntry(found.agentId, entryId, (entry) =>
      entry.kind === "multiple-choice"
        ? { ...entry, isDismissed: true }
        : entry,
    );
  }

  function openComputerScreen(entryId: string): void {
    commit({
      screenOverlay: {
        origin: { kind: "entry", entryId },
        mode: "agent",
      },
    });
  }

  function takeOverComputer(entryId: string): void {
    if (!setComputerStatus(entryId, "handed-over")) return;
    commit({
      screenOverlay: {
        origin: { kind: "entry", entryId },
        mode: "takeover",
      },
    });
  }

  function handOverComputer(entryId: string): void {
    setComputerStatus(entryId, "handed-over");
  }

  function finishComputerTakeOver(entryId: string): void {
    setComputerStatus(entryId, "done");
    commit({ screenOverlay: null });
  }

  function handBackComputer(entryId: string): void {
    if (!setComputerStatus(entryId, "working")) return;
    commit({ screenOverlay: null });
  }

  function sendOutboundMessage(entryId: string): void {
    const found = findEntry(entryId);
    if (
      !found ||
      found.entry.kind !== "outbound-message" ||
      found.entry.status !== "ready"
    ) {
      return;
    }

    setOutboundStatus(entryId, "sending");
    scheduleTimeout(() => {
      const current = findEntry(entryId);
      if (
        current?.entry.kind === "outbound-message" &&
        current.entry.status === "sending"
      ) {
        setOutboundStatus(entryId, "sent");
      }
    }, 1_600);
  }

  function discardOutboundMessage(entryId: string): void {
    const found = findEntry(entryId);
    if (
      !found ||
      found.entry.kind !== "outbound-message" ||
      found.entry.status === "sent" ||
      found.entry.status === "discarded"
    ) {
      return;
    }
    setOutboundStatus(entryId, "discarded");
  }

  function openCompose(mode: GrokBotComposeMode = "chat"): void {
    setDesktopPaneOpen(false);
    commit({
      isComposingNew: true,
      composeMode: mode,
      composeQuery: "",
      isCreateGroupOpen: false,
      groupDraftName: "",
      groupDraftMemberIds: [],
    });
  }

  function closeCompose(): void {
    commit({ isComposingNew: false, composeQuery: "" });
  }

  function setComposeMode(mode: GrokBotComposeMode): void {
    commit({ composeMode: mode });
  }

  function setComposeQuery(query: string): void {
    commit({ composeQuery: query });
  }

  function createConversation(botId: string): string | null {
    const profile =
      state.botProfiles.find((candidate) => candidate.id === botId) ??
      state.agents.find(
        (candidate) =>
          !candidate.isGroup && (candidate.botId ?? candidate.id) === botId,
      );
    if (!profile) return null;

    const normalizedBotId = profile.botId ?? profile.id;
    const existingConversation = [...state.agents]
      .filter(
        (candidate) =>
          !candidate.isGroup &&
          (candidate.botId ?? candidate.id) === normalizedBotId,
      )
      .sort((left, right) => {
        if (Boolean(left.isPinned) !== Boolean(right.isPinned)) {
          return left.isPinned ? -1 : 1;
        }
        return right.lastActivityAt - left.lastActivityAt;
      })[0];

    if (existingConversation) {
      const hiddenAgentIds = new Set(state.hiddenAgentIds);
      hiddenAgentIds.delete(existingConversation.id);
      commit({ hiddenAgentIds });
      openAgent(existingConversation.id);
      return existingConversation.id;
    }

    const conversationId = normalizedBotId;
    const conversation: GrokBotAgent = {
      ...profile,
      id: conversationId,
      botId: normalizedBotId,
      conversationTitle: "New chat",
      lastEntry: null,
      lastActivityAt: Date.now(),
      hasUnread: false,
      unreadCount: 0,
      isPinned: false,
      isRunning: false,
      isComposingMessage: false,
      composingBeat: undefined,
      status: null,
      isGroup: false,
      memberIds: [],
      members: undefined,
    };

    commit({
      agents: [conversation, ...state.agents],
      transcripts: { ...state.transcripts, [conversationId]: [] },
      activeAgentId: conversationId,
      draftAgentId: null,
      recentlyRevealedIds: new Set([conversationId]),
      isComposingNew: false,
      composeQuery: "",
      isCreateGroupOpen: false,
      groupDraftName: "",
      groupDraftMemberIds: [],
    });
    return conversationId;
  }

  function createAgent(name: string): void {
    const nextName = name.trim();
    if (!nextName) return;

    const botId = `bot-${createLiveId()}`;
    const agent: GrokBotAgent = {
      id: botId,
      botId,
      name: nextName,
      description: "A newly created agent.",
      lastEntry: null,
      lastActivityAt: Date.now(),
      hasUnread: false,
      isRunning: false,
      isComposingMessage: false,
      status: null,
      isGroup: false,
      memberIds: [],
      settings: state.content.settings.map((setting) => ({ ...setting })),
      tools: state.content.tools?.map((tool) => ({ ...tool })) ?? [],
      computerId: state.content.computers?.[0]?.id ?? null,
    };

    commit({
      agents: [agent, ...state.agents],
      botProfiles: [agent, ...state.botProfiles],
      transcripts: { ...state.transcripts, [botId]: [] },
      activeAgentId: botId,
      draftAgentId: null,
      recentlyRevealedIds: new Set([botId]),
      isComposingNew: false,
      composeQuery: "",
      isCreateGroupOpen: false,
      groupDraftName: "",
      groupDraftMemberIds: [],
    });

    void antigravityApi
      .createBot({ name: nextName })
      .then(({ bot }) => {
        commit({
          agents: state.agents.map((a) =>
            a.id === botId
              ? {
                  ...a,
                  id: bot.id,
                  botId: bot.id,
                  title: bot.title,
                  description: bot.description,
                  antigravity: bot.antigravity,
                }
              : a,
          ),
          botProfiles: state.botProfiles.map((b) =>
            b.id === botId
              ? {
                  ...b,
                  id: bot.id,
                  botId: bot.id,
                  title: bot.title,
                  description: bot.description,
                  antigravity: bot.antigravity,
                }
              : b,
          ),
          transcripts: {
            ...Object.fromEntries(
              Object.entries(state.transcripts).filter(([k]) => k !== botId),
            ),
            [bot.id]: state.transcripts[botId] ?? [],
          },
          activeAgentId: state.activeAgentId === botId ? bot.id : state.activeAgentId,
        });
      })
      .catch(() => undefined);
  }

  function renameConversation(conversationId: string, title: string): void {
    const nextTitle = title.trim();
    if (!nextTitle) return;
    const conversation = state.agents.find(
      (agent) => agent.id === conversationId,
    );
    if (!conversation || conversation.isGroup) return;
    updateAgent(conversationId, { conversationTitle: nextTitle });
  }

  function openCreateGroup(): void {
    setDesktopPaneOpen(false);
    commit({
      isComposingNew: false,
      composeQuery: "",
      isCreateGroupOpen: true,
      groupDraftName: "",
      groupDraftMemberIds: [],
    });
  }

  function closeCreateGroup(): void {
    commit({
      isCreateGroupOpen: false,
      groupDraftName: "",
      groupDraftMemberIds: [],
    });
  }

  function setGroupDraftName(name: string): void {
    commit({ groupDraftName: name });
  }

  function toggleGroupDraftMember(agentId: string): void {
    const agent = state.botProfiles.find(
      (candidate) => candidate.id === agentId,
    );
    if (!agent) return;
    const selected = state.groupDraftMemberIds.includes(agentId);
    commit({
      groupDraftMemberIds: selected
        ? state.groupDraftMemberIds.filter((id) => id !== agentId)
        : [...state.groupDraftMemberIds, agentId],
    });
  }

  function normalizeGroupMemberIds(
    memberIds: string[],
    group?: GrokBotAgent,
  ): string[] | null {
    const knownMemberIds = new Set([
      ...(group?.memberIds ?? []),
      ...(group?.members?.map((member) => member.id) ?? []),
    ]);
    const unique = [
      ...new Set(
        memberIds.filter(
          (id) =>
            knownMemberIds.has(id) ||
            state.botProfiles.some((agent) => agent.id === id),
        ),
      ),
    ];
    if (
      unique.length < GROUP_MIN_MEMBERS ||
      unique.length > GROUP_MAX_MEMBERS
    ) {
      return null;
    }
    return unique;
  }

  function applyGroupMembers(group: GrokBotAgent, memberIds: string[]): void {
    const members = groupMembersFromIds(state.botProfiles, memberIds);
    updateAgent(group.id, {
      memberIds,
      members,
      description: `${members.length} agents in this conversation`,
    });
  }

  function setGroupMembers(agentId: string, memberIds: string[]): void {
    const group = state.agents.find((agent) => agent.id === agentId);
    if (!group?.isGroup) return;
    const nextMemberIds = normalizeGroupMemberIds(memberIds, group);
    if (!nextMemberIds) return;
    applyGroupMembers(group, nextMemberIds);
  }

  function addGroupMember(agentId: string, memberId: string): void {
    const group = state.agents.find((agent) => agent.id === agentId);
    if (!group?.isGroup) return;
    if (group.memberIds.includes(memberId)) return;
    if (group.memberIds.length >= GROUP_MAX_MEMBERS) return;
    if (!state.botProfiles.some((agent) => agent.id === memberId)) {
      return;
    }
    const nextMemberIds = normalizeGroupMemberIds(
      [...group.memberIds, memberId],
      group,
    );
    if (!nextMemberIds) return;
    applyGroupMembers(group, nextMemberIds);
  }

  function removeGroupMember(agentId: string, memberId: string): void {
    const group = state.agents.find((agent) => agent.id === agentId);
    if (!group?.isGroup) return;
    if (!group.memberIds.includes(memberId)) return;
    const nextMemberIds = normalizeGroupMemberIds(
      group.memberIds.filter((id) => id !== memberId),
      group,
    );
    if (!nextMemberIds) return;
    applyGroupMembers(group, nextMemberIds);
  }

  function setAgentPinned(agentId: string, pinned: boolean): void {
    updateAgent(agentId, { isPinned: pinned });
    void antigravityApi.updateBot(agentId, { isPinned: pinned }).catch(() => undefined);
  }

  function setAgentUnread(agentId: string, unread: boolean): void {
    const agent = state.agents.find((candidate) => candidate.id === agentId);
    if (!agent) return;
    updateAgent(agentId, {
      hasUnread: unread,
      unreadCount: unread ? Math.max(agent.unreadCount ?? 0, 1) : 0,
    });
  }

  function hideAgent(agentId: string): void {
    if (!state.agents.some((agent) => agent.id === agentId)) return;
    const hiddenAgentIds = new Set(state.hiddenAgentIds);
    hiddenAgentIds.add(agentId);
    const recentlyRevealedIds = new Set(state.recentlyRevealedIds);
    recentlyRevealedIds.delete(agentId);
    commit({ hiddenAgentIds, recentlyRevealedIds });
  }

  function deleteAgent(conversationId: string): void {
    const conversation = state.agents.find(
      (candidate) => candidate.id === conversationId,
    );
    if (!conversation) return;

    const remainingAgents = state.agents.filter(
      (candidate) => candidate.id !== conversationId,
    );
    const deletedEntryIds = new Set(
      (state.transcripts[conversationId] ?? []).map((entry) => entry.id),
    );
    const hiddenAgentIds = new Set(state.hiddenAgentIds);
    const recentlyRevealedIds = new Set(state.recentlyRevealedIds);
    hiddenAgentIds.delete(conversationId);
    recentlyRevealedIds.delete(conversationId);

    const orderedRemainingAgents = [...remainingAgents].sort((left, right) => {
      if (Boolean(left.isPinned) !== Boolean(right.isPinned)) {
        return left.isPinned ? -1 : 1;
      }
      return right.lastActivityAt - left.lastActivityAt;
    });
    const wasActive = state.activeAgentId === conversationId;
    const nextActiveAgent = wasActive
      ? (orderedRemainingAgents.find(
          (candidate) => !hiddenAgentIds.has(candidate.id),
        ) ??
        orderedRemainingAgents[0] ??
        null)
      : null;
    const activeAgentId = wasActive
      ? (nextActiveAgent?.id ?? "")
      : state.activeAgentId;
    const settingsAgentDeleted =
      state.settingsAgentId !== null &&
      state.settingsAgentId === conversationId;
    const clearsScreenOverlay =
      state.screenOverlay?.origin.kind === "agent"
        ? state.screenOverlay.origin.agentId === conversationId
        : deletedEntryIds.has(state.screenOverlay?.origin.entryId ?? "");
    const nextAgents = remainingAgents.map((candidate) =>
      nextActiveAgent?.id === candidate.id && candidate.hasUnread
        ? { ...candidate, hasUnread: false, unreadCount: 0 }
        : candidate,
    );
    const cancelsComposing = state.draftAgentId === conversationId || wasActive;

    for (const controller of agentScriptControllers.get(conversationId) ?? []) {
      controller.abort();
    }
    agentScriptControllers.delete(conversationId);
    activeScriptCounts.delete(conversationId);
    for (const entryId of deletedEntryIds) signalEntry(entryId);

    commit({
      content: {
        ...state.content,
        agents: state.content.agents.filter(
          ({ agent: candidate }) => candidate.id !== conversationId,
        ),
      },
      agents: nextAgents,
      transcripts: Object.fromEntries(
        Object.entries(state.transcripts).filter(
          ([id]) => id !== conversationId,
        ),
      ),
      activeAgentId,
      hiddenAgentIds,
      recentlyRevealedIds,
      draftAgentId:
        state.draftAgentId === conversationId ? null : state.draftAgentId,
      isComposingNew: cancelsComposing ? false : state.isComposingNew,
      composeQuery: cancelsComposing ? "" : state.composeQuery,
      settingsAgentId: settingsAgentDeleted ? null : state.settingsAgentId,
      isSettingsOpen: settingsAgentDeleted ? false : state.isSettingsOpen,
      contextMenu:
        state.contextMenu?.target.agentId === conversationId
          ? null
          : state.contextMenu,
      screenOverlay: clearsScreenOverlay ? null : state.screenOverlay,
    });
    void antigravityApi.deleteBot(conversationId).catch(() => undefined);
  }

  function createGroup(name?: string): string | null {
    const memberIds = canonicalMemberIds(
      state.groupDraftMemberIds.filter((id) =>
        state.botProfiles.some((agent) => agent.id === id),
      ),
    );
    if (
      memberIds.length < GROUP_MIN_MEMBERS ||
      memberIds.length > GROUP_MAX_MEMBERS
    ) {
      return null;
    }

    const memberKey = memberIds.join(",");
    const existingGroup = state.agents.find(
      (agent) =>
        agent.isGroup &&
        canonicalMemberIds(agent.memberIds).join(",") === memberKey,
    );
    if (existingGroup) {
      openAgent(existingGroup.id);
      commit({
        isCreateGroupOpen: false,
        groupDraftName: "",
        groupDraftMemberIds: [],
      });
      return existingGroup.id;
    }

    const members = groupMembersFromIds(state.agents, memberIds);
    const groupName =
      (name ?? state.groupDraftName).trim() ||
      `Group with ${members
        .slice(0, 2)
        .map((member) => member.name)
        .join(" + ")}`;
    const groupId = `group-${createLiveId()}`;
    const group: GrokBotAgent = {
      id: groupId,
      name: groupName,
      title: "Group chat",
      description: `${members.length} agents in this conversation`,
      avatarModel: { shape: "grok", motion: "idle" },
      lastEntry: null,
      lastActivityAt: Date.now(),
      hasUnread: false,
      isRunning: false,
      isComposingMessage: false,
      status: null,
      isGroup: true,
      memberIds,
      members,
      tools: state.content.tools?.map((tool) => ({ ...tool })) ?? [],
      computerId: null,
      settings: state.content.settings.map((setting) => ({ ...setting })),
    };

    commit({
      agents: [group, ...state.agents],
      transcripts: { ...state.transcripts, [groupId]: [] },
      activeAgentId: groupId,
      isCreateGroupOpen: false,
      groupDraftName: "",
      groupDraftMemberIds: [],
      recentlyRevealedIds: new Set([groupId]),
    });
    return groupId;
  }

  function openSettings(agentId = state.activeAgentId): void {
    const conversation = state.agents.find((agent) => agent.id === agentId);
    const target = conversation
      ? conversation.isGroup
        ? conversation
        : (state.botProfiles.find(
            (profile) => profile.id === (conversation.botId ?? conversation.id),
          ) ?? conversation)
      : state.botProfiles.find((profile) => profile.id === agentId);
    if (!target) return;
    setDesktopPaneOpen(true);
    commit({ isSettingsOpen: true, settingsAgentId: target.id });
  }

  function closeSettings(): void {
    commit({ isSettingsOpen: false, settingsAgentId: null });
    if (state.isDesktopPaneOpen) setDesktopPaneOpen(false);
  }

  function updateAgentProfile(
    agentId: string,
    patch: Partial<
      Pick<GrokBotAgent, "name" | "title" | "description" | "avatarModel">
    >,
  ): void {
    const conversation = state.agents.find(
      (candidate) => candidate.id === agentId,
    );
    const profileId = resolveBotProfileId(agentId);
    const agent =
      (profileId
        ? state.botProfiles.find((candidate) => candidate.id === profileId)
        : null) ?? conversation;
    if (!agent) return;
    const nextPatch = {
      name: patch.name?.trim() || agent.name,
      title: patch.title ?? agent.title,
      description: patch.description ?? agent.description,
      avatarModel: patch.avatarModel ?? agent.avatarModel,
    };
    if (!updateBot(agentId, nextPatch)) {
      updateAgent(agent.id, nextPatch);
    }
    void antigravityApi.updateBot(agent.id, nextPatch).catch(() => undefined);
  }

  function setAgentToolEnabled(
    agentId: string,
    toolId: GrokBotToolId,
    enabled: boolean,
  ): void {
    const botId = resolveBotProfileId(agentId);
    const agent = state.botProfiles.find((candidate) => candidate.id === botId);
    if (!agent) return;
    const tools =
      agent.tools ?? state.content.tools?.map((tool) => ({ ...tool })) ?? [];
    updateBot(agentId, {
      tools: tools.map((tool) =>
        tool.id === toolId ? { ...tool, isEnabled: enabled } : tool,
      ),
    });
  }

  function assignAgentComputer(
    agentId: string,
    computerId: string | null,
  ): void {
    if (
      computerId !== null &&
      !state.content.computers?.some((computer) => computer.id === computerId)
    ) {
      return;
    }
    updateBot(agentId, { computerId });
  }

  function openContextMenu(menu: GrokBotContextMenuState): void {
    commit({ contextMenu: menu });
  }

  function closeContextMenu(): void {
    if (state.contextMenu) commit({ contextMenu: null });
  }

  function startAsr(): void {
    const phase: GrokBotAsrPhase = "requesting-permission";
    commit({
      asr: {
        ...state.asr,
        phase,
        isListening: isActiveAsrPhase(phase),
        error: undefined,
        interimTranscript: "",
      },
    });
  }

  function stopAsr(): void {
    commit({
      asr: {
        ...state.asr,
        phase: "idle",
        isListening: false,
        error: undefined,
        interimTranscript: "",
      },
    });
  }

  function setAsrCapability(capability: GrokBotAsrCapability): void {
    const resetsPhase =
      !capability.supported ||
      state.asr.phase === "unsupported" ||
      state.asr.phase === "error";
    const phase: GrokBotAsrPhase = !capability.supported
      ? "unsupported"
      : resetsPhase
        ? "idle"
        : state.asr.phase;
    commit({
      asr: {
        ...state.asr,
        capability: { ...capability },
        phase,
        isListening: isActiveAsrPhase(phase),
        isSupported: capability.supported,
        error: resetsPhase ? undefined : state.asr.error,
      },
    });
  }

  function setAsrPhase(phase: GrokBotAsrPhase): void {
    commit({
      asr: {
        ...state.asr,
        phase,
        isListening: isActiveAsrPhase(phase),
        isSupported: phase === "unsupported" ? false : state.asr.isSupported,
        error: phase === "error" ? state.asr.error : undefined,
      },
    });
  }

  function setAsrError(error?: string): void {
    const message = error?.trim() || undefined;
    const phase: GrokBotAsrPhase = message ? "error" : "idle";
    commit({
      asr: {
        ...state.asr,
        phase,
        isListening: false,
        error: message,
        interimTranscript: "",
      },
    });
  }

  function setAsrPartial(text: string): void {
    commit({ asr: { ...state.asr, interimTranscript: text } });
  }

  function commitAsrTranscript(text?: string): void {
    const transcript = (
      text ??
      state.asr.interimTranscript ??
      state.asr.transcript
    ).trim();
    if (!transcript) return;
    commit({
      scriptedComposerText: transcript,
      asr: {
        ...state.asr,
        phase: "idle",
        isListening: false,
        transcript,
        interimTranscript: "",
        error: undefined,
      },
    });
  }

  function setSidebarCollapsed(collapsed: boolean): void {
    sidebarWasExpandedBeforePane = false;
    if (state.isSidebarCollapsed !== collapsed) {
      commit({ isSidebarCollapsed: collapsed });
    }
  }

  function resizeSidebar(width: number): void {
    sidebarWasExpandedBeforePane = false;
    const collapsed = state.isSidebarCollapsed;
    const threshold = collapsed
      ? SIDEBAR_EXPAND_AT_WIDTH
      : SIDEBAR_COLLAPSE_AT_WIDTH;

    if (width < threshold) {
      if (!collapsed) commit({ isSidebarCollapsed: true });
      return;
    }

    commit({
      isSidebarCollapsed: false,
      sidebarWidth: clamp(width, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH),
    });
  }

  function setShellWidth(width: number): void {
    if (width !== state.shellWidth) commit({ shellWidth: width });
  }

  function resizeDesktopPane(width: number): void {
    if (width < DESKTOP_PANE_COLLAPSE_AT_WIDTH) {
      setDesktopPaneOpen(false);
      return;
    }

    commit({
      desktopPaneWidth: clamp(
        width,
        DESKTOP_PANE_COLLAPSE_AT_WIDTH,
        desktopPaneMaxWidth(state.shellWidth),
      ),
    });
  }

  function setAgentSettingEnabled(
    agentId: string,
    settingId: string,
    enabled: boolean,
  ): void {
    const botId = resolveBotProfileId(agentId);
    const agent = state.botProfiles.find((candidate) => candidate.id === botId);
    if (!agent?.settings) return;
    updateBot(agentId, {
      settings: agent.settings.map((setting) =>
        setting.id === settingId ? { ...setting, isEnabled: enabled } : setting,
      ),
    });
  }

  function applyEndState(
    nextContent: GrokBotContent,
    nextActiveAgentId: string,
  ): void {
    cancelRuntime();
    const nextAgents = agentsFromContent(nextContent);
    commit({
      content: nextContent,
      agents: nextAgents,
      transcripts: Object.fromEntries(
        nextContent.agents.map(({ agent, transcript }) => [
          agent.id,
          transcript,
        ]),
      ),
      activeAgentId: nextAgents.some((agent) => agent.id === nextActiveAgentId)
        ? nextActiveAgentId
        : (nextAgents[0]?.id ?? ""),
      hiddenAgentIds: new Set<string>(),
      recentlyRevealedIds: new Set<string>(),
      isSidebarCollapsed: false,
      isDesktopPaneOpen: false,
      isComposingNew: false,
      composeQuery: "",
      screenOverlay: null,
      isSettingsOpen: false,
      settingsAgentId: null,
      isCreateGroupOpen: false,
      groupDraftName: "",
      groupDraftMemberIds: [],
      contextMenu: null,
      asr: createDefaultAsrState(),
      scriptedComposerText: null,
      scriptedScreen: null,
      draftAgentId: null,
    });
  }

  async function resolveApproval(
    approvalId: string,
    entryId: string,
    payload: { optionId?: string; cancelled?: boolean },
  ): Promise<void> {
    const found = findEntry(entryId);
    const { decision } = await antigravityApi.resolveApproval(approvalId, payload);
    if (found) {
      updateEntry(found.agentId, entryId, (entry) =>
        entry.kind === "approval" ? { ...entry, decision } : entry,
      );
      updateAgent(found.agentId, {
        status: null,
        avatarModel: {
          ...(state.agents.find((a) => a.id === found.agentId)?.avatarModel ?? {
            shape: "blob",
          }),
          motion: "working",
        },
      });
    }
  }

  async function updateBotConfig(
    agentId: string,
    patch: Partial<AntigravityBotConfig>,
  ): Promise<void> {
    const { bot } = await antigravityApi.updateBot(agentId, {
      antigravity: patch,
    });
    updateBot(agentId, {
      antigravity: bot.antigravity,
    });
  }

  async function resetBotSession(
    agentId: string,
    clearTranscript = false,
  ): Promise<void> {
    const { bot } = await antigravityApi.resetSession(agentId, clearTranscript);
    updateBot(agentId, {
      antigravity: bot.antigravity,
    });
    if (clearTranscript) {
      commit({
        transcripts: { ...state.transcripts, [agentId]: [] },
      });
    }
  }

  function hydrateFromServer(
    nextContent: GrokBotContent,
    nextActiveAgentId?: string,
  ): void {
    const incomingAgents = agentsFromContent(nextContent);
    const mergedAgents = incomingAgents.map((incoming) => {
      const existing = state.agents.find((a) => a.id === incoming.id);
      if (existing?.isRunning) {
        return {
          ...incoming,
          isRunning: true,
          isComposingMessage: existing.isComposingMessage,
          composingBeat: existing.composingBeat,
          status: existing.status,
        };
      }
      return incoming;
    });

    const mergedTranscripts: Record<string, GrokBotTranscriptEntry[]> = {};
    for (const { agent, transcript: serverEntries } of nextContent.agents) {
      const currentEntries = state.transcripts[agent.id] ?? [];
      const localUnconfirmed = currentEntries.filter(
        (e) =>
          (e.kind === "message" &&
            e.role === "user" &&
            (e.deliveryStatus === "failed" || e.deliveryStatus === "sending") &&
            !serverEntries.some((s) => s.id === e.id)) ||
          (e.kind === "send-message" && e.streaming && !serverEntries.some((s) => s.id === e.id)),
      );
      mergedTranscripts[agent.id] = mergeTranscriptEntries(
        serverEntries,
        localUnconfirmed,
      );
      void localDb.saveTranscriptSnapshot(agent.id, mergedTranscripts[agent.id]);
    }

    const activeId =
      nextActiveAgentId && mergedAgents.some((a) => a.id === nextActiveAgentId)
        ? nextActiveAgentId
        : mergedAgents.some((a) => a.id === state.activeAgentId)
          ? state.activeAgentId
          : (mergedAgents[0]?.id ?? "");

    commit({
      content: nextContent,
      agents: mergedAgents,
      botProfiles: botProfilesFromConversations(mergedAgents),
      transcripts: mergedTranscripts,
      activeAgentId: activeId,
    });
  }

  function mapBotRecordToAgent(bot: BotRecord, existing?: GrokBotAgent): GrokBotAgent {
    return {
      ...(existing ?? {}),
      id: bot.id,
      botId: bot.id,
      name: bot.name,
      title: bot.title,
      description: bot.description,
      hue: bot.hue as GrokBotAgent["hue"],
      avatarModel: bot.avatarModel as GrokBotAgent["avatarModel"],
      lastEntry: bot.lastEntryText ? { kind: "text", text: bot.lastEntryText } : null,
      lastActivityAt: bot.lastActivityAt,
      hasUnread: bot.hasUnread,
      unreadCount: bot.unreadCount,
      isPinned: bot.isPinned,
      isRunning: existing?.isRunning ?? false,
      isComposingMessage: existing?.isComposingMessage ?? false,
      composingBeat: existing?.composingBeat,
      status: existing?.status ?? null,
      isGroup: false,
      memberIds: [],
      settings:
        existing?.settings ??
        state.content.settings.map((setting: AgentSetting) => ({ ...setting })),
      tools:
        existing?.tools ??
        state.content.tools?.map((tool: AgentToolConfig) => ({ ...tool })) ??
        [],
      computerId: existing?.computerId ?? state.content.computers?.[0]?.id ?? null,
      antigravity: bot.antigravity,
    };
  }

  function applySyncDelta(
    delta: SyncDeltaResponse,
    pendingByBot: Record<string, PendingMessageRecord[]> = {},
  ): void {
    const nextTranscripts: Record<string, GrokBotTranscriptEntry[]> = delta.fullReset
      ? {}
      : { ...state.transcripts };

    for (const botId of delta.clearedBotIds) {
      nextTranscripts[botId] = [];
    }

    const groupedIncoming: Record<string, GrokBotTranscriptEntry[]> = {};
    for (const rec of delta.updatedEntries) {
      const mapped = mapTranscriptRecord(rec);
      if (!mapped) continue;
      if (!groupedIncoming[rec.botId]) groupedIncoming[rec.botId] = [];
      groupedIncoming[rec.botId].push(mapped);
    }

    for (const [botId, incoming] of Object.entries(groupedIncoming)) {
      const base = nextTranscripts[botId] ?? [];
      nextTranscripts[botId] = mergeTranscriptEntries(base, incoming);
    }

    for (const [botId, pending] of Object.entries(pendingByBot)) {
      const current = nextTranscripts[botId] ?? [];
      const { entries, confirmedIds } = reconcileTranscriptWithPending(current, pending);
      nextTranscripts[botId] = entries;
      for (const id of confirmedIds) {
        void localDb.deletePendingMessage(id);
      }
    }

    let nextAgents = state.agents;
    if (delta.bots.length > 0) {
      nextAgents = delta.bots.map((bot) =>
        mapBotRecordToAgent(
          bot,
          state.agents.find((a) => a.id === bot.id),
        ),
      );
      void localDb.saveBots(delta.bots);
    }

    for (const [botId, entries] of Object.entries(nextTranscripts)) {
      void localDb.saveTranscriptSnapshot(botId, entries);
    }
    void localDb.setMetaValue("syncRev", delta.syncRev);
    void localDb.setMetaValue("lastSyncedAt", Date.now());

    const activeId = nextAgents.some((a) => a.id === state.activeAgentId)
      ? state.activeAgentId
      : (nextAgents[0]?.id ?? "");

    commit({
      agents: nextAgents,
      botProfiles: botProfilesFromConversations(nextAgents),
      transcripts: nextTranscripts,
      activeAgentId: activeId,
    });
  }

  function applyLiveSyncEvent(event: SyncStreamEvent): void {
    switch (event.type) {
      case "hello":
      case "heartbeat":
        void localDb.setMetaValue("syncRev", event.syncRev);
        break;
      case "transcript-upsert": {
        const mapped = mapTranscriptRecord(event.entry);
        if (!mapped) break;
        const current = state.transcripts[event.entry.botId] ?? [];
        const next = mergeTranscriptEntries(current, [mapped]);
        commit({
          transcripts: { ...state.transcripts, [event.entry.botId]: next },
        });
        void localDb.deletePendingMessage(event.entry.id);
        void localDb.saveTranscriptSnapshot(event.entry.botId, next);
        void localDb.setMetaValue("syncRev", event.syncRev);
        break;
      }
      case "transcript-clear": {
        commit({
          transcripts: { ...state.transcripts, [event.botId]: [] },
        });
        void localDb.saveTranscriptSnapshot(event.botId, []);
        void localDb.setMetaValue("syncRev", event.syncRev);
        break;
      }
      case "bot-upsert": {
        const exists = state.agents.some((a) => a.id === event.bot.id);
        const mapped = mapBotRecordToAgent(
          event.bot,
          state.agents.find((a) => a.id === event.bot.id),
        );
        const nextAgents = exists
          ? state.agents.map((a) => (a.id === event.bot.id ? mapped : a))
          : [mapped, ...state.agents];
        commit({
          agents: nextAgents,
          botProfiles: botProfilesFromConversations(nextAgents),
        });
        void localDb.setMetaValue("syncRev", event.syncRev);
        break;
      }
      case "bot-delete": {
        const nextAgents = state.agents.filter((a) => a.id !== event.botId);
        const nextTranscripts = { ...state.transcripts };
        delete nextTranscripts[event.botId];
        commit({
          agents: nextAgents,
          botProfiles: botProfilesFromConversations(nextAgents),
          transcripts: nextTranscripts,
          activeAgentId:
            state.activeAgentId === event.botId
              ? (nextAgents[0]?.id ?? "")
              : state.activeAgentId,
        });
        void localDb.setMetaValue("syncRev", event.syncRev);
        break;
      }
      case "turn-event": {
        // Ignore live turn-event streaming deltas if this tab originated the turn
        if (event.originClientId === CLIENT_INSTANCE_ID) break;
        const { botId, event: turnEv } = event;
        const liveMsgId = `remote-live-msg-${botId}`;
        const liveThinkId = `remote-live-th-${botId}`;
        if (turnEv.type === "thinking") {
          const current = state.transcripts[botId] ?? [];
          const existing = current.find((e) => e.id === liveThinkId);
          if (!existing) {
            appendEntry(botId, {
              kind: "thinking",
              id: liveThinkId,
              text: turnEv.text,
              status: turnEv.done ? "complete" : "thinking",
              timestampMs: Date.now(),
            });
          } else {
            updateEntry(botId, liveThinkId, (entry) =>
              entry.kind === "thinking"
                ? {
                    ...entry,
                    text: entry.text + turnEv.text,
                    status: turnEv.done ? "complete" : entry.status,
                  }
                : entry,
            );
          }
          updateAgent(botId, { isRunning: true, isComposingMessage: true });
        } else if (turnEv.type === "text-delta") {
          const current = state.transcripts[botId] ?? [];
          const existing = current.find((e) => e.id === liveMsgId);
          if (!existing) {
            appendEntry(botId, {
              kind: "send-message",
              id: liveMsgId,
              streaming: true,
              timestampMs: Date.now(),
              message: { type: "text", content: turnEv.delta },
            });
          } else {
            updateEntry(botId, liveMsgId, (entry) =>
              entry.kind === "send-message"
                ? {
                    ...entry,
                    message: {
                      ...entry.message,
                      content: entry.message.content + turnEv.delta,
                    },
                  }
                : entry,
            );
          }
          updateAgent(botId, {
            isRunning: true,
            isComposingMessage: true,
            composingBeat: { state: "streaming", label: "Streaming" },
          });
        } else if (turnEv.type === "done" || turnEv.type === "error") {
          const filtered = (state.transcripts[botId] ?? []).filter(
            (e) => e.id !== liveMsgId && e.id !== liveThinkId,
          );
          commit({
            transcripts: { ...state.transcripts, [botId]: filtered },
          });
          updateAgent(botId, {
            isRunning: false,
            isComposingMessage: false,
            composingBeat: undefined,
            status: turnEv.type === "error" ? { icon: "x-circle", label: "Turn error" } : null,
          });
        }
        break;
      }
    }
  }

  actions = {
    openConversation,
    openAgent,
    setTheme,
    sendMessage,
    openScreen,
    closeScreen,
    answerChoice,
    dismissChoice,
    openComputerScreen,
    takeOverComputer,
    handOverComputer,
    finishComputerTakeOver,
    handBackComputer,
    sendOutboundMessage,
    discardOutboundMessage,
    openCompose,
    closeCompose,
    setComposeMode,
    setComposeQuery,
    createAgent,
    createConversation,
    renameConversation,
    openCreateGroup,
    closeCreateGroup,
    setGroupDraftName,
    toggleGroupDraftMember,
    createGroup,
    setGroupMembers,
    addGroupMember,
    removeGroupMember,
    setAgentPinned,
    setAgentUnread,
    hideAgent,
    deleteAgent,
    openSettings,
    closeSettings,
    updateAgentProfile,
    setAgentToolEnabled,
    assignAgentComputer,
    openContextMenu,
    closeContextMenu,
    startAsr,
    stopAsr,
    setAsrCapability,
    setAsrPhase,
    setAsrError,
    setAsrPartial,
    commitAsrTranscript,
    setSidebarCollapsed,
    resizeSidebar,
    setShellWidth,
    setDesktopPaneOpen,
    resizeDesktopPane,
    setAgentSettingEnabled,
    startScript,
    stopGenerating,
    setPanelResizing(isResizing: boolean) {
      commit({ isPanelResizing: isResizing });
    },
    setScriptedComposerText(text: string | null) {
      commit({ scriptedComposerText: text });
    },
    setScriptedScreen(screen: unknown) {
      commit({ scriptedScreen: screen });
    },
    applyEndState,
    resolveApproval,
    updateBotConfig,
    resetBotSession,
    hydrateFromServer,
    retryMessage,
    dismissFailedMessage,
    applySyncDelta,
    applyLiveSyncEvent,
  };
  value = { ...state, state, actions };

  return {
    get state() {
      return state;
    },
    get actions() {
      return actions;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      return value;
    },
    activate() {
      activeMounts += 1;
    },
    deactivate() {
      activeMounts = Math.max(0, activeMounts - 1);
    },
    disposeIfInactive() {
      if (activeMounts === 0) destroy();
    },
    setIntegrations(nextIntegrations) {
      integrations = nextIntegrations;
    },
  };
}

const GrokBotStoreContext = createContext<InternalGrokBotStore | null>(null);
const GrokBotIntegrationsContext = createContext<GrokBotIntegrations>({});
const GrokBotSlotsContext = createContext<GrokBotSlots>({});

export interface GrokBotStoreProviderProps {
  content?: GrokBotContent;
  activeConversationId?: string;
  /** @deprecated Use activeConversationId. */
  activeAgentId?: string;
  theme?: BabyGrokBotTheme;
  integrations?: GrokBotIntegrations;
  slots?: GrokBotSlots;
  children: ReactNode;
}

export function GrokBotStoreProvider({
  content,
  activeConversationId,
  activeAgentId,
  theme,
  integrations,
  slots,
  children,
}: GrokBotStoreProviderProps) {
  const [store] = useState(() =>
    createGrokBotStore(
      content ?? DEFAULT_DEMO_CONTENT,
      activeConversationId ?? activeAgentId,
      theme,
      integrations,
    ),
  );

  useEffect(() => {
    store.setIntegrations(integrations ?? {});
  }, [integrations, store]);

  const isFirstContentMount = useState({ current: true })[0];
  useEffect(() => {
    if (isFirstContentMount.current) {
      isFirstContentMount.current = false;
      return;
    }
    if (content) {
      store.actions.hydrateFromServer(content, activeConversationId ?? activeAgentId);
    }
  }, [content, activeConversationId, activeAgentId, store, isFirstContentMount]);

  useEffect(() => {
    if (theme) store.actions.setTheme(theme);
  }, [store, theme]);

  useEffect(() => {
    store.activate();
    return () => {
      store.deactivate();
      queueMicrotask(store.disposeIfInactive);
    };
  }, [store]);

  return (
    <GrokBotStoreContext.Provider value={store}>
      <GrokBotIntegrationsContext.Provider value={integrations ?? {}}>
        <GrokBotSlotsContext.Provider value={slots ?? {}}>
          {children}
        </GrokBotSlotsContext.Provider>
      </GrokBotIntegrationsContext.Provider>
    </GrokBotStoreContext.Provider>
  );
}

export function useGrokBotIntegrations(): GrokBotIntegrations {
  return useContext(GrokBotIntegrationsContext);
}

export function useGrokBotSlots(): GrokBotSlots {
  return useContext(GrokBotSlotsContext);
}

function useRequiredGrokBotStore(): InternalGrokBotStore {
  const store = useContext(GrokBotStoreContext);
  if (!store) {
    throw new Error(
      "BabyGrokBot components must render inside <GrokBotStoreProvider>",
    );
  }
  return store;
}

export function useGrokBotStore(): GrokBotStoreSnapshot {
  const store = useRequiredGrokBotStore();
  return useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
}

export function useGrokBotActions(): GrokBotStoreActions {
  return useRequiredGrokBotStore().actions;
}

export function useGrokBotContent(): GrokBotContent {
  const store = useRequiredGrokBotStore();
  return useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot().state.content,
    () => store.getSnapshot().state.content,
  );
}

export function useActiveAgent(): GrokBotAgent | undefined {
  const store = useRequiredGrokBotStore();
  return useSyncExternalStore(
    store.subscribe,
    () => {
      const current = store.getSnapshot().state;
      return (
        current.agents.find((agent) => agent.id === current.activeAgentId) ??
        current.agents[0]
      );
    },
    () => {
      const current = store.getSnapshot().state;
      return (
        current.agents.find((agent) => agent.id === current.activeAgentId) ??
        current.agents[0]
      );
    },
  );
}

export const useActiveConversation = useActiveAgent;

export function useBotProfiles(): GrokBotAgent[] {
  const store = useRequiredGrokBotStore();
  return useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot().state.botProfiles,
    () => store.getSnapshot().state.botProfiles,
  );
}

export function useActiveTranscript(): GrokBotTranscriptEntry[] {
  const store = useRequiredGrokBotStore();
  return useSyncExternalStore(
    store.subscribe,
    () =>
      store.getSnapshot().state.transcripts[
        store.getSnapshot().state.activeAgentId
      ] ?? EMPTY_TRANSCRIPT,
    () =>
      store.getSnapshot().state.transcripts[
        store.getSnapshot().state.activeAgentId
      ] ?? EMPTY_TRANSCRIPT,
  );
}

export function useOptionalGrokBotActions(): GrokBotStoreActions | null {
  return useContext(GrokBotStoreContext)?.actions ?? null;
}
