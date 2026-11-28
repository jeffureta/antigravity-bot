export type PermissionPolicy = "ask" | "accept-edits" | "auto";

export interface BotAvatarModel {
  shape: string;
  motion?: "idle" | "thinking" | "working" | "listening" | "speaking" | "done" | "alert";
  seed?: number;
  color?: string;
}

export interface AntigravityBotConfig {
  systemPrompt: string;
  modelId: string | null;
  permissionPolicy: PermissionPolicy;
  workspacePath: string;
  sandboxEnabled: boolean;
  isolatedMode: boolean;
  acpSessionId: string | null;
}

export interface BotRecord {
  id: string;
  name: string;
  title: string;
  description: string;
  hue: string;
  avatarModel: BotAvatarModel;
  isPinned: boolean;
  isHidden: boolean;
  hasUnread: boolean;
  unreadCount: number;
  lastEntryText: string | null;
  lastActivityAt: number;
  createdAt: number;
  updatedAt: number;
  antigravity: AntigravityBotConfig;
}

export interface ApprovalOption {
  optionId: string;
  name: string;
  kind: string;
}

export type ApprovalDecision =
  | { outcome: "selected"; optionId: string; label: string }
  | { outcome: "cancelled" };

export interface TranscriptRecord {
  id: string;
  botId: string;
  kind: "message" | "send-message" | "thinking" | "tool-call" | "approval" | "system";
  timestampMs: number;
  payload: Record<string, unknown>;
}

export interface PendingApproval {
  approvalId: string;
  botId: string;
  entryId: string;
  toolTitle: string;
  toolDetail?: string;
  options: ApprovalOption[];
  createdAt: number;
}

export interface ActiveTurnSnapshot {
  botId: string;
  turnId: string;
  startedAt: number;
  thinkingText: string;
  thinkingDone: boolean;
  outputText: string;
  toolCalls: Array<{
    toolCallId: string;
    title: string;
    toolKind?: string;
    status: "pending" | "running" | "completed" | "failed" | "denied";
    inputSummary?: string;
    output?: string;
  }>;
  pendingApproval: PendingApproval | null;
}

export type SseTurnEvent =
  | { type: "thinking"; text: string; done?: boolean; durationMs?: number }
  | { type: "text-delta"; delta: string }
  | {
      type: "tool-call";
      toolCallId: string;
      title: string;
      toolKind?: string;
      status: "pending" | "running" | "completed" | "failed" | "denied";
      inputSummary?: string;
      output?: string;
    }
  | {
      type: "approval";
      approvalId: string;
      entryId: string;
      toolTitle: string;
      toolDetail?: string;
      options: ApprovalOption[];
    }
  | {
      type: "approval-resolved";
      approvalId: string;
      entryId: string;
      decision: ApprovalDecision;
    }
  | { type: "status"; label: string }
  | { type: "error"; code?: string; message: string; authRequired?: boolean }
  | { type: "done"; content?: string; acpSessionId?: string | null };

export interface ModelOption {
  id: string;
  label: string;
}

export interface LanEndpoints {
  port: number;
  lanIp: string;
  selectedInterface: string;
  localHostName: string;
  mDnsUrl: string;
  ipUrl: string;
  tailscaleUrl: string | null;
  pairingUrl: string;
}

export interface DaemonHealth {
  ok: boolean;
  pid: number;
  uptimeSec: number;
  rssMb: number;
  agyVersion: string | null;
  activeWorkers: number;
  maxConcurrentWorkers: number;
  workerIdleTimeoutMs: number;
  memoryHeadroomMb: number | null;
  minMemoryHeadroomMb: number;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  isLocalhost: boolean;
  tailscaleUrl: string | null;
}

export interface PairingInfoResponse {
  pin: string;
  bootstrapToken: string;
  endpoints: LanEndpoints;
}

export type RobotVoicePreset = "zarvox" | "trinoids" | "fred" | "cyber-dsp";

export interface TtsVoiceOption {
  id: RobotVoicePreset;
  label: string;
  description: string;
  macVoice: string;
}

export interface TtsRequestPayload {
  text: string;
  voice?: RobotVoicePreset;
  rate?: number;
}

export interface TtsVoicesResponse {
  supported: boolean;
  presets: TtsVoiceOption[];
}
