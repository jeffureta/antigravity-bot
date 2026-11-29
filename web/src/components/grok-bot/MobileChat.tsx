import type {
  GrokBotAgent,
  GrokBotTranscriptEntry,
} from "../../lib/grok-bot/types";
import {
  useGrokBotActions,
  useGrokBotSlots,
  useGrokBotStore,
} from "../../lib/grok-bot/store";
import { useBrowserSpeech } from "../../lib/voice/browserSpeechEngine";
import { AgentAvatar, GrokBotIcon } from "./AgentAvatar";
import { GrokBotTranscript } from "./GrokBotTranscript";
import { MobileComposer } from "./MobileComposer";

export interface MobileChatProps {
  agent: GrokBotAgent;
  agents: GrokBotAgent[];
  entries: GrokBotTranscriptEntry[];
  onBack: () => void;
}

export function MobileChat({
  agent,
  agents,
  entries,
  onBack,
}: MobileChatProps) {
  const state = useGrokBotStore();
  const actions = useGrokBotActions();
  const slots = useGrokBotSlots();
  const { playback } = useBrowserSpeech();
  const isSpeaking =
    playback.status === "speaking" && playback.speakingAgentId === agent.id;
  const ChatHeaderSlot = slots.chatHeader;
  const ComposerSlot = slots.composer;
  const displayTitle = agent.conversationTitle ?? agent.name;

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
            className="flex size-8 shrink-0 items-center justify-center rounded-full border-[0.5px] border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] text-[color:var(--cursor-text-secondary)] shadow-sm backdrop-blur-xl hover:text-[color:var(--cursor-text-primary)]"
            onClick={onBack}
            type="button"
          >
            <GrokBotIcon name="chevron-left" size={16} />
          </button>

          <div className="baby-grok-bot-agent-title-pill flex h-8 min-w-0 items-center gap-2 rounded-full border-[0.5px] border-[var(--grok-bot-border-default)] pr-3 pl-1 shadow-sm backdrop-blur-xl">
            <AgentAvatar
              agent={agent}
              avatarState={isSpeaking ? "speaking" : undefined}
              size={22}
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
            <span aria-hidden="true" className="size-8 shrink-0" />
          ) : (
            <button
              aria-label={`Open ${agent.name}'s settings`}
              aria-pressed={state.isSettingsOpen}
              className="flex size-10 shrink-0 items-center justify-center rounded-full border-[0.5px] border-[var(--grok-bot-border-default)] bg-[var(--grok-bot-bg-elevated)] text-[color:var(--cursor-text-secondary)] shadow-sm backdrop-blur-xl hover:text-[color:var(--cursor-text-primary)] aria-pressed:bg-[var(--grok-bot-bg-active)] aria-pressed:text-[color:var(--cursor-text-primary)]"
              onClick={() => actions.openSettings(agent.botId ?? agent.id)}
              type="button"
            >
              <GrokBotIcon name="gear" size={16} />
            </button>
          )}
        </header>
      )}

      <GrokBotTranscript
        className="px-4 pt-14 pb-24"
        composingBeat={agent.composingBeat}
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
          />
        </ComposerSlot>
      ) : (
        <MobileComposer
          agentId={agent.id}
          agentName={agent.name}
          agents={agents}
          isGroupChat={agent.isGroup}
        />
      )}
    </div>
  );
}
