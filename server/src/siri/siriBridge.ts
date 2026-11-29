import crypto from "node:crypto";
import type {
  BotRecord,
  SiriAskRequest,
  SiriAskResponse,
  SiriStatusResponse,
  SiriTurnStatus,
  SseTurnEvent,
  TranscriptRecord,
} from "../../../shared/types.js";
import type { ApprovalBroker } from "../acp/approvalBroker.js";
import type { AgyWorkerPool } from "../acp/workerPool.js";
import type { BotDatabase } from "../db/database.js";
import type { WebPushService } from "../push/webPush.js";

export const SIRI_BOT_ID = "siri-voice";
export const DEFAULT_SIRI_DEADLINE_MS = 18_000;
export const MAX_SPEECH_CHARS = 420;

export function formatForSpeech(markdown: string, maxChars = MAX_SPEECH_CHARS): string {
  if (!markdown || !markdown.trim()) return "";

  let text = markdown;

  // Replace code blocks with spoken notice
  text = text.replace(/```[\s\S]*?```/g, " I've included a code snippet in Antigravity Bot. ");

  // Replace links [label](url) with label, and bare urls with spoken notice
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1");
  text = text.replace(/https?:\/\/[^\s)]+/g, "a link in Antigravity Bot");

  // Remove markdown headings, blockquotes, horizontal rules
  text = text.replace(/^#{1,6}\s+/gm, "");
  text = text.replace(/^>\s+/gm, "");
  text = text.replace(/^-{3,}$/gm, "");

  // Remove inline ticks, bold, italic, strikethrough
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1");

  // Remove table row markup
  text = text.replace(/\|/g, " ");

  // Collapse whitespaces
  text = text.replace(/\s+/g, " ").trim();

  if (text.length <= maxChars) {
    return text;
  }

  // Truncate at last sentence boundary or word boundary
  const sub = text.slice(0, maxChars);
  const lastDot = Math.max(sub.lastIndexOf(". "), sub.lastIndexOf("! "), sub.lastIndexOf("? "));
  if (lastDot > maxChars * 0.5) {
    return `${sub.slice(0, lastDot + 1)} Full details are in Antigravity Bot.`;
  }
  const lastSpace = sub.lastIndexOf(" ");
  return `${sub.slice(0, lastSpace > 0 ? lastSpace : maxChars).trim()}... Full details are in Antigravity Bot.`;
}

export interface VoiceParsedResult {
  kind: "command" | "prompt";
  command: "status" | "new_chat" | "cancel" | null;
  botId: string | null;
  cleanPrompt: string;
}

export function parseVoiceInput(rawPrompt: string, bots: BotRecord[]): VoiceParsedResult {
  let text = rawPrompt.trim().replace(/[.?!]+$/, "").trim();

  // 1. Built-in fast commands
  const lower = text.toLowerCase();
  if (/^(status|last answer|update|what did you find|check status)$/i.test(lower)) {
    return { kind: "command", command: "status", botId: null, cleanPrompt: "" };
  }
  if (/^(new chat|new conversation|reset|reset chat|start over)$/i.test(lower)) {
    return { kind: "command", command: "new_chat", botId: null, cleanPrompt: "" };
  }
  if (/^(cancel|stop|abort|never mind)$/i.test(lower)) {
    return { kind: "command", command: "cancel", botId: null, cleanPrompt: "" };
  }

  // 2. Bot-specific voice prefix routing: "tell/ask/hey <botName> [to] <action>"
  const sortedBots = [...bots].sort((a, b) => b.name.length - a.name.length);
  for (const b of sortedBots) {
    const escaped = b.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`^(?:ask|tell|hey)\\s+${escaped}(?:\\s+(?:to|,|:))?\\s+(.+)`, "i");
    const match = text.match(pattern);
    if (match && match[1]?.trim()) {
      return {
        kind: "prompt",
        command: null,
        botId: b.id,
        cleanPrompt: match[1].trim(),
      };
    }
  }

  return {
    kind: "prompt",
    command: null,
    botId: null,
    cleanPrompt: rawPrompt.trim(),
  };
}

export interface SiriBridgeDeps {
  db: BotDatabase;
  workerPool: AgyWorkerPool;
  approvalBroker: ApprovalBroker;
  pushService?: WebPushService;
  defaultDeadlineMs?: number;
}

export class SiriBridgeService {
  private readonly db: BotDatabase;
  private readonly workerPool: AgyWorkerPool;
  private readonly approvalBroker: ApprovalBroker;
  private readonly pushService?: WebPushService;
  private readonly defaultDeadlineMs: number;

