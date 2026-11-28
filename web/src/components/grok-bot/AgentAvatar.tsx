import type { CSSProperties } from "react";
import { getAgentPalette } from "../../lib/types";
import type { AgentHue } from "../../lib/types";
import type {
  AgentStatus,
  GrokBotAgent,
  GrokBotGroupMember,
  GrokBotIconName,
} from "../../lib/grok-bot/types";
import { GrokBotAvatarMark } from "./GrokBotAvatarMark";
import type { AvatarMotionMode, AvatarShape, AvatarState } from "./GrokBotAvatarMark";
import { PRODUCT_AVATAR_SHAPES } from "../../lib/grok-bot/avatarShapes";
import { GrokBotIcon, type GrokBotIconProps } from "./GrokBotIcon";

export { GrokBotIcon };
export type { GrokBotIconProps };

const cn = (...values: Array<string | false | null | undefined>) =>
  values.filter(Boolean).join(" ");

type AgentAvatarAgent = {
  name?: string;
  hue?: AgentHue;
  isGroup?: boolean;
  isRunning?: boolean;
  isComposingMessage?: boolean;
  status?: AgentStatus | null;
  hasUnread?: boolean;
  avatarModel?: GrokBotAgent["avatarModel"];
  memberIds?: GrokBotAgent["memberIds"];
  members?: GrokBotAgent["members"];
  avatarDataUrl?: string | null;
  avatarPhotoUrl?: string | null;
};

export interface AgentAvatarProps {
  name?: string;
  hue?: AgentHue;
  size?: number;
  isGroup?: boolean;
  group?: boolean;
  working?: boolean;
  unread?: boolean;
  status?: AgentStatus | null;
  className?: string;
  agent?: AgentAvatarAgent;
  avatarState?: AvatarState;
  shape?: AvatarShape;
  dataUrl?: string | null;
  motion?: AvatarMotionMode;
  paused?: boolean;
  isStatic?: boolean;
  emphasis?: boolean;
  followPointer?: boolean;
}

const STATUS_MOTION: Partial<Record<GrokBotIconName, AvatarState>> = {
  search: "thinking",
  globe: "thinking",
  brain: "thinking",
  pencil: "working",
  "pencil-square": "working",
  mic: "listening",
  loading: "working",
  clock: "working",
  "device-desktop": "working",
  "git-branch": "working",
  "check-circle": "done",
  "x-circle": "alert",
  "arrow-up": "speaking",
  "arrow-right-up": "speaking",
};

