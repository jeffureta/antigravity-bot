import { useEffect, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { stripMarkdownPreview } from "../../lib/grok-bot/format";
import { useGrokBotSlots } from "../../lib/grok-bot/store";
import { useSyncStatus } from "../../lib/grok-bot/syncStatus";
import type {
  AgentLastEntry,
  GrokBotAgent,
  GrokBotContextMenuState,
  GrokBotViewer,
} from "../../lib/grok-bot/types";
import { AgentAvatar, GrokBotIcon } from "./AgentAvatar";
import {
  openAgentContextMenu,
  openAgentContextMenuFromKeyboard,
} from "./ContextMenu";

export interface MobileChatListProps {
  agents: GrokBotAgent[];
  title: string;
  viewer: GrokBotViewer;
  onOpenAgent: (agentId: string) => void;
  onOpenCreate?: () => void;
  onOpenCompose?: () => void;
  onOpenSettings?: () => void;
  onQuickPrompt?: (agentId: string, prompt: string) => void;
  onOpenMenu?: (menu: GrokBotContextMenuState) => void;
  isDark?: boolean;
  onToggleTheme?: () => void;
  animatedPinned?: boolean;
  activeAgentId?: string;
}

const HOME_QUICK_STARTERS = [
  "Summarize my priorities for today",
  "Research a topic and compare options",
  "Help me debug or build a feature",
] as const;

const dayStart = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

const formatAgentTime = (timestampMs: number) => {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  const date = new Date(timestampMs);
  const now = new Date();
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  if (days <= 0) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  if (days === 1) return "Yesterday";
  if (days < 7) return date.toLocaleDateString([], { weekday: "short" });
  return date.toLocaleDateString([], {
    month: "numeric",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear()
      ? {}
      : { year: "2-digit" as const }),
  });
};

const formatLastEntryPreview = (entry: AgentLastEntry | null) =>
  stripMarkdownPreview(entry?.text ?? "");

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE = 10;
const CLICK_SUPPRESSION_MS = 1_000;
const NOOP_MENU = () => undefined;

const cn = (...values: Array<string | false | null | undefined>) =>
  values.filter(Boolean).join(" ");

const unreadLabel = (agent: GrokBotAgent) => {
  if (!agent.hasUnread) return "";
  const count = agent.unreadCount ?? 0;
  return count > 0 ? `${count} unread` : "Unread";
};

const conversationPreview = (agent: GrokBotAgent) => {
  if (agent.isComposingMessage) return "Typing...";
  if (agent.status) return agent.status.label;
  if (agent.lastEntry) return formatLastEntryPreview(agent.lastEntry);
  if (agent.conversationTitle) return agent.name;
  if (agent.isGroup && agent.members?.length) {
    return agent.members.map((member) => member.name).join(", ");
  }
  return agent.description
    ? stripMarkdownPreview(agent.description)
    : "Tap to start a conversation";
};