  constructor(deps: SiriBridgeDeps) {
    this.db = deps.db;
    this.workerPool = deps.workerPool;
    this.approvalBroker = deps.approvalBroker;
    this.pushService = deps.pushService;
    this.defaultDeadlineMs = deps.defaultDeadlineMs ?? DEFAULT_SIRI_DEADLINE_MS;
  }

  public ensureSiriBot(): BotRecord {
    const existing = this.db.getBot(SIRI_BOT_ID);
    if (existing) return existing;

    return this.db.createBot({
      id: SIRI_BOT_ID,
      name: "Siri Voice",
      title: "iPhone Siri Voice Interface",
      description: "Dedicated voice teammate tuned for concise spoken answers via Siri Shortcuts.",
      hue: "teal",
      avatarModel: { shape: "wave", motion: "idle", seed: 91 },
      systemPrompt:
        "You are Siri Voice, an Antigravity AI teammate connected to an iPhone via Siri. " +
        "Reply in 1 to 3 concise, clear, plain-spoken sentences. Avoid markdown headers, asterisks, " +
        "or bullet markers unless essential. If you include long code or links, state that full details " +
        "are available in Antigravity Bot.",
      permissionPolicy: "ask",
      sandboxEnabled: true,
      isolatedMode: false,
    });
  }

  public async handleAsk(req: SiriAskRequest): Promise<SiriAskResponse> {
    const bots = this.db.listBots();
    const parsed = parseVoiceInput(req.prompt, bots);

    let targetBot = req.botId
      ? this.db.getBot(req.botId) ?? this.ensureSiriBot()
      : parsed.botId
        ? this.db.getBot(parsed.botId) ?? this.ensureSiriBot()
        : this.ensureSiriBot();

    // Handle commands
    if (parsed.kind === "command") {
      if (parsed.command === "status") {
        const st = this.handleStatus(targetBot.id);
        return {
          ok: true,
          status: "command",
          speech: st.speech,
          fullText: st.lastAnswer ?? st.speech,
          truncated: false,
          botId: targetBot.id,
          botName: targetBot.name,
          source: "system",
        };
      }
      if (parsed.command === "cancel") {
        await this.workerPool.cancelTurn(targetBot.id);
        return {
          ok: true,
          status: "command",
          speech: `Cancelled the active turn for ${targetBot.name}.`,
          fullText: `Cancelled active turn for ${targetBot.name}.`,
          truncated: false,
          botId: targetBot.id,
          botName: targetBot.name,
          source: "system",
        };
      }
      if (parsed.command === "new_chat") {
        await this.workerPool.invalidateBot(targetBot.id);
        this.db.updateBot(targetBot.id, { antigravity: { acpSessionId: null } });
        return {
          ok: true,
          status: "command",
          speech: `Started a new conversation with ${targetBot.name}.`,
          fullText: `Reset conversation for ${targetBot.name}.`,
          truncated: false,
          botId: targetBot.id,
          botName: targetBot.name,
          source: "system",
        };
      }
    }

    const cleanText = parsed.cleanPrompt || req.prompt.trim();
    if (req.newSession) {
      await this.workerPool.invalidateBot(targetBot.id);
      this.db.updateBot(targetBot.id, { antigravity: { acpSessionId: null } });
      const refreshed = this.db.getBot(targetBot.id);
      if (refreshed) targetBot = refreshed;
    }

    if (this.workerPool.isBotBusy(targetBot.id)) {
      return {
        ok: true,
        status: "pending",
        speech: `${targetBot.name} is still working on your previous request. Ask for status in a moment or check Antigravity Bot.`,
        fullText: `${targetBot.name} is busy with an active turn.`,
        truncated: false,
        botId: targetBot.id,
        botName: targetBot.name,
        source: "antigravity",
      };
    }

    // Persist user prompt
    const now = Date.now();
    this.db.upsertTranscriptEntry({
      id: `usr-${crypto.randomUUID()}`,
      botId: targetBot.id,
      kind: "message",
      timestampMs: now,
      payload: { role: "user", content: cleanText },
    });
    this.db.updateBot(targetBot.id, {
      lastEntryText: cleanText.replace(/\s+/g, " ").trim().slice(0, 120),
      lastActivityAt: now,
    });

    const deadlineMs = Math.max(1_000, Math.min(req.timeoutMs ?? this.defaultDeadlineMs, 22_000));

    return new Promise<SiriAskResponse>((resolve) => {
      let settled = false;
      let accumulatedOutput = "";
      let capturedApprovalId: string | undefined;

      const finish = (res: SiriAskResponse) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      const timer = setTimeout(() => {
        // Timed out before ACP turn ended -> handoff cleanly and notify via Web Push on completion
        finish({
          ok: true,
          status: "pending",
          speech: "I'm still working on that in Antigravity. I'll send a notification to your iPhone when it's ready, or ask me for status in a moment.",
          fullText: accumulatedOutput || "Working in background...",
          truncated: false,
          botId: targetBot.id,
          botName: targetBot.name,
          source: "antigravity",
        });
      }, deadlineMs);

      const onEvent = (event: SseTurnEvent) => {
        if (event.type === "text-delta") {
          accumulatedOutput += event.delta;
        } else if (event.type === "approval") {
          capturedApprovalId = event.approvalId;
          const spoken = `I need your approval to ${event.toolTitle}. Open Antigravity Bot to approve or deny it.`;
          // Notify native push immediately
          void this.pushService?.notifyAll({
            title: `Approval Needed: ${targetBot.name}`,
            body: spoken,
            botId: targetBot.id,
            approvalId: event.approvalId,
          });

          finish({
            ok: true,
            status: "needs_approval",
            speech: spoken,
            fullText: `Approval requested: ${event.toolTitle}`,
            truncated: false,
            botId: targetBot.id,
            botName: targetBot.name,
            approvalId: event.approvalId,
            source: "antigravity",
          });
        } else if (event.type === "error") {
          const spoken = formatForSpeech(event.message, 240) || "An error occurred in Antigravity.";
          finish({
            ok: false,
            status: "error",
            speech: spoken,
            fullText: event.message,
            truncated: false,
            botId: targetBot.id,
            botName: targetBot.name,
            errorCode: event.code,
            source: "antigravity",
          });
        } else if (event.type === "done") {
          const finalText = event.content ?? accumulatedOutput;
          const speech = formatForSpeech(finalText);
          const isTruncated = speech.length < finalText.trim().length && speech.includes("Full details are in");

          if (settled) {
            // Completed after Siri deadline had expired -> deliver native iOS Push!
            void this.pushService?.notifyAll({
              title: `${targetBot.name} finished`,
              body: speech,
              botId: targetBot.id,
            });
          } else {
            finish({
              ok: true,
              status: "completed",
              speech,
              fullText: finalText,
              truncated: isTruncated,
              botId: targetBot.id,
              botName: targetBot.name,
              source: "antigravity",
            });
          }
        }
      };

      // Launch ACP turn in background
      void this.workerPool
        .runTurn(targetBot, cleanText, onEvent, { originClientId: "siri-voice" })
        .catch((err) => {
          if (!settled) {
            const raw = err instanceof Error ? err.message : String(err);
            finish({
              ok: false,
              status: "error",
              speech: formatForSpeech(raw, 240) || "Antigravity encountered an error.",
              fullText: raw,
              truncated: false,
              botId: targetBot.id,
              botName: targetBot.name,
              source: "antigravity",
            });
          }
        });
    });
  }

