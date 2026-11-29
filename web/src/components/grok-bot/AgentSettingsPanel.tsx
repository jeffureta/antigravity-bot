import { useEffect, useState } from "react";
import type { ModelOption, PermissionPolicy } from "../../../../shared/types";
import { FEATURES } from "../../config/featureFlags";
import { antigravityApi } from "../../lib/api/antigravityClient";
import { useGrokBotStore } from "../../lib/grok-bot/store";
import type {
  AgentSetting,
  AgentToolConfig,
  GrokBotAgent,
  GrokBotAvatarShape,
} from "../../lib/grok-bot/types";
import { ANTIGRAVITY_THEMES } from "../../lib/theme";
import {
  browserSpeechEngine,
  useBrowserSpeech,
} from "../../lib/voice/browserSpeechEngine";
import { PRODUCT_AVATAR_SHAPES } from "../../lib/grok-bot/avatarShapes";
import { AgentAvatar, GrokBotIcon } from "./AgentAvatar";
import { GroupMembersEditor } from "./GroupMembersEditor";
import { getAvatarShapeData, resolveAvatarShape } from "./avatarShapeData";

const cn = (...values: Array<string | false | null | undefined>) =>
  values.filter(Boolean).join(" ");

function permissionLabel(tool: AgentToolConfig) {
  switch (tool.permission) {
    case "allow":
      return "Always allow";
    case "deny":
      return "Blocked";
    default:
      return "Ask first";
  }
}

function Toggle({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      aria-checked={checked}
      aria-label={label}
      className="baby-grok-bot-settings-toggle"
      data-checked={checked || undefined}
      onClick={() => onChange(!checked)}
      role="switch"
      type="button"
    >
      <span className="baby-grok-bot-settings-toggle__thumb" />
    </button>
  );
}

function Section({
  children,
  description,
  title,
}: {
  children: React.ReactNode;
  description?: string;
  title: string;
}) {
  return (
    <section className="baby-grok-bot-settings-section">
      <div className="baby-grok-bot-settings-section__header">
        <h3>{title}</h3>
        {description ? <p>{description}</p> : null}
      </div>
      <div className="baby-grok-bot-settings-section__body">{children}</div>
    </section>
  );
}

function NotificationRow({
  setting,
  onToggle,
}: {
  setting: AgentSetting | null;
  onToggle: (enabled: boolean) => void;
}) {
  if (!setting) {
    return (
      <p className="baby-grok-bot-settings-empty">
        No notification setting is available.
      </p>
    );
  }

  return (
    <div className="baby-grok-bot-settings-row">
      <span className="min-w-0 flex-1">
        <span className="baby-grok-bot-settings-row__title">
          {setting.label}
        </span>
        {setting.description ? (
          <span className="baby-grok-bot-settings-row__description">
            {setting.description}
          </span>
        ) : null}
      </span>
      <Toggle
        checked={setting.isEnabled}
        label={setting.label}
        onChange={onToggle}
      />
    </div>
  );
}

export interface AgentSettingsPanelProps {
  agentId?: string;
  className?: string;
  onOpenComputer?: () => void;
}