function useConversationRowInteractions({
  agentId,
  onOpen,
  onOpenMenu,
}: {
  agentId: string;
  onOpen: () => void;
  onOpenMenu: (menu: GrokBotContextMenuState) => void;
}) {
  const timerRef = useRef<number | null>(null);
  const suppressionTimerRef = useRef<number | null>(null);
  const scrollCleanupRef = useRef<(() => void) | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const pointerStartRef = useRef({ x: 0, y: 0 });
  const suppressClickRef = useRef(false);
  const lastLongPressAtRef = useRef(0);

  const clearClickSuppression = () => {
    suppressClickRef.current = false;
    if (suppressionTimerRef.current !== null) {
      window.clearTimeout(suppressionTimerRef.current);
      suppressionTimerRef.current = null;
    }
  };

  const armClickSuppression = () => {
    suppressClickRef.current = true;
    if (suppressionTimerRef.current !== null) {
      window.clearTimeout(suppressionTimerRef.current);
    }
    suppressionTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      suppressionTimerRef.current = null;
    }, CLICK_SUPPRESSION_MS);
  };

  const clearScrollListener = () => {
    scrollCleanupRef.current?.();
    scrollCleanupRef.current = null;
  };

  const cancelPendingPress = (
    keepClickSuppression = suppressClickRef.current,
  ) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    clearScrollListener();
    pointerIdRef.current = null;
    if (!keepClickSuppression) clearClickSuppression();
  };

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (suppressionTimerRef.current !== null) {
        window.clearTimeout(suppressionTimerRef.current);
      }
      clearScrollListener();
    },
    [],
  );

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;

    cancelPendingPress();
    clearClickSuppression();
    pointerIdRef.current = event.pointerId;
    pointerStartRef.current = { x: event.clientX, y: event.clientY };

    const row = event.currentTarget;
    const x = event.clientX;
    const y = event.clientY;
    const handleScroll = () => cancelPendingPress();
    window.addEventListener("scroll", handleScroll, {
      capture: true,
      passive: true,
    });
    scrollCleanupRef.current = () => {
      window.removeEventListener("scroll", handleScroll, true);
    };

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      lastLongPressAtRef.current = performance.now();
      armClickSuppression();
      row.focus({ preventScroll: true });
      onOpenMenu({
        target: { kind: "agent", agentId },
        x,
        y,
      });
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (pointerIdRef.current !== event.pointerId) return;
    const dx = event.clientX - pointerStartRef.current.x;
    const dy = event.clientY - pointerStartRef.current.y;
    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_TOLERANCE) {
      cancelPendingPress();
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (pointerIdRef.current !== event.pointerId) return;
    cancelPendingPress(true);
    if (suppressClickRef.current) armClickSuppression();
  };

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (suppressClickRef.current) {
      event.preventDefault();
      event.stopPropagation();
      clearClickSuppression();
      return;
    }
    onOpen();
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    cancelPendingPress();
    if (performance.now() - lastLongPressAtRef.current < LONG_PRESS_MS) return;
    openAgentContextMenu(event, agentId, onOpenMenu);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    openAgentContextMenuFromKeyboard(event, agentId, onOpenMenu);
  };

  return {
    onClick: handleClick,
    onContextMenu: handleContextMenu,
    onKeyDown: handleKeyDown,
    onPointerCancel: () => cancelPendingPress(),
    onPointerDown: handlePointerDown,
    onPointerLeave: (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (pointerIdRef.current === event.pointerId) cancelPendingPress();
    },
    onPointerMove: handlePointerMove,
    onPointerUp: handlePointerUp,
  };
}