  public handleStatus(botId?: string): SiriStatusResponse {
    const targetBot = botId ? this.db.getBot(botId) ?? this.ensureSiriBot() : this.ensureSiriBot();
    const busy = this.workerPool.isBotBusy(targetBot.id);
    const snap = this.workerPool.getActiveTurnSnapshot(targetBot.id);

    if (busy) {
      if (snap?.pendingApproval) {
        return {
          ok: true,
          botId: targetBot.id,
          botName: targetBot.name,
          busy: true,
          pendingApproval: {
            approvalId: snap.pendingApproval.approvalId,
            toolTitle: snap.pendingApproval.toolTitle,
          },
          speech: `${targetBot.name} is waiting for your approval to ${snap.pendingApproval.toolTitle}.`,
          lastAnswer: null,
          updatedAt: snap.startedAt,
        };
      }
      return {
        ok: true,
        botId: targetBot.id,
        botName: targetBot.name,
        busy: true,
        pendingApproval: null,
        speech: `${targetBot.name} is currently working on your request.`,
        lastAnswer: snap?.outputText || null,
        updatedAt: snap?.startedAt ?? Date.now(),
      };
    }

    // Inspect transcript for the latest assistant reply
    const history = this.db.listTranscript(targetBot.id);
    const lastMsg = [...history].reverse().find((h) => h.kind === "send-message");

    if (lastMsg) {
      const content = String(lastMsg.payload.content ?? "");
      const speech = formatForSpeech(content);
      return {
        ok: true,
        botId: targetBot.id,
        botName: targetBot.name,
        busy: false,
        pendingApproval: null,
        speech: speech || `Here is the latest answer from ${targetBot.name}.`,
        lastAnswer: content,
        updatedAt: lastMsg.timestampMs,
      };
    }

    return {
      ok: true,
      botId: targetBot.id,
      botName: targetBot.name,
      busy: false,
      pendingApproval: null,
      speech: `${targetBot.name} is idle and ready for a question.`,
      lastAnswer: null,
      updatedAt: null,
    };
  }
}
