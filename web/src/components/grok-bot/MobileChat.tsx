import { useCallback, useState } from "react";
import type {
  GrokBotAgent,
  GrokBotTranscriptEntry,
} from "../../lib/grok-bot/types";
import {
  useGrokBotActions,
  useGrokBotSlots,
  useGrokBotStore,
} from "../../lib/grok-bot/store";
import { useSyncStatus } from "../../lib/grok-bot/syncStatus";
import { useBrowserSpeech } from "../../lib/voice/browserSpeechEngine";
import { AgentAvatar, GrokBotIcon } from "./AgentAvatar";
import { GrokBotTranscript } from "./GrokBotTranscript";
import { MobileComposer } from "./MobileComposer";

export interface MobileChatProps {
  agent: GrokBotAgent;
  agents: GrokBotAgent[];
  entries: GrokBotTranscriptEntry[];
  onBack: () => void;
  prefillText?: { id: number; text: string } | null;
  onConsumePrefill?: () => void;
}

export function MobileChat({
  agent,
  agents,
  entries,
  onBack,
  prefillText,
  onConsumePrefill,
}: MobileChatProps) {
  const state = useGrokBotStore();
  const actions = useGrokBotActions();
  const slots = useGrokBotSlots();
  const { connectionState, onRetry } = useSyncStatus();
  const { playback } = useBrowserSpeech();
  const [localPrefill, setLocalPrefill] = useState<{ id: number; text: string } | null>(null);

  const isSpeaking =
    playback.status === "speaking" && playback.speakingAgentId === agent.id;
  const ChatHeaderSlot = slots.chatHeader;
  const ComposerSlot = slots.composer;
  const displayTitle = agent.conversationTitle ?? agent.name;
  const activePrefill = prefillText ?? localPrefill;
  const handleConsumePrefill = useCallback(() => {
    if (prefillText) {
      onConsumePrefill?.();
    } else {
      setLocalPrefill(null);
    }
  }, [onConsumePrefill, prefillText]);

  const emptyHero = (
    <div
      className="mx-auto flex w-full max-w-sm flex-col items-center px-3 py-6 text-center"
      data-mobile-empty-hero=""
    >
      <AgentAvatar
        agent={agent}
        size={64}
        working={agent.isRunning || agent.isComposingMessage}
      />
      <h2 className="mt-3.5 text-[18px] font-semibold tracking-tight text-[color:var(--cursor-text-primary)]">
        {displayTitle}
      </h2>
      <p className="mt-1 max-w-xs text-[13px] leading-[18px] text-[color:var(--cursor-text-secondary)]">
        {agent.description || agent.title || "Ready whenever you are. Type a message below to start."}
      </p>
    </div>
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 z-10 h-12 bg-gradient-to-b from-[var(--cursor-bg-editor)] to-transparent"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-16 bg-gradient-to-t from-[var(--cursor-bg-editor)] to-transparent"
      />

      {ChatHeaderSlot ? (
        <ChatHeaderSlot
          agent={agent}
          content={state.content}
          onBack={onBack}
          surface="mobile"
        />
      ) : (
        <header className="absolute inset-x-3 top-0 z-20 flex h-12 items-center justify-between gap-2">
          <button
            aria-label="Back to chats"
            className="flex size-11 shrink-0 items-center justify-center rounded-full border-[0.5px] border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] text-[color:var(--cursor-text-secondary)] shadow-sm backdrop-blur-xl hover:text-[color:var(--cursor-text-primary)]"
            onClick={onBack}
            type="button"
          >
            <GrokBotIcon name="chevron-left" size={18} />
          </button>

          <div className="baby-grok-bot-agent-title-pill flex h-9 min-w-0 items-center gap-2 rounded-full border-[0.5px] border-[var(--grok-bot-border-default)] pr-3 pl-1.5 shadow-sm backdrop-blur-xl">
            <AgentAvatar
              agent={agent}
              avatarState={isSpeaking ? "speaking" : undefined}
              size={24}
              unread={false}
              working={agent.isRunning || agent.isComposingMessage}
            />
            <span
              className="min-w-0 truncate text-[13px] leading-4 font-medium tracking-[-0.15px] text-[color:var(--cursor-text-primary)]"
              title={agent.status?.label}
            >
              {displayTitle}
            </span>
          </div>

          {agent.isGroup ? (
            <span aria-hidden="true" className="size-11 shrink-0" />
          ) : (
            <button
              aria-label={`Open ${agent.name}'s settings`}
              aria-pressed={state.isSettingsOpen}
              className="flex size-11 shrink-0 items-center justify-center rounded-full border-[0.5px] border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] text-[color:var(--cursor-text-secondary)] shadow-sm backdrop-blur-xl hover:text-[color:var(--cursor-text-primary)] aria-pressed:bg-[var(--grok-bot-bg-active)] aria-pressed:text-[color:var(--cursor-text-primary)]"
              onClick={() => actions.openSettings(agent.botId ?? agent.id)}
              type="button"
            >
              <GrokBotIcon name="gear" size={17} />
            </button>
          )}
        </header>
      )}

      {connectionState !== "online" ? (
        <div
          aria-live="polite"
          className="baby-grok-bot-mobile-status-strip mx-4 mb-1 flex shrink-0 items-center justify-between gap-2 rounded-xl border border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] px-3 py-2 text-[12px]"
          role="status"
        >
          <span className="min-w-0 truncate text-[color:var(--cursor-text-secondary)]">
            {connectionState === "reconnecting"
              ? "Reconnecting to MacBook Air..."
              : "Offline · Showing cached history"}
          </span>
          <button
            className="shrink-0 rounded-full bg-[var(--grok-bot-fill-accent)] px-2.5 py-1 text-[11px] font-semibold text-[color:var(--grok-bot-fill-accent-ink)]"
            onClick={onRetry}
            type="button"
          >
            Retry
          </button>
        </div>
      ) : null}

      <GrokBotTranscript
        className="px-4 pt-14 pb-24"
        composingBeat={agent.composingBeat}
        emptyState={emptyHero}
        entries={entries}
        isAgentComposing={agent.isComposingMessage}
      />

      {ComposerSlot ? (
        <ComposerSlot agent={agent} surface="mobile">
          <MobileComposer
            agentId={agent.id}
            agentName={agent.name}
            agents={agents}
            isGroupChat={agent.isGroup}
            onConsumePrefill={handleConsumePrefill}
            prefillText={activePrefill}
          />
        </ComposerSlot>
      ) : (
        <MobileComposer
          agentId={agent.id}
          agentName={agent.name}
          agents={agents}
          isGroupChat={agent.isGroup}
          onConsumePrefill={handleConsumePrefill}
          prefillText={activePrefill}
        />
      )}
    </div>
  );
}
