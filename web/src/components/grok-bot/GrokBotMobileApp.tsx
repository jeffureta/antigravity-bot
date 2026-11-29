import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { FEATURES } from "../../config/featureFlags";
import { BabyGrokBot } from "../BabyGrokBot";
import { useGrokBotActions, useGrokBotStore } from "../../lib/grok-bot/store";
import { isDarkTheme, useResolvedBabyGrokBotTheme } from "../../lib/theme";
import { resolveMobileViewportState, type MobileViewportState } from "../../lib/grok-bot/mobileViewport";
import { AgentSettingsPanel } from "./AgentSettingsPanel";
import { ContextMenu } from "./ContextMenu";
import { CreateConversationSheet } from "./CreateConversationSheet";
import { CreateGroupDialog } from "./CreateGroupDialog";
import { GrokBotIcon } from "./AgentAvatar";
import { GrokBotScreenOverlay } from "./GrokBotScreenOverlay";
import { MobileChat } from "./MobileChat";
import { MobileChatList } from "./MobileChatList";

type MobileScreen = "list" | "chat";

type MobileViewportStyle = CSSProperties & {
  "--grok-bot-mobile-viewport-height"?: string;
  "--grok-bot-mobile-viewport-top"?: string;
};

function useMobileViewport(): MobileViewportState {
  const [state, setState] = useState<MobileViewportState>(() => {
    if (typeof window === "undefined") {
      return { isKeyboardOpen: false, viewportHeightPx: null, offsetTopPx: 0 };
    }

    return resolveMobileViewportState({
      windowInnerHeight: window.innerHeight,
      visualViewport: window.visualViewport
        ? {
            height: window.visualViewport.height,
            offsetTop: window.visualViewport.offsetTop,
          }
        : null,
    });
  });

  useEffect(() => {
    if (typeof window === "undefined") return;

    let frame = 0;
    const sync = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        setState(
          resolveMobileViewportState({
            windowInnerHeight: window.innerHeight,
            visualViewport: window.visualViewport
              ? {
                  height: window.visualViewport.height,
                  offsetTop: window.visualViewport.offsetTop,
                }
              : null,
          }),
        );
      });
    };

    sync();
    window.visualViewport?.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", sync);

    return () => {
      window.cancelAnimationFrame(frame);
      window.visualViewport?.removeEventListener("resize", sync);
      window.visualViewport?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", sync);
    };
  }, []);

  return state;
}

export interface GrokBotMobileAppProps {
  className?: string;
  initialScreen?: MobileScreen;
}

const cn = (...values: Array<string | false | null | undefined>) =>
  values.filter(Boolean).join(" ");

