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

export type TurnErrorCode =
  | "E_ACP_SESSION_NOT_FOUND"
  | "E_ACP_AUTH_REQUIRED"
  | "E_ACP_TIMEOUT"
  | "E_ACP_PROCESS_EXITED"
  | "E_LOW_MEMORY_HEADROOM"
  | "E_NETWORK_UNREACHABLE"
  | "E_SERVER_RESTARTING"
  | "E_TURN_CONFLICT"
  | "E_INTERNAL";

export type TurnErrorAction = "retry" | "reset-session" | "login" | "none";

export interface TurnErrorDiagnostics {
  v: 1;
  code: TurnErrorCode;
  phase: string;
  botId: string;
  sessionId: string | null;
  rpcMethod: string | null;
  rpcCode: number | null;
  httpStatus: number | null;
  rawMessage: string;
  stderrTail: string | null;
  fileHint: string | null;
  ts: string;
}

export interface StructuredTurnError {
  code: TurnErrorCode;
  title: string;
  summary: string;
  suggestedAction: string;
  recoveryAction: TurnErrorAction;
  authRequired?: boolean;
  debugToken: string;
  diagnostics: TurnErrorDiagnostics;
}

export interface TranscriptRecord {
  id: string;
  botId: string;
  kind: "message" | "send-message" | "thinking" | "tool-call" | "approval" | "system" | "error";
  timestampMs: number;
  updatedRev?: number;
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
  | {
      type: "error";
      entryId?: string;
      code?: string;
      message: string;
      authRequired?: boolean;
      structured?: StructuredTurnError;
    }
  | { type: "done"; content?: string; acpSessionId?: string | null };

export interface SyncDeltaResponse {
  syncRev: number;
  fullReset?: boolean;
  bots: BotRecord[];
  updatedEntries: TranscriptRecord[];
  clearedBotIds: string[];
  activeTurns: Record<string, ActiveTurnSnapshot>;
}

export type SyncStreamEvent =
  | { type: "hello"; syncRev: number }
  | { type: "transcript-upsert"; syncRev: number; entry: TranscriptRecord }
  | { type: "transcript-clear"; syncRev: number; botId: string }
  | { type: "bot-upsert"; syncRev: number; bot: BotRecord }
  | { type: "bot-delete"; syncRev: number; botId: string }
  | { type: "turn-event"; botId: string; originClientId?: string; event: SseTurnEvent }
  | { type: "heartbeat"; syncRev: number; ts: number };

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
  publicUrl: string | null;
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
  keepAwakeActive?: boolean;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  isLocalhost: boolean;
  tailscaleUrl: string | null;
  publicUrl: string | null;
}

export interface PairingInfoResponse {
  pin: string;
  bootstrapToken: string;
  endpoints: LanEndpoints;
}

export type SiriTurnStatus =
  | "completed"
  | "pending"
  | "needs_approval"
  | "command"
  | "error";

export interface SiriAskRequest {
  prompt: string;
  botId?: string;
  newSession?: boolean;
  timeoutMs?: number;
  maxSpeechChars?: number;
}

export interface SiriAskResponse {
  ok: boolean;
  status: SiriTurnStatus;
  speech: string;
  fullText: string;
  truncated: boolean;
  botId: string;
  botName: string;
  turnId?: string;
  approvalId?: string;
  source: "antigravity" | "system";
  pwaUrl?: string;
  errorCode?: string;
}

export interface SiriStatusResponse {
  ok: boolean;
  botId: string;
  botName: string;
  busy: boolean;
  pendingApproval: {
    approvalId: string;
    toolTitle: string;
  } | null;
  speech: string;
  lastAnswer: string | null;
  updatedAt: number | null;
}

export interface SiriShortcutMeta {
  slug: "ask-antigravity" | "ask-gemini" | "chat-with-antigravity";
  name: string;
  description: string;
  downloadUrl: string;
}

export interface SiriSetupInfo {
  siriToken: string;
  publicUrl: string | null;
  preferredBaseUrl: string;
  endpoints: {
    askUrl: string;
    statusUrl: string;
    pwaUrl: string;
  };
  geminiFallbackModel: string;
  siriBotId: string;
  shortcuts: SiriShortcutMeta[];
  signingSupported: boolean;
}

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
  label?: string | null;
  createdAt: number;
  lastUsedAt?: number | null;
}

export interface PushSubscriptionInput {
  endpoint: string;
  keys: PushSubscriptionKeys;
  label?: string;
}

export interface PushStatusResponse {
  enabled: boolean;
  hasSubscriptions: boolean;
  subscriptionCount: number;
  vapidPublicKey: string;
}

export interface PushNotifyRequest {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  botId?: string;
  approvalId?: string;
}

export interface PushNotifyResponse {
  ok: boolean;
  deliveredCount: number;
  prunedCount: number;
}

export interface TunnelRoute {
  hostname: string;
  port: number;
  protocol?: "http" | "https";
}

export interface TunnelConfig {
  tunnelName: string;
  publicUrl: string | null;
  routes: TunnelRoute[];
  haConnections: number;
  protocol: "http2" | "quic";
}

export interface TunnelStatus {
  installed: boolean;
  running: boolean;
  pid?: number;
  tunnelName?: string;
  publicUrl?: string | null;
  routes: TunnelRoute[];
  rssMb?: number;
  cpuPercent?: number;
  logPath: string;
  plistPath: string;
}
