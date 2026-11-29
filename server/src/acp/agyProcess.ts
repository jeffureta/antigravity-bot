import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import type {
  ApprovalOption,
  BotRecord,
  PermissionPolicy,
  SseTurnEvent,
} from "../../../shared/types.js";
import { resolveAgyBinary } from "../config.js";
import type { ApprovalBroker } from "./approvalBroker.js";
import { JsonRpcError, JsonRpcStdioClient } from "./jsonRpcClient.js";

/** Strip leading `&_a_m_p_;_` escaping tokens emitted by agy_acp_server at the start of text runs. */
export function cleanAntigravityTextStart(delta: string): string {
  return delta.replace(/^(?:&_a_m_p_;_\s*)+/u, "");
}

export function isAgyAuthError(err: unknown): boolean {
  if (err instanceof JsonRpcError) {
    if (err.code === -32000) return true;
    if (err.code === -32603 && /no browser|authenticate|sign in|login/i.test(err.message)) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /authentication required|unauthenticated|not (?:logged|signed)[ -]?in|please (?:sign|log)[ -]?in/i.test(
    msg,
  );
}

export function isAcpSessionNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /session not found|unknown session|invalid session/i.test(msg);
}

export function mapPermissionPolicyToAcpMode(
  policy: PermissionPolicy,
  availableModes: Array<{ id: string; name?: string }>,
): string | null {
  const candidatesByPolicy: Record<PermissionPolicy, string[]> = {
    ask: ["default", "ask", "normal"],
    "accept-edits": ["auto_edit", "accept_edits", "accept-edits", "auto-edit"],
    auto: ["yolo", "auto", "full"],
  };

  const lowerMap = new Map<string, string>();
  for (const mode of availableModes) {
    const key = mode.id.trim().toLowerCase();
    if (key && !lowerMap.has(key)) lowerMap.set(key, mode.id);
  }

  for (const candidate of candidatesByPolicy[policy]) {
    const found = lowerMap.get(candidate);
    if (found) return found;
  }
  return null;
}

export function computeWorkerConfigHash(bot: BotRecord): string {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        workspacePath: bot.antigravity.workspacePath,
        sandboxEnabled: bot.antigravity.sandboxEnabled,
        isolatedMode: bot.antigravity.isolatedMode,
        systemPrompt: bot.antigravity.systemPrompt,
      }),
    )
    .digest("hex");
}

export interface AgyWorkerOptions {
  bot: BotRecord;
  agyBin?: string;
  extraArgs?: string[];
  approvalBroker: ApprovalBroker;
  onPersistSessionId: (botId: string, sessionId: string | null) => void;
  onPersistTranscriptEntry: (entry: {
    id: string;
    botId: string;
    kind: "approval" | "tool-call";
    timestampMs: number;
    payload: Record<string, unknown>;
  }) => void;
}

export class AgyBotWorker {
  public readonly botId: string;
  public readonly configHash: string;
  public lastUsedAt: number = Date.now();
  public sessionId: string | null = null;

  private readonly agyBin: string;
  private readonly extraArgs: string[];
  private readonly approvalBroker: ApprovalBroker;
  private readonly onPersistSessionId: AgyWorkerOptions["onPersistSessionId"];
  private readonly onPersistTranscriptEntry: AgyWorkerOptions["onPersistTranscriptEntry"];

  private bot: BotRecord;
  private persistedSessionId: string | null;
  private sessionAttached = false;
  private lastPhase = "idle";
  private lastRpcMethod: string | null = null;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rpc: JsonRpcStdioClient | null = null;
  private availableModes: Array<{ id: string; name?: string }> = [];
  private activeModelId: string | null = null;
  private activeModeId: string | null = null;
  private supportsSystemPromptAppend = false;
  private supportsResume = false;
  private activeTurnEmit: ((event: SseTurnEvent) => void) | null = null;
  private runStart = true;

  constructor(options: AgyWorkerOptions) {
    this.bot = options.bot;
    this.botId = options.bot.id;
    this.persistedSessionId = options.bot.antigravity.acpSessionId;
    this.configHash = computeWorkerConfigHash(options.bot);
    this.agyBin = options.agyBin ?? resolveAgyBinary();
    this.extraArgs = options.extraArgs ?? [];
    this.approvalBroker = options.approvalBroker;
    this.onPersistSessionId = options.onPersistSessionId;
    this.onPersistTranscriptEntry = options.onPersistTranscriptEntry;
  }

  public getPid(): number | undefined {
    return this.proc?.pid;
  }

  public isAlive(): boolean {
    return Boolean(this.proc && !this.proc.killed && this.rpc && !this.rpc.isClosed());
  }

  public getStderrTail(): string {
    return this.rpc?.getStderrTail() ?? "";
  }