export function GrokBotMobileApp({
  className,
  initialScreen = "list",
}: GrokBotMobileAppProps) {
  const state = useGrokBotStore();
  const actions = useGrokBotActions();
  const resolvedTheme = useResolvedBabyGrokBotTheme(state.theme);
  const [screen, setScreen] = useState<MobileScreen>(initialScreen);
  const [isCreateMenuOpen, setIsCreateMenuOpen] = useState(false);
  const [pendingPrefill, setPendingPrefill] = useState<{
    id: number;
    agentId: string;
    text: string;
  } | null>(null);

  const visibleAgents = state.agents.filter(
    (agent) => !state.hiddenAgentIds.has(agent.id),
  );
  const activeAgent =
    visibleAgents.find((agent) => agent.id === state.activeAgentId) ??
    visibleAgents[0];
  const activeEntries = activeAgent
    ? (state.transcripts[activeAgent.id] ?? [])
    : [];
  const composeMatches = state.botProfiles.filter((agent) => {
    const query = state.composeQuery.trim().toLowerCase();
    return (
      !query ||
      [agent.name, agent.title, agent.description]
        .filter(Boolean)
        .some((value) => value!.toLowerCase().includes(query))
    );
  });

  const openAgent = (agentId: string) => {
    setIsCreateMenuOpen(false);
    actions.openAgent(agentId);
    setScreen("chat");
  };

  const consumePendingPrefill = useCallback(() => {
    setPendingPrefill(null);
  }, []);

  const backToList = () => {
    setIsCreateMenuOpen(false);
    actions.closeScreen();
    setScreen("list");
  };

  const openCreateMenu = () => {
    setScreen("list");
    setIsCreateMenuOpen(true);
  };

  const openNewChat = () => {
    setIsCreateMenuOpen(false);
    setScreen("list");
    actions.openCompose("chat");
  };

  const openNewBot = () => {
    setIsCreateMenuOpen(false);
    setScreen("list");
    actions.openCompose("bot");
  };

  const openNewGroup = () => {
    setIsCreateMenuOpen(false);
    setScreen("list");
    actions.openCreateGroup();
  };

  const handleGroupCreated = () => {
    setIsCreateMenuOpen(false);
    setScreen("chat");
  };

  const submitCompose = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state.composeMode === "bot") {
      const name = state.composeQuery.trim();
      if (!name) return;
      actions.createAgent(name);
      setScreen("chat");
      return;
    }
    const bot = composeMatches[0];
    if (!bot) return;
    actions.createConversation(bot.botId ?? bot.id);
    setScreen("chat");
  };

  useEffect(() => {
    if (!state.isSettingsOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        actions.closeSettings();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [state.isSettingsOpen, actions]);

  const viewport = useMobileViewport();
  const viewportStyle: MobileViewportStyle = viewport.isKeyboardOpen && viewport.viewportHeightPx !== null
    ? {
        "--grok-bot-mobile-viewport-height": `${viewport.viewportHeightPx}px`,
        "--grok-bot-mobile-viewport-top": `${viewport.offsetTopPx}px`,
      }
    : {};

  return (
    <div
      className={cn(
        "baby-grok-bot-mobile-root fixed inset-0 z-50 overflow-hidden bg-[var(--grok-bot-bg-editor)]",
        viewport.isKeyboardOpen && "baby-grok-bot-mobile-root--keyboard-open",
        className,
      )}
      data-grok-bot-mobile-app=""
      data-keyboard-open={viewport.isKeyboardOpen ? "true" : "false"}
      data-mobile-screen={screen}
      style={viewportStyle}
    >
      <BabyGrokBot
        agentName={activeAgent?.name ?? state.content.appName}
        className="absolute inset-0 h-full min-h-0 w-full"
        theme={state.theme}
        inert={false}
      >
        <div className="baby-grok-bot-mobile-surface relative h-full min-h-0 w-full overflow-hidden">
          <div className="baby-grok-bot-mobile-screen h-full min-h-0">
            {screen === "list" ? (
              <div className="baby-grok-bot-mobile-list-screen h-full min-h-0">
                <MobileChatList
                  activeAgentId={activeAgent?.id}
                  agents={visibleAgents}
                  animatedPinned={state.recentlyRevealedIds.size > 0}
                  onOpenAgent={openAgent}
                  isDark={isDarkTheme(resolvedTheme)}
                  onOpenCreate={openCreateMenu}
                  onOpenMenu={actions.openContextMenu}
                  onOpenSettings={() =>
                    actions.openSettings(activeAgent?.botId ?? activeAgent?.id)
                  }
                  onToggleTheme={() =>
                    actions.setTheme(
                      isDarkTheme(resolvedTheme)
                        ? "cursor-light"
                        : "antigravity-onyx",
                    )
                  }
                  title={state.content.appName}
                  viewer={state.content.viewer}
                />
              </div>
            ) : activeAgent ? (
              <div className="baby-grok-bot-mobile-chat-screen h-full min-h-0">
                <MobileChat
                  agent={activeAgent}
                  agents={state.botProfiles}
                  entries={activeEntries}
                  onBack={backToList}
                  onConsumePrefill={consumePendingPrefill}
                  prefillText={
                    pendingPrefill && pendingPrefill.agentId === activeAgent.id
                      ? { id: pendingPrefill.id, text: pendingPrefill.text }
                      : null
                  }
                />
              </div>
            ) : null}
          </div>

          {state.isComposingNew && screen === "list" ? (
            <form
              className="baby-grok-bot-mobile-new-agent absolute inset-0 z-30 flex flex-col bg-[color:var(--grok-bot-bg-editor)]/95 px-5 pt-16 backdrop-blur-xl"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  actions.closeCompose();
                }
              }}
              onSubmit={submitCompose}
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-[18px] leading-6 font-medium tracking-[-0.25px]">
                    {state.composeMode === "bot" ? "New bot" : "Private chat"}
                  </h2>
                  <p className="mt-1 text-[13px] leading-[18px] text-[color:var(--cursor-text-tertiary)]">
                    {state.composeMode === "bot"
                      ? "Create a reusable bot profile and its first private chat."
                      : "Choose a bot. It has one private chat entry."}
                  </p>
                </div>
                <button
                  aria-label="Close new conversation"
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--grok-bot-bg-tertiary)] text-[18px] leading-none text-[color:var(--cursor-text-secondary)]"
                  onClick={() => actions.closeCompose()}
                  type="button"
                >
                  <GrokBotIcon name="close" size={14} />
                </button>
              </div>

              <input
                autoFocus
                className="mt-5 h-11 w-full rounded-2xl border-[0.5px] border-[var(--grok-bot-border-default)] bg-[var(--cursor-bg-elevated)] px-4 text-[15px] outline-none placeholder:text-[color:var(--cursor-text-tertiary)] focus:border-[color:color-mix(in_srgb,var(--grok-bot-current-agent-accent)_55%,transparent)]"
                onChange={(event) =>
                  actions.setComposeQuery(event.target.value)
                }
                placeholder={
                  state.composeMode === "bot" ? "Bot name" : "Search bots"
                }
                value={state.composeQuery}
              />

              {state.composeMode === "chat" ? (
                <div className="mt-3 min-h-0 flex-1 space-y-1 overflow-y-auto pb-4">
                  {composeMatches.map((bot) => (
                    <button
                      className="flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left hover:bg-[var(--grok-bot-bg-hover)]"
                      key={bot.id}
                      onClick={() => {
                        actions.createConversation(bot.botId ?? bot.id);
                        setScreen("chat");
                      }}
                      type="button"
                    >
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--grok-bot-current-agent-tint)] text-[12px] font-medium text-[var(--grok-bot-current-agent-accent)]">
                        {bot.name.slice(0, 1)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] leading-5">
                          {bot.name}
                        </span>
                        <span className="block truncate text-[12px] leading-4 text-[color:var(--cursor-text-tertiary)]">
                          {bot.title ?? "Open private chat"}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}

              <button
                className="mt-3 h-11 shrink-0 rounded-full bg-[var(--grok-bot-fill-emphasis)] text-[14px] font-medium text-[var(--grok-bot-bubble-user-ink)] disabled:opacity-40"
                disabled={
                  state.composeMode === "bot"
                    ? !state.composeQuery.trim()
                    : composeMatches.length === 0
                }
                type="submit"
              >
                {state.composeMode === "bot" ? "Create bot" : "Open chat"}
              </button>
              {state.composeMode === "chat" ? (
                <button
                  className="mt-2 h-10 shrink-0 text-[13px] font-medium text-[color:var(--cursor-text-secondary)]"
                  onClick={() => actions.setComposeMode("bot")}
                  type="button"
                >
                  Create a new bot instead
                </button>
              ) : null}
            </form>
          ) : null}

          <CreateConversationSheet
            onCreateChat={openNewChat}
            onCreateBot={openNewBot}
            onCreateGroup={openNewGroup}
            onClose={() => setIsCreateMenuOpen(false)}
            open={isCreateMenuOpen && screen === "list"}
          />
          {FEATURES.groupChats ? (
            <CreateGroupDialog
              onCreated={handleGroupCreated}
              presentation="sheet"
            />
          ) : null}
          {state.isSettingsOpen ? (
            <div
              aria-label="Bot Settings"
              aria-modal="true"
              className="baby-grok-bot-mobile-settings-dialog absolute inset-0 z-40 flex flex-col bg-[var(--grok-bot-bg-editor)]"
              role="dialog"
              onTouchStart={(e) => {
                const touch = e.touches[0];
                if (touch && touch.clientX <= 40) {
                  (e.currentTarget as any)._swipeStartX = touch.clientX;
                  (e.currentTarget as any)._swipeStartY = touch.clientY;
                } else {
                  (e.currentTarget as any)._swipeStartX = null;
                }
              }}
              onTouchEnd={(e) => {
                const startX = (e.currentTarget as any)._swipeStartX;
                const startY = (e.currentTarget as any)._swipeStartY;
                if (typeof startX === "number" && typeof startY === "number") {
                  const touch = e.changedTouches[0];
                  if (touch) {
                    const dx = touch.clientX - startX;
                    const dy = Math.abs(touch.clientY - startY);
                    if (dx >= 60 && dy <= 40) {
                      actions.closeSettings();
                    }
                  }
                }
              }}
            >
              <header className="baby-grok-bot-mobile-settings-header relative flex shrink-0 items-center justify-between border-b border-[var(--grok-bot-border-default)] px-4">
                <button
                  aria-label="Back to main menu"
                  className="flex h-11 items-center gap-1.5 rounded-full pr-3 pl-1 text-[14px] font-semibold text-[color:var(--cursor-text-secondary)] transition hover:text-[color:var(--cursor-text-primary)]"
                  onClick={() => actions.closeSettings()}
                  type="button"
                >
                  <GrokBotIcon name="chevron-left" size={20} />
                  <span>Back</span>
                </button>

                <h2 className="pointer-events-none absolute inset-x-0 text-center text-[15px] font-semibold text-[color:var(--cursor-text-primary)]">
                  Bot Settings
                </h2>

                <button
                  aria-label="Done"
                  className="flex h-11 items-center justify-center rounded-full px-3 text-[14px] font-semibold text-[color:var(--grok-bot-fill-accent-ink)]"
                  onClick={() => actions.closeSettings()}
                  type="button"
                >
                  Done
                </button>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                <AgentSettingsPanel agentId={state.settingsAgentId ?? activeAgent?.id} />
              </div>
            </div>
          ) : null}
          {FEATURES.computerPane ? <GrokBotScreenOverlay /> : null}
          <ContextMenu />
        </div>
      </BabyGrokBot>
    </div>
  );
}