function ConversationRow({
  agent,
  active,
  animated = false,
  onOpen,
  onOpenMenu,
}: {
  agent: GrokBotAgent;
  active: boolean;
  animated?: boolean;
  onOpen: () => void;
  onOpenMenu: (menu: GrokBotContextMenuState) => void;
}) {
  const working = agent.isRunning || agent.isComposingMessage;
  const unreadCount = agent.hasUnread ? (agent.unreadCount ?? 0) : 0;
  const preview = conversationPreview(agent);
  const displayTitle = agent.conversationTitle ?? agent.name;
  const slots = useGrokBotSlots();
  const interactions = useConversationRowInteractions({
    agentId: agent.id,
    onOpen,
    onOpenMenu,
  });
  const pinned = agent.isPinned === true;
  const label = [
    agent.isGroup ? `Group ${displayTitle}` : displayTitle,
    pinned ? "Pinned" : null,
    unreadLabel(agent),
    working ? "Working" : null,
  ]
    .filter(Boolean)
    .join(", ");

  const ConversationRowSlot = slots.conversationRow;
  if (ConversationRowSlot) {
    return (
      <ConversationRowSlot
        active={active}
        agent={agent}
        collapsed={false}
        onContextMenu={interactions.onContextMenu}
        onKeyDown={interactions.onKeyDown}
        onOpen={onOpen}
        onOpenMenu={onOpenMenu}
      />
    );
  }

  return (
    <button
      aria-current={active ? "page" : undefined}
      aria-haspopup="menu"
      aria-label={label}
      className={cn(
        "baby-grok-bot-conversation-row baby-grok-bot-agent-row baby-grok-bot-mobile-card rounded-2xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] px-3.5 py-3.5 text-left transition hover:bg-[var(--grok-bot-bg-hover)] active:scale-[0.99] active:bg-[var(--grok-bot-bg-hover)]",
        animated && "baby-grok-bot-agent-row--enter",
      )}
      data-active={active || undefined}
      data-animated={(pinned && animated) || undefined}
      data-chat-kind={agent.isGroup ? "group" : "bot"}
      data-pinned={pinned || undefined}
      data-running={working || undefined}
      data-unread={agent.hasUnread || undefined}
      data-variant="card"
      {...interactions}
      type="button"
    >
      <AgentAvatar
        agent={agent}
        className="baby-grok-bot-agent-row__avatar shrink-0"
        size={46}
        unread={agent.hasUnread}
        working={working}
      />

      <span className="baby-grok-bot-agent-row__body min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="min-w-0 truncate text-[15px] leading-5 font-semibold tracking-[-0.15px] text-[color:var(--cursor-text-primary)]">
              {displayTitle}
            </span>
            {pinned ? (
              <GrokBotIcon
                className="shrink-0 text-[color:var(--cursor-text-tertiary)]"
                name="pin"
                size={12}
              />
            ) : null}
            {agent.title && !agent.isGroup ? (
              <span className="hidden min-[380px]:inline-flex max-w-[110px] truncate rounded-full bg-[var(--grok-bot-bg-tertiary)] px-2 py-0.5 text-[10px] font-medium text-[color:var(--cursor-text-tertiary)]">
                {agent.title}
              </span>
            ) : null}
          </span>
          {agent.isGroup ? (
            <span className="baby-grok-bot-chat-kind-badge shrink-0">
              Group
            </span>
          ) : null}
          <span className="shrink-0 text-[11px] leading-4 text-[color:var(--cursor-text-tertiary)]">
            {formatAgentTime(agent.lastActivityAt)}
          </span>
        </span>

        <span className="mt-1 flex items-end gap-2.5">
          <span className="flex min-w-0 flex-1 items-start gap-1.5 text-[13px] leading-[18px] text-[color:var(--cursor-text-secondary)]">
            {working ? (
              <span
                aria-hidden="true"
                className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[var(--grok-bot-text-success)]"
              />
            ) : null}
            <span className="line-clamp-2 min-w-0">{preview}</span>
          </span>
          {unreadCount > 0 ? (
            <span
              aria-label={`${unreadCount} unread`}
              className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--grok-bot-fill-accent)] px-1.5 text-[11px] leading-none font-semibold text-[color:var(--grok-bot-fill-accent-ink)]"
            >
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          ) : agent.hasUnread ? (
            <span
              aria-label="Unread"
              className="size-2.5 shrink-0 rounded-full bg-[var(--grok-bot-fill-accent)]"
            />
          ) : null}
        </span>
      </span>
    </button>
  );
}