  public getLastRpcPhase(): { phase: string; rpcMethod: string | null } {
    return { phase: this.lastPhase, rpcMethod: this.lastRpcMethod };
  }

  public updateBotSnapshot(bot: BotRecord): void {
    this.bot = bot;
    this.persistedSessionId = bot.antigravity.acpSessionId;
  }

  public async ensureReady(): Promise<void> {
    if (this.isAlive() && this.sessionAttached && this.sessionId) {
      await this.syncModelAndMode();
      return;
    }

    if (!this.isAlive()) {
      this.sessionAttached = false;
      this.sessionId = null;
      await this.spawnAndInitialize();
    }

    if (!this.sessionAttached || !this.sessionId) {
      await this.openOrResumeSession();
    }

    await this.syncModelAndMode();
  }

  private async spawnAndInitialize(): Promise<void> {
    this.lastPhase = "spawn";
    this.lastRpcMethod = "initialize";
    const args = [...this.extraArgs, "acp", "--stdio"];
    if (this.bot.antigravity.sandboxEnabled) {
      args.push("--sandbox");
    }
    if (this.bot.antigravity.isolatedMode) {
      args.push("--include-default-customizations=false");
    }

    const proc = spawn(this.agyBin, args, {
      cwd: this.bot.antigravity.workspacePath,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        BROWSER: "true",
      },
    });

    const rpc = new JsonRpcStdioClient(proc);
    this.proc = proc;
    this.rpc = rpc;

    rpc.on("notification", (msg: { method: string; params: Record<string, unknown> }) => {
      if (msg.method === "session/update") {
        this.handleSessionUpdate(msg.params);
      }
    });

    rpc.on(
      "request",
      (msg: { id: number | string; method: string; params: Record<string, unknown> }) => {
        if (msg.method === "session/request_permission") {
          void this.handlePermissionRequest(msg.id, msg.params);
        } else {
          rpc.respondError(msg.id, -32601, `Unsupported client method: ${msg.method}`);
        }
      },
    );