function hashString(value: string) {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function fallbackShape(seed: string, allowGrok = false): AvatarShape {
  const shapes: readonly AvatarShape[] = allowGrok
    ? ["grok", ...PRODUCT_AVATAR_SHAPES]
    : PRODUCT_AVATAR_SHAPES;
  return shapes[hashString(seed) % shapes.length] ?? "blob";
}

function resolveMotion(
  explicit: AvatarState | undefined,
  model: AvatarState | undefined,
  composing: boolean,
  running: boolean,
  working: boolean | undefined,
  status: AgentStatus | null,
): AvatarState {
  if (explicit) return explicit;
  if (model) return model;
  if (composing) return "thinking";
  if (working === true || running) return "working";
  if (working === false) return "idle";
  if (status) return STATUS_MOTION[status.icon] ?? "idle";
  return "idle";
}

function resolveGroupMembers(
  agent: AgentAvatarAgent | undefined,
  groupName: string,
): GrokBotGroupMember[] {
  if (agent?.members?.length) return agent.members;
  if (agent?.memberIds?.length) {
    return agent.memberIds.map((id) => ({ id, name: id }));
  }

  return [0, 1, 2].map((index) => ({
    id: `${groupName}-${index}`,
    name: `${groupName} ${index + 1}`,
    hue: [214, 326, 43][index],
    avatarModel: { shape: fallbackShape(`${groupName}-${index}`), motion: "idle" },
  }));
}

export function AgentAvatar({
  name,
  hue,
  size = 36,
  isGroup,
  group,
  working,
  unread,
  status,
  className,
  agent,
  avatarState,
  shape,
  dataUrl,
  motion = "auto",
  paused = false,
  isStatic = false,
  emphasis = false,
  followPointer = true,
}: AgentAvatarProps) {
  const resolvedName = agent?.name ?? name ?? "Agent";
  const resolvedHue = agent?.hue ?? hue;
  const resolvedGroup = isGroup ?? group ?? agent?.isGroup ?? false;
  const resolvedWorking =
    working ?? Boolean(agent?.isRunning || agent?.isComposingMessage);
  const resolvedUnread = unread ?? agent?.hasUnread ?? false;
  const resolvedStatus = status ?? agent?.status ?? null;
  const palette = getAgentPalette(resolvedName, resolvedHue);
  const model = agent?.avatarModel;
  const resolvedShape = shape ?? model?.shape ?? fallbackShape(resolvedName, true);
  const resolvedMotion = resolveMotion(
    avatarState,
    model?.motion,
    Boolean(agent?.isComposingMessage),
    Boolean(agent?.isRunning),
    working,
    resolvedStatus,
  );
  const resolvedSeed = model?.seed ?? hashString(`${resolvedName}:${resolvedShape}`);
  const resolvedDataUrl =
    dataUrl ?? agent?.avatarDataUrl ?? agent?.avatarPhotoUrl ?? null;
  const resolvedColor = model?.color ?? palette.avatar;
  const resolvedMotionMode: AvatarMotionMode = isStatic ? "off" : motion;
  const groupMembers = resolvedGroup ? resolveGroupMembers(agent, resolvedName) : [];
  const groupOverflow = Math.max(0, groupMembers.length - 4);
  const groupSlots = groupOverflow > 0 ? groupMembers.slice(0, 3) : groupMembers.slice(0, 4);
  const badgeSize = Math.max(7, Math.round(size * 0.24));
  const badgeIconSize = Math.max(7, Math.round(size * 0.24));
  const ring = Math.max(1.5, Math.round(size * 0.045));
  const kind = resolvedDataUrl ? "photo" : resolvedGroup ? "group" : "persona";
  const ariaLabel = [
    resolvedName,
    resolvedGroup ? "group" : null,
    resolvedStatus?.label,
    resolvedWorking ? "working" : null,
    resolvedUnread ? "unread" : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <span
      aria-label={ariaLabel}
      className={cn(
        "grok-bot-agent-avatar relative inline-flex shrink-0 items-center justify-center rounded-full",
        className,
      )}
      data-group={resolvedGroup || undefined}
      data-kind={kind}
      data-motion={resolvedMotion}
      data-shape={kind === "persona" ? resolvedShape : undefined}
      data-unread={resolvedUnread || undefined}
      data-working={resolvedWorking || undefined}
      role="img"
      style={
        {
          "--grok-bot-agent-avatar-size": `${size}px`,
          height: size,
          width: size,
        } as CSSProperties
      }
    >
      <span
        className="grok-bot-agent-avatar__surface"
        style={
          resolvedGroup
            ? { background: palette.pillBackground, color: palette.pillForeground }
            : {
                background: "var(--grok-bot-bg-editor, #fff)",
                color: resolvedColor,
              }
        }
      >
        {kind === "photo" ? (
          <span className="grok-bot-agent-avatar__photo">
            <GrokBotAvatarMark
              background="var(--grok-bot-bg-editor, #fff)"
              foreground={resolvedColor}
              motion="off"
              seed={resolvedSeed}
              shape={resolvedShape}
              size={size}
              state={resolvedMotion}
            />
            <img
              alt=""
              draggable={false}
              onError={(event) => {
                event.currentTarget.hidden = true;
              }}
              src={resolvedDataUrl ?? undefined}
            />
          </span>
        ) : kind === "group" ? (
          <span
            aria-hidden="true"
            className="grok-bot-agent-avatar__group"
            data-count={groupSlots.length + (groupOverflow > 0 ? 1 : 0)}
          >
            {groupSlots.map((member, index) => {
              const memberPalette = getAgentPalette(member.name, member.hue);
              return (
                <span
                  className="grok-bot-agent-avatar__group-cell"
                  data-slot={index}
                  key={member.id}
                >
                  <GrokBotAvatarMark
                    background="var(--grok-bot-bg-editor, #fff)"
                    className="h-full w-full"
                    foreground={member.avatarModel?.color ?? memberPalette.avatar}
                    motion="off"
                    seed={member.avatarModel?.seed ?? hashString(member.id)}
                    shape={member.avatarModel?.shape ?? fallbackShape(member.id)}
                    size={Math.max(16, Math.round(size * 0.42))}
                    state={member.avatarModel?.motion ?? "idle"}
                  />
                </span>
              );
            })}
            {groupOverflow > 0 ? (
              <span className="grok-bot-agent-avatar__group-more">
                +{groupOverflow}
              </span>
            ) : null}
          </span>
        ) : (
          <GrokBotAvatarMark
            background="var(--grok-bot-bg-editor, #fff)"
            className="h-full w-full"
            emphasis={emphasis || resolvedWorking}
            followPointer={followPointer}
            foreground={resolvedColor}
            motion={resolvedMotionMode}
            paused={paused}
            seed={resolvedSeed}
            shape={resolvedShape}
            size={size}
            state={resolvedMotion}
          />
        )}
      </span>

      {resolvedStatus ? (
        <span
          className="grok-bot-agent-avatar__badge"
          style={{
            background: palette.accent,
            boxShadow: `0 0 0 ${ring}px var(--grok-bot-bg-editor, #fff)`,
            color: "#fff",
            height: badgeSize,
            width: badgeSize,
          }}
          title={resolvedStatus.label}
        >
          <GrokBotIcon
            name={resolvedStatus.icon}
            size={badgeIconSize}
            strokeWidth={2}
          />
        </span>
      ) : resolvedWorking ? (
        <span
          aria-hidden="true"
          className="grok-bot-agent-avatar__badge bg-[#34c759]"
          style={{
            boxShadow: `0 0 0 ${ring}px var(--grok-bot-bg-editor, #fff)`,
            height: badgeSize,
            width: badgeSize,
          }}
        />
      ) : resolvedUnread ? (
        <span
          aria-hidden="true"
          className="grok-bot-agent-avatar__badge"
          style={{
            background: "var(--grok-bot-fill-accent)",
            boxShadow: `0 0 0 ${ring}px var(--grok-bot-bg-editor, #fff)`,
            height: badgeSize,
            width: badgeSize,
          }}
        />
      ) : null}
    </span>
  );
}

export default AgentAvatar;