export function AgentSettingsPanel({
  agentId,
  className,
  onOpenComputer,
}: AgentSettingsPanelProps) {
  const { state, actions } = useGrokBotStore();
  const {
    supported: voiceSupported,
    voices: browserVoices,
    settings: voiceSettings,
    playback: voicePlayback,
  } = useBrowserSpeech();
  const activeConversation = state.agents.find(
    (candidate) => candidate.id === state.activeAgentId,
  );
  const agent =
    state.botProfiles.find(
      (candidate) => candidate.id === (agentId ?? state.settingsAgentId),
    ) ??
    state.agents.find(
      (candidate) => candidate.id === (agentId ?? state.settingsAgentId),
    ) ??
    state.botProfiles.find(
      (candidate) =>
        candidate.id === (activeConversation?.botId ?? activeConversation?.id),
    ) ??
    state.botProfiles[0] ??
    null;
  const [draft, setDraft] = useState<
    Pick<GrokBotAgent, "name" | "title" | "description">
  >({
    name: agent?.name ?? "",
    title: agent?.title ?? "",
    description: agent?.description ?? "",
  });
  const [saved, setSaved] = useState(false);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [agyDraft, setAgyDraft] = useState({
    systemPrompt: agent?.antigravity?.systemPrompt ?? "",
    modelId: agent?.antigravity?.modelId ?? "",
    permissionPolicy: (agent?.antigravity?.permissionPolicy ?? "ask") as PermissionPolicy,
    workspacePath: agent?.antigravity?.workspacePath ?? "",
    sandboxEnabled: agent?.antigravity?.sandboxEnabled ?? true,
    isolatedMode: agent?.antigravity?.isolatedMode ?? false,
  });
  const [agySaving, setAgySaving] = useState(false);

  useEffect(() => {
    void antigravityApi
      .getModels()
      .then((res) => setModels(res.models))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setDraft({
      name: agent?.name ?? "",
      title: agent?.title ?? "",
      description: agent?.description ?? "",
    });
    setAgyDraft({
      systemPrompt: agent?.antigravity?.systemPrompt ?? "",
      modelId: agent?.antigravity?.modelId ?? "",
      permissionPolicy: (agent?.antigravity?.permissionPolicy ?? "ask") as PermissionPolicy,
      workspacePath: agent?.antigravity?.workspacePath ?? "",
      sandboxEnabled: agent?.antigravity?.sandboxEnabled ?? true,
      isolatedMode: agent?.antigravity?.isolatedMode ?? false,
    });
    setSaved(false);
  }, [
    agent?.id,
    agent?.name,
    agent?.title,
    agent?.description,
    agent?.antigravity?.systemPrompt,
    agent?.antigravity?.modelId,
    agent?.antigravity?.permissionPolicy,
    agent?.antigravity?.workspacePath,
    agent?.antigravity?.sandboxEnabled,
    agent?.antigravity?.isolatedMode,
  ]);

  if (!agent) {
    return (
      <div className={cn("baby-grok-bot-settings-panel", className)}>
        <p className="baby-grok-bot-settings-empty">No agent selected.</p>
      </div>
    );
  }

  const tools = agent.tools ?? state.content.tools ?? [];
  const computers = state.content.computers ?? [];
  const notification =
    agent.settings?.find((setting) =>
      `${setting.id} ${setting.label}`.toLowerCase().includes("notif"),
    ) ?? null;
  const nameChanged = draft.name.trim() !== agent.name;
  const titleChanged = (draft.title ?? "") !== (agent.title ?? "");
  const descriptionChanged =
    (draft.description ?? "") !== (agent.description ?? "");
  const profileChanged = nameChanged || titleChanged || descriptionChanged;
  const avatarShape = resolveAvatarShape(agent.avatarModel?.shape ?? "blob");
  const groupCandidates = state.botProfiles;

  const saveProfile = () => {
    if (!draft.name.trim()) return;
    actions.updateAgentProfile(agent.id, {
      name: draft.name,
      title: draft.title,
      description: draft.description,
    });
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1600);
  };

  return (
    <div
      className={cn("baby-grok-bot-settings-panel", className)}
      data-agent-id={agent.id}
    >
      <div className="baby-grok-bot-settings-identity">
        <AgentAvatar agent={agent} size={44} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold leading-5">
            {agent.name}
          </span>
          <span className="block truncate text-[11px] leading-4 text-[var(--cursor-text-tertiary)]">
            {agent.isGroup
              ? `${agent.memberIds.length} members`
              : (agent.title ?? "Agent profile")}
          </span>
        </span>
        {agent.isGroup ? (
          <span className="baby-grok-bot-settings-kind">Group</span>
        ) : null}
      </div>

      <Section
        title="Profile"
        description="Name and identity shown across chats and messages."
      >
        <label className="baby-grok-bot-settings-field">
          <span>Avatar shape</span>
          <select
            aria-label="Avatar shape"
            onChange={(event) =>
              actions.updateAgentProfile(agent.id, {
                avatarModel: {
                  ...agent.avatarModel,
                  shape: event.target.value as GrokBotAvatarShape,
                },
              })
            }
            value={avatarShape}
          >
            {PRODUCT_AVATAR_SHAPES.map((shape) => (
              <option key={shape} value={shape}>
                {getAvatarShapeData(shape).label}
              </option>
            ))}
          </select>
        </label>
        <label className="baby-grok-bot-settings-field">
          <span>Name</span>
          <input
            aria-label="Agent name"
            onChange={(event) =>
              setDraft((current) => ({ ...current, name: event.target.value }))
            }
            value={draft.name}
          />
        </label>
        <label className="baby-grok-bot-settings-field">
          <span>Title</span>
          <input
            aria-label="Agent title"
            onChange={(event) =>
              setDraft((current) => ({ ...current, title: event.target.value }))
            }
            placeholder="What this agent does"
            value={draft.title ?? ""}
          />
        </label>
        <label className="baby-grok-bot-settings-field">
          <span>Description</span>
          <textarea
            aria-label="Agent description"
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                description: event.target.value,
              }))
            }
            placeholder="Instructions and scope"
            rows={4}
            value={draft.description ?? ""}
          />
        </label>
        <div className="baby-grok-bot-settings-actions">
          <button
            className="baby-grok-bot-settings-save"
            disabled={!profileChanged || !draft.name.trim()}
            onClick={saveProfile}
            type="button"
          >
            {saved ? "Saved" : "Save profile"}
          </button>
          <button
            className="baby-grok-bot-settings-reset"
            disabled={!profileChanged}
            onClick={() =>
              setDraft({
                name: agent.name,
                title: agent.title ?? "",
                description: agent.description ?? "",
              })
            }
            type="button"
          >
            Reset
          </button>
        </div>
      </Section>

      <Section
        title="Appearance"
        description="Antigravity dark and light themes apply across desktop, modals, and mobile."
      >
        <div
          aria-label="Theme"
          className="baby-grok-bot-theme-grid"
          role="radiogroup"
        >
          {ANTIGRAVITY_THEMES.map((item) => {
            const selected = state.theme === item.id;
            return (
              <button
                aria-checked={selected}
                className="baby-grok-bot-theme-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--grok-bot-current-agent-accent)]"
                data-selected={selected}
                data-theme-option={item.id}
                key={item.id}
                onClick={() => actions.setTheme(item.id)}
                role="radio"
                type="button"
              >
                <span className="baby-grok-bot-theme-card__swatches" aria-hidden="true">
                  {item.previewSwatches.map((hex, index) => (
                    <span
                      className="baby-grok-bot-theme-card__swatch"
                      key={index}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </span>
                <span className="block truncate text-[11px] font-semibold leading-4">
                  {item.label}
                </span>
                <span className="block truncate text-[10px] leading-3 text-[var(--cursor-text-tertiary)]">
                  {item.description}
                </span>
              </button>
            );
          })}
        </div>
      </Section>

      <Section
        title="Voice (Read Out Loud)"
        description="Natural human speech powered by your browser's built-in voices."
      >
        <label className="baby-grok-bot-settings-field">
          <span>Browser voice</span>
          <select
            aria-label="Browser voice"
            disabled={!voiceSupported}
            onChange={(event) =>
              browserSpeechEngine.updateSettings({
                voiceURI: event.target.value,
              })
            }
            value={voiceSettings.voiceURI}
          >
            <option value="auto">Auto (Best Natural Voice)</option>
            {browserVoices.map((voice) => (
              <option key={voice.voiceURI} value={voice.voiceURI}>
                {voice.name} ({voice.lang})
              </option>
            ))}
          </select>
        </label>

        <label className="baby-grok-bot-settings-field">
          <span>Speech speed ({voiceSettings.rate.toFixed(2)}x)</span>
          <input
            aria-label="Speech speed"
            max={1.5}
            min={0.75}
            onChange={(event) =>
              browserSpeechEngine.updateSettings({
                rate: Number(event.target.value),
              })
            }
            step={0.05}
            type="range"
            value={voiceSettings.rate}
          />
        </label>

        <div className="baby-grok-bot-settings-row">
          <span className="min-w-0 flex-1">
            <span className="baby-grok-bot-settings-row__title">
              Auto-read new replies
            </span>
            <span className="baby-grok-bot-settings-row__description">
              Automatically speak completed assistant messages
            </span>
          </span>
          <Toggle
            checked={voiceSettings.autoRead}
            label="Auto-read new replies"
            onChange={(checked) =>
              browserSpeechEngine.updateSettings({ autoRead: checked })
            }
          />
        </div>

        <div className="baby-grok-bot-settings-actions">
          <button
            className="baby-grok-bot-settings-save"
            disabled={!voiceSupported}
            onClick={() => {
              if (
                voicePlayback.status !== "idle" &&
                voicePlayback.speakingEntryId === "voice-test"
              ) {
                browserSpeechEngine.stop();
              } else {
                void browserSpeechEngine.speak({
                  entryId: "voice-test",
                  agentId: agent.id,
                  text: `Hi! I'm ${agent.name}, ready to help.`,
                });
              }
            }}
            type="button"
          >
            {voicePlayback.status !== "idle" &&
            voicePlayback.speakingEntryId === "voice-test"
              ? "Stop Test"
              : "Test Voice"}
          </button>
          {!voiceSupported ? (
            <span className="text-[11px] text-[color:var(--cursor-text-tertiary)]">
              Browser text-to-speech unavailable
            </span>
          ) : null}
        </div>
      </Section>

      {agent.isGroup && FEATURES.groupChats ? (
        <GroupMembersEditor
          candidates={groupCandidates}
          group={agent}
          onAdd={(memberId) => actions.addGroupMember(agent.id, memberId)}
          onRemove={(memberId) => actions.removeGroupMember(agent.id, memberId)}
        />
      ) : (
        <>
          <Section
            title="Antigravity Engine"
            description="Model, persona prompt, permissions, and workspace isolation."
          >
            <label className="baby-grok-bot-settings-field">
              <span>Model</span>
              <select
                aria-label="Model"
                onChange={(e) =>
                  setAgyDraft((c) => ({ ...c, modelId: e.target.value }))
                }
                value={agyDraft.modelId}
              >
                <option value="">Default (agy)</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="baby-grok-bot-settings-field">
              <span>Permission Policy</span>
              <select
                aria-label="Permission Policy"
                onChange={(e) =>
                  setAgyDraft((c) => ({
                    ...c,
                    permissionPolicy: e.target.value as PermissionPolicy,
                  }))
                }
                value={agyDraft.permissionPolicy}
              >
                <option value="ask">Ask first (Approval Cards)</option>
                <option value="accept-edits">Accept Edits</option>
                <option value="auto">Auto</option>
              </select>
            </label>

            <label className="baby-grok-bot-settings-field">
              <span>System Prompt / Persona</span>
              <textarea
                aria-label="System Prompt"
                onChange={(e) =>
                  setAgyDraft((c) => ({ ...c, systemPrompt: e.target.value }))
                }
                rows={4}
                value={agyDraft.systemPrompt}
              />
            </label>

            <label className="baby-grok-bot-settings-field">
              <span>Workspace Directory</span>
              <input
                aria-label="Workspace Directory"
                onChange={(e) =>
                  setAgyDraft((c) => ({ ...c, workspacePath: e.target.value }))
                }
                value={agyDraft.workspacePath}
              />
            </label>

            <div className="baby-grok-bot-settings-row">
              <span className="min-w-0 flex-1">
                <span className="baby-grok-bot-settings-row__title">
                  Terminal Sandbox (--sandbox)
                </span>
                <span className="baby-grok-bot-settings-row__description">
                  Restrict shell execution inside sandbox
                </span>
              </span>
              <Toggle
                checked={agyDraft.sandboxEnabled}
                label="Terminal Sandbox"
                onChange={(checked) =>
                  setAgyDraft((c) => ({ ...c, sandboxEnabled: checked }))
                }
              />
            </div>

            <div className="baby-grok-bot-settings-row">
              <span className="min-w-0 flex-1">
                <span className="baby-grok-bot-settings-row__title">
                  Isolated / Clean Mode
                </span>
                <span className="baby-grok-bot-settings-row__description">
                  Disable global Antigravity skills & MCPs
                </span>
              </span>
              <Toggle
                checked={agyDraft.isolatedMode}
                label="Isolated Mode"
                onChange={(checked) =>
                  setAgyDraft((c) => ({ ...c, isolatedMode: checked }))
                }
              />
            </div>

            <div className="baby-grok-bot-settings-actions">
              <button
                className="baby-grok-bot-settings-save"
                disabled={agySaving}
                onClick={() => {
                  setAgySaving(true);
                  void actions
                    .updateBotConfig(agent.id, {
                      systemPrompt: agyDraft.systemPrompt,
                      modelId: agyDraft.modelId || null,
                      permissionPolicy: agyDraft.permissionPolicy,
                      workspacePath: agyDraft.workspacePath,
                      sandboxEnabled: agyDraft.sandboxEnabled,
                      isolatedMode: agyDraft.isolatedMode,
                    })
                    .finally(() => setAgySaving(false));
                }}
                type="button"
              >
                {agySaving ? "Applying..." : "Apply Engine Settings"}
              </button>
              <button
                className="baby-grok-bot-settings-reset"
                onClick={() => void actions.resetBotSession(agent.id, false)}
                type="button"
              >
                New ACP Session
              </button>
            </div>
          </Section>

          {FEATURES.computerPane ? (
            <>
              <Section
                title="Tools"
                description="Capabilities this agent can use. Changes apply immediately."
              >
                <div className="baby-grok-bot-settings-tools">
                  {tools.map((tool) => (
                    <div className="baby-grok-bot-settings-tool" key={tool.id}>
                      <span
                        className="baby-grok-bot-settings-tool__icon"
                        aria-hidden="true"
                      >
                        <GrokBotIcon
                          name={
                            tool.id === "screen"
                              ? "device-desktop"
                              : tool.id === "email"
                                ? "globe"
                                : "brain"
                          }
                          size={14}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="baby-grok-bot-settings-row__title">
                          {tool.label}
                        </span>
                        <span className="baby-grok-bot-settings-row__description">
                          {tool.description ?? permissionLabel(tool)}
                        </span>
                      </span>
                      <Toggle
                        checked={tool.isEnabled}
                        label={`${tool.label} enabled`}
                        onChange={(enabled) =>
                          actions.setAgentToolEnabled(agent.id, tool.id, enabled)
                        }
                      />
                    </div>
                  ))}
                </div>
              </Section>

              <Section
                title="Computer"
                description="Assign a cloud, local, or VNC-backed machine."
              >
                <label className="baby-grok-bot-settings-field">
                  <span>Assigned computer</span>
                  <select
                    aria-label="Assigned computer"
                    onChange={(event) =>
                      actions.assignAgentComputer(
                        agent.id,
                        event.target.value || null,
                      )
                    }
                    value={agent.computerId ?? ""}
                  >
                    <option value="">No computer</option>
                    {computers.map((computer) => (
                      <option key={computer.id} value={computer.id}>
                        {computer.label} - {computer.status ?? "available"}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="baby-grok-bot-settings-computer">
                  <span
                    className="baby-grok-bot-settings-computer__icon"
                    aria-hidden="true"
                  >
                    <GrokBotIcon name="device-desktop" size={15} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="baby-grok-bot-settings-row__title">
                      {computers.find(
                        (computer) => computer.id === agent.computerId,
                      )?.label ?? "No computer assigned"}
                    </span>
                    <span className="baby-grok-bot-settings-row__description">
                      {computers.find(
                        (computer) => computer.id === agent.computerId,
                      )?.kind ?? "Configure a runtime"}
                    </span>
                  </span>
                  {onOpenComputer ? (
                    <button
                      className="baby-grok-bot-settings-link"
                      onClick={onOpenComputer}
                      type="button"
                    >
                      Open
                    </button>
                  ) : null}
                </div>
              </Section>
            </>
          ) : null}

          <Section title="Notifications">
            <NotificationRow
              onToggle={(enabled) =>
                notification &&
                actions.setAgentSettingEnabled(
                  agent.id,
                  notification.id,
                  enabled,
                )
              }
              setting={notification}
            />
          </Section>
        </>
      )}
    </div>
  );
}

export default AgentSettingsPanel;