    const initResult = (await rpc.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "antigravity-bot", version: "1.0.0" },
      },
      30_000,
    )) as Record<string, unknown>;

    const caps = (initResult?.agentCapabilities ?? {}) as Record<string, unknown>;
    const sessionCaps = (caps.sessionCapabilities ?? {}) as Record<string, unknown>;
    const metaAgy = ((caps._meta as Record<string, unknown> | undefined)?.antigravity ??
      {}) as Record<string, unknown>;

    this.supportsResume = Boolean(sessionCaps.resume || caps.loadSession);
    this.supportsSystemPromptAppend = Boolean(
      (metaAgy.systemPrompt as Record<string, unknown> | undefined)?.append,
    );
  }

  private async openOrResumeSession(): Promise<void> {
    if (!this.rpc) throw new Error("RPC not initialized");

    const savedId = this.persistedSessionId;
    if (savedId && this.supportsResume) {
      for (const method of ["session/resume", "session/load"] as const) {
        try {
          this.lastPhase = method;
          this.lastRpcMethod = method;
          const res = (await this.rpc.request(
            method,
            {
              sessionId: savedId,
              cwd: this.bot.antigravity.workspacePath,
              mcpServers: [],
            },
            45_000,
          )) as Record<string, unknown>;
          this.sessionId = (res?.sessionId as string) || savedId;
          this.persistedSessionId = this.sessionId;
          this.sessionAttached = true;
          this.captureSessionMetadata(res);
          this.onPersistSessionId(this.botId, this.sessionId);
          return;
        } catch {
          // Fallback to next resume strategy or fresh session
        }
      }
    }

    const params: Record<string, unknown> = {
      cwd: this.bot.antigravity.workspacePath,
      mcpServers: [],
    };
    if (this.supportsSystemPromptAppend && this.bot.antigravity.systemPrompt.trim()) {
      params._meta = {
        antigravity: {
          systemPrompt: {
            append: this.bot.antigravity.systemPrompt.trim(),
          },
        },
      };
    }

    this.lastPhase = "session/new";
    this.lastRpcMethod = "session/new";
    const created = (await this.rpc.request("session/new", params, 60_000)) as Record<
      string,
      unknown
    >;
    const newId = created?.sessionId;
    if (typeof newId !== "string" || !newId) {
      throw new Error("ACP session/new did not return a sessionId");
    }

    this.sessionId = newId;
    this.persistedSessionId = newId;
    this.sessionAttached = true;
    this.captureSessionMetadata(created);
    this.onPersistSessionId(this.botId, newId);
  }

  private captureSessionMetadata(result: Record<string, unknown>): void {
    const modes = result?.modes as
      | { availableModes?: Array<{ id: string; name?: string }>; currentModeId?: string }
      | undefined;
    if (Array.isArray(modes?.availableModes)) {
      this.availableModes = modes.availableModes;
    }
    if (typeof modes?.currentModeId === "string") {
      this.activeModeId = modes.currentModeId;
    }
    const models = result?.models as { currentModelId?: string } | undefined;
    if (typeof models?.currentModelId === "string") {
      this.activeModelId = models.currentModelId;
    }
  }

  private async syncModelAndMode(): Promise<void> {
    if (!this.rpc || !this.sessionId) return;

    const desiredModel = this.bot.antigravity.modelId;
    if (desiredModel && desiredModel !== this.activeModelId) {
      try {
        await this.rpc.request(
          "session/set_model",
          { sessionId: this.sessionId, modelId: desiredModel },
          15_000,
        );
        this.activeModelId = desiredModel;
      } catch {
        // Keep current session model if runtime rejects unsupported switch
      }
    }

    const desiredMode = mapPermissionPolicyToAcpMode(
      this.bot.antigravity.permissionPolicy,
      this.availableModes,
    );
    if (desiredMode && desiredMode !== this.activeModeId) {
      try {
        await this.rpc.request(
          "session/set_mode",
          { sessionId: this.sessionId, modeId: desiredMode },
          15_000,
        );
        this.activeModeId = desiredMode;
      } catch {
        // Enforce policy in ApprovalBroker regardless
      }
    }
  }

  public async runTurn(
    text: string,
    emit: (event: SseTurnEvent) => void,
  ): Promise<{ finalText: string; sessionId: string | null }> {
    this.lastUsedAt = Date.now();
    await this.ensureReady();
    if (!this.rpc || !this.sessionId) {
      throw new Error("ACP session failed to initialize");
    }

    this.runStart = true;
    let finalText = "";
    let emittedOutput = false;
    this.activeTurnEmit = (ev) => {
      if (ev.type === "text-delta") {
        emittedOutput = true;
        finalText += ev.delta;
      }
      emit(ev);
    };

    try {
      this.lastPhase = "session/prompt";
      this.lastRpcMethod = "session/prompt";
      try {
        await this.rpc.request(
          "session/prompt",
          {
            sessionId: this.sessionId,
            prompt: [{ type: "text", text }],
          },
          0, // Wait until prompt completes or is cancelled
        );
      } catch (err) {
        if (!emittedOutput && isAcpSessionNotFoundError(err)) {
          // One-shot automatic stale-session recovery
          this.sessionAttached = false;
          this.sessionId = null;
          this.persistedSessionId = null;
          this.onPersistSessionId(this.botId, null);

          if (!this.isAlive()) {
            await this.spawnAndInitialize();
          }
          await this.openOrResumeSession();
          await this.syncModelAndMode();

          if (!this.rpc || !this.sessionId) {
            throw err;
          }

          this.lastPhase = "session/prompt";
          this.lastRpcMethod = "session/prompt";
          await this.rpc.request(
            "session/prompt",
            {
              sessionId: this.sessionId,
              prompt: [{ type: "text", text }],
            },
            0,
          );
        } else {
          throw err;
        }
      }
      this.lastUsedAt = Date.now();
      return { finalText, sessionId: this.sessionId };
    } finally {
      this.activeTurnEmit = null;
    }
  }

  public async cancelTurn(): Promise<void> {
    if (!this.rpc || !this.sessionId || !this.isAlive()) return;
    this.rpc.notify("session/cancel", { sessionId: this.sessionId });
    this.approvalBroker.cancelAllForBot(this.botId);
  }

  public async shutdown(): Promise<void> {
    this.approvalBroker.cancelAllForBot(this.botId);
    const rpc = this.rpc;
    const proc = this.proc;
    const sessionId = this.sessionId;
    this.rpc = null;
    this.proc = null;
    this.sessionAttached = false;
    this.sessionId = null;

    if (!proc) return;

    if (rpc && sessionId && !rpc.isClosed()) {
      try {
        await Promise.race([
          rpc.request("session/close", { sessionId }, 3000),
          new Promise((r) => setTimeout(r, 3000)),
        ]);
      } catch {
        // Ignore close errors
      }
    }

    try {
      proc.stdin.end();
    } catch {
      // Ignore
    }

    await new Promise<void>((resolve) => {
      if (proc.killed || proc.exitCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // Ignore
        }
        resolve();
      }, 2000);

      proc.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });

      try {
        proc.kill("SIGTERM");
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }

  private handleSessionUpdate(params: Record<string, unknown>): void {
    const emit = this.activeTurnEmit;
    if (!emit) return;

    const update = (params.update ?? params) as Record<string, unknown>;
    const kind = String(update.sessionUpdate ?? "");
    const content = update.content as { type?: string; text?: string } | undefined;

    if (kind === "agent_thought_chunk" && typeof content?.text === "string") {
      emit({ type: "thinking", text: content.text });
      return;
    }

    if (kind === "agent_message_chunk" && typeof content?.text === "string") {
      let delta = content.text;
      if (this.runStart) {
        delta = cleanAntigravityTextStart(delta);
        if (!delta) return;
        this.runStart = false;
      }
      emit({ type: "text-delta", delta });
      return;
    }

    if (kind === "tool_call" || kind === "tool_call_update") {
      this.runStart = true;
      const toolCallId = String(update.toolCallId ?? `tool-${Date.now()}`);
      const title = String(update.title ?? update.name ?? "Tool call");
      const rawStatus = String(update.status ?? "running").toLowerCase();
      const status =
        rawStatus === "completed"
          ? "completed"
          : rawStatus === "failed" || rawStatus === "error"
            ? "failed"
            : rawStatus === "denied" || rawStatus === "rejected"
              ? "denied"
              : rawStatus === "pending"
                ? "pending"
                : "running";

      const rawInput = update.rawInput ?? update.input;
      const inputSummary =
        typeof rawInput === "string"
          ? rawInput
          : rawInput
            ? JSON.stringify(rawInput).slice(0, 300)
            : undefined;
      const rawOutput = update.rawOutput ?? update.output;
      const output =
        typeof rawOutput === "string"
          ? rawOutput.slice(0, 2000)
          : rawOutput
            ? JSON.stringify(rawOutput).slice(0, 2000)
            : undefined;

      const event: SseTurnEvent = {
        type: "tool-call",
        toolCallId,
        title,
        toolKind: typeof update.kind === "string" ? update.kind : undefined,
        status,
        inputSummary,
        output,
      };
      emit(event);
      this.onPersistTranscriptEntry({
        id: `tc-${this.botId}-${toolCallId}`,
        botId: this.botId,
        kind: "tool-call",
        timestampMs: Date.now(),
        payload: event as unknown as Record<string, unknown>,
      });
    }
  }

  private async handlePermissionRequest(
    rpcId: number | string,
    params: Record<string, unknown>,
  ): Promise<void> {
    if (!this.rpc) return;

    const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
    const rawOptions = Array.isArray(params.options) ? params.options : [];
    const options: ApprovalOption[] = rawOptions
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
      .map((o) => ({
        optionId: String(o.optionId ?? o.id ?? ""),
        name: String(o.name ?? o.label ?? "Allow"),
        kind: String(o.kind ?? "allow_once"),
      }))
      .filter((o) => o.optionId.length > 0);

    // Enforce auto policy locally if requested
    if (this.bot.antigravity.permissionPolicy === "auto" && options.length > 0) {
      const preferred =
        options.find((o) => o.kind.includes("allow_once")) ??
        options.find((o) => o.kind.includes("allow")) ??
        options[0];
      this.rpc.respond(rpcId, {
        outcome: { outcome: "selected", optionId: preferred.optionId },
      });
      return;
    }

    const toolTitle = String(toolCall.title ?? toolCall.name ?? "Permission requested");
    const toolDetail =
      typeof toolCall.rawInput === "string"
        ? toolCall.rawInput
        : toolCall.rawInput
          ? JSON.stringify(toolCall.rawInput, null, 2).slice(0, 600)
          : undefined;
    const entryId = `apr-entry-${crypto.randomUUID()}`;

    const { approvalId, promise } = this.approvalBroker.register({
      botId: this.botId,
      entryId,
      toolTitle,
      toolDetail,
      options,
    });

    const createdAt = Date.now();
    this.onPersistTranscriptEntry({
      id: entryId,
      botId: this.botId,
      kind: "approval",
      timestampMs: createdAt,
      payload: {
        approvalId,
        toolTitle,
        toolDetail,
        options,
        decision: null,
      },
    });

    this.activeTurnEmit?.({
      type: "approval",
      approvalId,
      entryId,
      toolTitle,
      toolDetail,
      options,
    });

    const decision = await promise;

    this.onPersistTranscriptEntry({
      id: entryId,
      botId: this.botId,
      kind: "approval",
      timestampMs: createdAt,
      payload: {
        approvalId,
        toolTitle,
        toolDetail,
        options,
        decision,
      },
    });

    this.activeTurnEmit?.({
      type: "approval-resolved",
      approvalId,
      entryId,
      decision,
    });

    if (decision.outcome === "selected") {
      this.rpc.respond(rpcId, {
        outcome: { outcome: "selected", optionId: decision.optionId },
      });
    } else {
      this.rpc.respond(rpcId, {
        outcome: { outcome: "cancelled" },
      });
    }
  }
}
