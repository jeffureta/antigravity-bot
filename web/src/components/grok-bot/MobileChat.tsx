import type {
  GrokBotAgent,
  GrokBotTranscriptEntry,
} from "../../lib/grok-bot/types";
import {
  useGrokBotActions,
  useGrokBotSlots,
  useGrokBotStore,
} from "../../lib/grok-bot/store";
import { AgentAvatar } from "./AgentAvatar";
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
            <svg
              aria-hidden="true"
              fill="none"
              height="15"
              viewBox="0 0 16 16"
              width="15"
            >
              <path
                d="m9.75 3.25-4.5 4.75 4.5 4.75"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.5"
              />
            </svg>
          </button>

          <div className="baby-grok-bot-agent-title-pill flex h-8 min-w-0 items-center gap-2 rounded-full border-[0.5px] border-[var(--grok-bot-border-default)] pr-3 pl-1 shadow-sm backdrop-blur-xl">
            <AgentAvatar
              agent={agent}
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
              <svg
                aria-hidden="true"
                fill="none"
                height="15"
                viewBox="0 0 16 16"
                width="15"
              >
                <path
                  d="M6.8 2.2h2.4l.4 1.5c.3.1.6.2.9.4l1.3-.8 1.7 1.7-.8 1.3c.2.3.3.6.4.9l1.5.4v2.4l-1.5.4c-.1.3-.2.6-.4.9l.8 1.3-1.7 1.7-1.3-.8c-.3.2-.6.3-.9.4l-.4 1.5H6.8l-.4-1.5c-.3-.1-.6-.2-.9-.4l-1.3.8-1.7-1.7.8-1.3c-.2-.3-.3-.6-.4-.9l-1.5-.4V6.8l1.5-.4c.1-.3.2-.6.4-.9l-.8-1.3 1.7-1.7 1.3.8c.3-.2.6-.3.9-.4l.4-1.5Z"
                  stroke="currentColor"
                  strokeLinejoin="round"
                  strokeWidth="1.2"
                />
                <circle cx="8" cy="8" r="2" stroke="currentColor" strokeWidth="1.2" />
              </svg>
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
