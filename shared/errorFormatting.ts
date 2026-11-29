import type {
  StructuredTurnError,
  TurnErrorCode,
  TurnErrorDiagnostics,
} from "./types.js";

export interface ClassifyTurnErrorInput {
  message: string;
  botId: string;
  sessionId?: string | null;
  phase?: string | null;
  rpcMethod?: string | null;
  rpcCode?: number | null;
  httpStatus?: number | null;
  code?: string | null;
  stderrTail?: string | null;
  authRequired?: boolean;
}

function truncateText(value: string | null | undefined, maxLen: number): string | null {
  if (!value) return null;
  const compact = value.replace(/\s+/g, " ").trim();
  if (!compact) return null;
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 3)}...`;
}

export function formatDebugToken(diagnostics: TurnErrorDiagnostics): string {
  const sanitized: TurnErrorDiagnostics = {
    ...diagnostics,
    rawMessage: truncateText(diagnostics.rawMessage, 240) ?? "Unknown error",
    stderrTail: truncateText(diagnostics.stderrTail, 240),
  };

  const rpcTag = sanitized.rpcMethod
    ? `${sanitized.rpcMethod}${sanitized.rpcCode !== null ? `(${sanitized.rpcCode})` : ""}`
    : sanitized.httpStatus !== null
      ? `http(${sanitized.httpStatus})`
      : "none";

  const headerParts = [
    "AGY_ERR_V1",
    `code=${sanitized.code}`,
    `phase=${sanitized.phase}`,
    `bot=${sanitized.botId}`,
    `session=${sanitized.sessionId ?? "none"}`,
    `rpc=${rpcTag}`,
    `file=${sanitized.fileHint ?? "unknown"}`,
  ];

  return `${headerParts.join(" ")}\n${JSON.stringify(sanitized)}`;
}

export function classifyTurnError(input: ClassifyTurnErrorInput): StructuredTurnError {
  const rawMessage = (input.message || "Unknown error").trim();
  const phase = input.phase || "unknown";
  const sessionId = input.sessionId ?? null;
  const rpcMethod = input.rpcMethod ?? null;
  const rpcCode = input.rpcCode ?? null;
  const httpStatus = input.httpStatus ?? null;
  const stderrTail = input.stderrTail ?? null;

  let code: TurnErrorCode = "E_INTERNAL";
  let title = "Something went wrong";
  let summary = rawMessage;
  let suggestedAction = "Retry your message, or copy the debug token below if it keeps happening.";
  let recoveryAction: StructuredTurnError["recoveryAction"] = "retry";
  let authRequired = Boolean(input.authRequired);
  let fileHint: string | null = "server/src/acp/workerPool.ts";

  if (
    input.code === "E_ACP_SESSION_NOT_FOUND" ||
    /session not found|unknown session|invalid session/i.test(rawMessage)
  ) {
    code = "E_ACP_SESSION_NOT_FOUND";
    title = "Agent session expired";
    summary =
      "The background Antigravity session ID was no longer active after an idle sleep or server restart.";
    suggestedAction =
      "Click Reset Session to start a fresh session, then resend your message.";
    recoveryAction = "reset-session";
    fileHint = "server/src/acp/agyProcess.ts";
  } else if (
    authRequired ||
    input.code === "E_ACP_AUTH_REQUIRED" ||
    rpcCode === -32000 ||
    /authentication required|unauthenticated|not (?:logged|signed)[ -]?in|please (?:sign|log)[ -]?in/i.test(
      rawMessage,
    )
  ) {
    code = "E_ACP_AUTH_REQUIRED";
    title = "Antigravity sign-in required";
    summary = "The local Antigravity CLI needs to be signed in before this bot can reply.";
    suggestedAction = "Run `agy acp --login` on your MacBook Air, then retry your message.";
    recoveryAction = "login";
    authRequired = true;
    fileHint = "server/src/acp/agyProcess.ts";
  } else if (
    input.code === "E_LOW_MEMORY_HEADROOM" ||
    /insufficient mac ram headroom|memory headroom/i.test(rawMessage)
  ) {
    code = "E_LOW_MEMORY_HEADROOM";
    title = "Mac RAM is temporarily low";
    summary =
      "Free memory on your MacBook Air dropped below the safety threshold to spawn another worker.";
    suggestedAction = "Close unused apps or wait a few seconds for idle workers to scale down, then retry.";
    recoveryAction = "retry";
    fileHint = "server/src/capacity/memoryGovernor.ts";
  } else if (
    input.code === "E_ACP_TIMEOUT" ||
    /timed out|timeout/i.test(rawMessage)
  ) {
    code = "E_ACP_TIMEOUT";
    title = "Agent request timed out";
    summary = "The Antigravity worker took too long to respond to this step.";
    suggestedAction = "Retry your message. If it keeps timing out, reset the session.";
    recoveryAction = "retry";
    fileHint = "server/src/acp/jsonRpcClient.ts";
  } else if (
    input.code === "E_ACP_PROCESS_EXITED" ||
    /acp process exited|acp process is closed/i.test(rawMessage)
  ) {
    code = "E_ACP_PROCESS_EXITED";
    title = "Agent worker closed unexpectedly";
    summary = "The background Antigravity process exited before finishing this reply.";
    suggestedAction = "Click Retry to spawn a fresh worker automatically.";
    recoveryAction = "retry";
    fileHint = "server/src/acp/agyProcess.ts";
  } else if (
    input.code === "E_SERVER_RESTARTING" ||
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504
  ) {
    code = "E_SERVER_RESTARTING";
    title = "Server is restarting";
    summary = "Your MacBook Air server was updating or restarting when this message was sent.";
    suggestedAction = "Wait a moment for the server to finish starting, then click Retry.";
    recoveryAction = "retry";
    fileHint = "web/src/lib/api/antigravityClient.ts";
  } else if (
    input.code === "E_NETWORK_UNREACHABLE" ||
    /failed to fetch|networkerror|network request failed|load failed|connection/i.test(
      rawMessage,
    )
  ) {
    code = "E_NETWORK_UNREACHABLE";
    title = "Could not reach Mac server";
    summary =
      "Your device couldn't reach the Antigravity Bot server on your MacBook Air (it may be asleep, updating, or off Wi-Fi).";
    suggestedAction = "Your message is saved safely locally. Click Retry once reconnected.";
    recoveryAction = "retry";
    fileHint = "web/src/lib/api/antigravityClient.ts";
  } else if (
    input.code === "E_TURN_CONFLICT" ||
    httpStatus === 409 ||
    /already replying|active turn in progress/i.test(rawMessage)
  ) {
    code = "E_TURN_CONFLICT";
    title = "Bot is already replying";
    summary = "Another turn for this bot is currently in progress (possibly from another device).";
    suggestedAction = "Wait for the current reply to finish or stop it, then retry.";
    recoveryAction = "retry";
    fileHint = "server/src/acp/workerPool.ts";
  }

  const diagnostics: TurnErrorDiagnostics = {
    v: 1,
    code,
    phase,
    botId: input.botId,
    sessionId,
    rpcMethod,
    rpcCode,
    httpStatus,
    rawMessage,
    stderrTail,
    fileHint,
    ts: new Date().toISOString(),
  };

  return {
    code,
    title,
    summary,
    suggestedAction,
    recoveryAction,
    authRequired: authRequired || undefined,
    debugToken: formatDebugToken(diagnostics),
    diagnostics,
  };
}