export function MobileChatList({
  agents,
  title,
  viewer,
  onOpenAgent,
  onOpenCreate,
  onOpenCompose,
  onOpenSettings,
  onQuickPrompt,
  onOpenMenu,
  isDark = false,
  onToggleTheme,
  animatedPinned = false,
  activeAgentId,
}: MobileChatListProps) {
  const { connectionState, onRetry } = useSyncStatus();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const pinnedAgents = agents.filter((agent) => agent.isPinned === true);
  const unpinnedAgents = agents.filter((agent) => agent.isPinned !== true);
  const orderedAgents = [...pinnedAgents, ...unpinnedAgents];
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredAgents = normalizedQuery
    ? orderedAgents.filter((agent) =>
        [
          agent.conversationTitle,
          agent.name,
          agent.title,
          agent.description,
          agent.lastEntry?.text,
        ]
          .filter(Boolean)
          .some((value) => value!.toLowerCase().includes(normalizedQuery)),
      )
    : orderedAgents;

  const openCreate = onOpenCreate ?? onOpenCompose;
  const openMenu = onOpenMenu ?? NOOP_MENU;
  const quickTargetAgent =
    pinnedAgents[0] ??
    orderedAgents.find((a) => a.id === activeAgentId) ??
    orderedAgents[0];

  useEffect(() => {
    if (!searchOpen) return;
    const frame = window.requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [searchOpen]);

  const toggleSearch = () => {
    if (searchOpen) {
      setSearchOpen(false);
      setSearchQuery("");
    } else {
      setSearchOpen(true);
    }
  };

  return (
    <div className="baby-grok-bot-mobile-hub relative flex h-full min-h-0 flex-col">
      <header className="baby-grok-bot-mobile-hub__header shrink-0 px-4 pt-3 pb-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[21px] leading-7 font-semibold tracking-[-0.3px] text-[color:var(--cursor-text-primary)]">
              {title}
            </h1>
            <div
              aria-live="polite"
              className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] leading-4"
              role="status"
            >
              <span
                className={cn(
                  "inline-block size-2 shrink-0 rounded-full",
                  connectionState === "online"
                    ? "bg-[var(--grok-bot-text-success)]"
                    : "bg-[var(--grok-bot-text-warning)]",
                )}
              />
              <span className="truncate text-[color:var(--cursor-text-secondary)]">
                {connectionState === "online"
                  ? "Connected to MacBook Air"
                  : connectionState === "reconnecting"
                    ? "Reconnecting to MacBook Air..."
                    : "Offline · Cached history"}
              </span>
              {connectionState !== "online" ? (
                <button
                  className="rounded-full bg-[var(--grok-bot-fill-accent)] px-2.5 py-0.5 text-[11px] font-semibold text-[color:var(--grok-bot-fill-accent-ink)]"
                  onClick={onRetry}
                  type="button"
                >
                  Retry
                </button>
              ) : null}
            </div>
          </div>

          <button
            aria-label={`${viewer.name} profile`}
            className="flex size-11 shrink-0 items-center justify-center rounded-full border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] text-[13px] font-semibold text-[color:var(--cursor-text-primary)] shadow-sm transition hover:bg-[var(--grok-bot-bg-hover)]"
            onClick={onOpenSettings}
            title="Profile & Settings"
            type="button"
          >
            {viewer.initials}
          </button>
        </div>

        {searchOpen ? (
          <div className="mt-3 flex items-center gap-2">
            <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-2xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] px-3.5 text-[color:var(--cursor-text-tertiary)]">
              <GrokBotIcon name="search" size={15} />
              <input
                aria-label="Search bots"
                className="min-w-0 flex-1 bg-transparent text-[14px] text-[color:var(--cursor-text-primary)] outline-none placeholder:text-[color:var(--cursor-text-tertiary)]"
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setSearchOpen(false);
                    setSearchQuery("");
                  }
                }}
                placeholder="Search bots or messages"
                ref={searchInputRef}
                type="search"
                value={searchQuery}
              />
            </label>
            <button
              aria-label="Close search"
              className="flex size-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] text-[color:var(--cursor-text-secondary)]"
              onClick={toggleSearch}
              type="button"
            >
              <GrokBotIcon name="close" size={16} />
            </button>
          </div>
        ) : null}
      </header>

      <div className="baby-grok-bot-mobile-hub__scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-1 pb-28">
        <div aria-label="Chats" className="space-y-2.5" role="list">
          {filteredAgents.map((agent) => (
            <div key={agent.id} role="listitem">
              <ConversationRow
                active={agent.id === activeAgentId}
                agent={agent}
                animated={animatedPinned && agent.isPinned === true}
                onOpen={() => onOpenAgent(agent.id)}
                onOpenMenu={openMenu}
              />
            </div>
          ))}
        </div>

        {filteredAgents.length === 0 ? (
          <p className="px-4 py-10 text-center text-[13px] leading-[18px] text-[color:var(--cursor-text-tertiary)]">
            {normalizedQuery
              ? `No bots match "${searchQuery.trim()}".`
              : "No agents yet."}
          </p>
        ) : null}

        {!searchOpen ? (
          <section
            aria-label="Quick Start"
            className="baby-grok-bot-mobile-quickstart mt-auto pt-5"
          >
            <div className="rounded-2xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-card)] p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[12px] font-semibold tracking-wide text-[color:var(--cursor-text-secondary)] uppercase">
                  Quick Start
                </h2>
                {quickTargetAgent ? (
                  <span className="text-[11px] text-[color:var(--cursor-text-tertiary)]">
                    with {quickTargetAgent.name}
                  </span>
                ) : null}
              </div>

              {quickTargetAgent && onQuickPrompt ? (
                <div className="mt-2.5 flex flex-col gap-2">
                  {HOME_QUICK_STARTERS.map((prompt) => (
                    <button
                      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] px-3.5 py-2.5 text-left text-[13px] font-medium text-[color:var(--cursor-text-primary)] transition hover:bg-[var(--grok-bot-bg-hover)] active:scale-[0.99]"
                      key={prompt}
                      onClick={() => onQuickPrompt(quickTargetAgent.id, prompt)}
                      type="button"
                    >
                      <span className="min-w-0 flex-1 truncate">{prompt}</span>
                      <GrokBotIcon
                        className="shrink-0 text-[color:var(--cursor-text-tertiary)]"
                        name="arrow-right-up"
                        size={14}
                      />
                    </button>
                  ))}
                </div>
              ) : null}

              <button
                className="mt-2.5 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--grok-bot-border-default)] px-3.5 py-2.5 text-[13px] font-medium text-[color:var(--cursor-text-secondary)] transition hover:bg-[var(--grok-bot-bg-hover)] hover:text-[color:var(--cursor-text-primary)]"
                onClick={openCreate}
                type="button"
              >
                <GrokBotIcon name="plus" size={15} />
                <span>Create a new bot</span>
              </button>
            </div>
          </section>
        ) : null}
      </div>

      <nav
        aria-label="Mobile navigation"
        className="baby-grok-bot-mobile-dock pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center px-4 pb-3"
      >
        <div className="baby-grok-bot-mobile-dock__pill pointer-events-auto flex w-full max-w-sm items-center justify-between gap-1.5 rounded-full border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-raised-fill)] p-1.5 shadow-xl backdrop-blur-2xl">
          <button
            aria-label="Search"
            aria-pressed={searchOpen}
            className="flex h-11 min-w-11 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-[12px] font-medium text-[color:var(--cursor-text-secondary)] transition hover:bg-[var(--grok-bot-bg-hover)] hover:text-[color:var(--cursor-text-primary)] aria-pressed:bg-[var(--grok-bot-bg-active)] aria-pressed:text-[color:var(--cursor-text-primary)]"
            onClick={toggleSearch}
            type="button"
          >
            <GrokBotIcon name="search" size={16} />
            <span className="hidden min-[380px]:inline">Search</span>
          </button>

          <button
            aria-label="New"
            className="flex h-11 min-w-11 flex-[1.2] items-center justify-center gap-1.5 rounded-full bg-[var(--grok-bot-fill-accent)] px-4 text-[13px] font-semibold text-[color:var(--grok-bot-fill-accent-ink)] shadow-sm transition hover:opacity-90"
            onClick={openCreate}
            type="button"
          >
            <GrokBotIcon name="plus" size={16} />
            <span>New</span>
          </button>

          {onToggleTheme ? (
            <button
              aria-label={
                isDark ? "Switch to light theme" : "Switch to dark theme"
              }
              className="flex h-11 min-w-11 items-center justify-center rounded-full px-3 text-[color:var(--cursor-text-secondary)] transition hover:bg-[var(--grok-bot-bg-hover)] hover:text-[color:var(--cursor-text-primary)]"
              onClick={onToggleTheme}
              title={isDark ? "Switch to light theme" : "Switch to dark theme"}
              type="button"
            >
              <GrokBotIcon name={isDark ? "sun" : "moon"} size={17} />
            </button>
          ) : null}

          <button
            aria-label="Settings"
            className="flex h-11 min-w-11 items-center justify-center rounded-full px-3 text-[color:var(--cursor-text-secondary)] transition hover:bg-[var(--grok-bot-bg-hover)] hover:text-[color:var(--cursor-text-primary)]"
            onClick={onOpenSettings}
            title="Settings"
            type="button"
          >
            <GrokBotIcon name="gear" size={17} />
          </button>
        </div>
      </nav>
    </div>
  );
}
