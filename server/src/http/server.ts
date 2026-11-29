import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type {
  ActiveTurnSnapshot,
  AuthStatusResponse,
  DaemonHealth,
  PairingInfoResponse,
  PushNotifyRequest,
  PushNotifyResponse,
  PushStatusResponse,
  PushSubscriptionInput,
  SiriAskRequest,
  SiriSetupInfo,
  SseTurnEvent,
  SyncDeltaResponse,
  SyncStreamEvent,
} from "../../../shared/types.js";
import type { ApprovalBroker } from "../acp/approvalBroker.js";
import type { ModelCatalogService } from "../acp/modelCatalog.js";
import type { AgyWorkerPool } from "../acp/workerPool.js";
import {
  isDirectLocalhostRequest,
  type PairingAuthService,
} from "../auth/pairingAuth.js";
import type { MemoryGovernor } from "../capacity/memoryGovernor.js";
import {
  canonicalizeWorkspacePath,
  MAX_CONCURRENT_WORKERS,
  WEB_DIST_DIR,
  WORKER_IDLE_TIMEOUT_MS,
} from "../config.js";
import type { BotDatabase } from "../db/database.js";
import { getLanEndpoints } from "../network/lanInfo.js";
import { WebPushService } from "../push/webPush.js";
import {
  generateAskAntigravityShortcutXml,
  generateAskGeminiShortcutXml,
  generateChatLoopShortcutXml,
  materializeShortcutFile,
} from "../siri/shortcutBuilder.js";
import { SiriBridgeService, SIRI_BOT_ID } from "../siri/siriBridge.js";
import { SiriRateLimiter } from "../siri/siriRateLimit.js";
import { loadTunnelConfig, saveTunnelConfig } from "../service/cloudflared.js";
import { SyncHub } from "../sync/syncHub.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export interface AppServerDeps {
  db: BotDatabase;
  auth: PairingAuthService;
  workerPool: AgyWorkerPool;
  approvalBroker: ApprovalBroker;
  modelCatalog: ModelCatalogService;
  memoryGovernor: MemoryGovernor;
  syncHub?: SyncHub;
  pushService?: WebPushService;
  siriBridge?: SiriBridgeService;
  rateLimiter?: SiriRateLimiter;
  port: number;
  webDistDir?: string;
  keepAwakeActive?: boolean;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function getClientIp(req: IncomingMessage): string {
  const cfIp = req.headers["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp.trim()) {
    return cfIp.trim();
  }
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket?.remoteAddress ?? "unknown";
}

async function readJsonBody<T = Record<string, unknown>>(
  req: IncomingMessage,
  maxBytes: number = 1024 * 1024,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("Request body too large"));
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8")) as T);
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });

    req.on("error", reject);
  });
}

function writeSseEvent(res: ServerResponse, event: SseTurnEvent | SyncStreamEvent): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function collectActiveTurns(
  db: BotDatabase,
  workerPool: AgyWorkerPool,
): Record<string, ActiveTurnSnapshot> {
  const bots = db.listBots();
  const activeTurns: Record<string, ActiveTurnSnapshot> = {};
  for (const bot of bots) {
    const snap = workerPool.getActiveTurnSnapshot(bot.id);
    if (snap) activeTurns[bot.id] = snap;
  }
  return activeTurns;
}

export function createAppServer(deps: AppServerDeps): http.Server {
  const startedAt = Date.now();
  const webDistDir = deps.webDistDir ?? WEB_DIST_DIR;
  const syncHub = deps.syncHub ?? new SyncHub(() => deps.db.getSyncRev());
  syncHub.setSyncRevReader(() => deps.db.getSyncRev());
  const pushService = deps.pushService ?? new WebPushService({ db: deps.db });
  const siriBridge = deps.siriBridge ?? new SiriBridgeService({
    db: deps.db,
    workerPool: deps.workerPool,
    approvalBroker: deps.approvalBroker,
    pushService,
  });
  const rateLimiter = deps.rateLimiter ?? new SiriRateLimiter();
  const resolvedDeps = { ...deps, syncHub, pushService, siriBridge, rateLimiter };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      const pathname = url.pathname;
      const method = (req.method ?? "GET").toUpperCase();

      if (pathname.startsWith("/api/")) {
        await handleApiRequest(req, res, method, pathname, url, resolvedDeps, startedAt);
        return;
      }

      serveStaticFile(req, res, pathname, webDistDir);
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : "Internal server error",
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  server.once("close", () => {
    if (!deps.syncHub) {
      syncHub.closeAll();
    }
  });

  return server;
}

async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  url: URL,
  deps: AppServerDeps & {
    syncHub: SyncHub;
    pushService: WebPushService;
    siriBridge: SiriBridgeService;
    rateLimiter: SiriRateLimiter;
  },
  startedAt: number,
): Promise<void> {
  const { db, auth, workerPool, approvalBroker, modelCatalog, memoryGovernor, syncHub, port } =
    deps;

  // 1. Public Auth Endpoints
  if (method === "GET" && pathname === "/api/auth/status") {
    const status = auth.validateRequest(req);
    const endpoints = getLanEndpoints(port, auth.getCredentials().bootstrapToken);
    const tunnelCfg = loadTunnelConfig();
    const body: AuthStatusResponse = {
      authenticated: status.authenticated,
      isLocalhost: status.isLocalhost,
      tailscaleUrl: endpoints.tailscaleUrl,
      publicUrl: tunnelCfg.publicUrl,
    };
    sendJson(res, 200, body);
    return;
  }

  if (method === "POST" && pathname === "/api/auth/pair") {
    const body = await readJsonBody<{ pin?: string; bootstrapToken?: string }>(req);
    const clientIp = getClientIp(req);
    const result = body.bootstrapToken
      ? auth.authenticateBootstrap(body.bootstrapToken, clientIp)
      : auth.authenticatePin(body.pin ?? "", clientIp);

    if (!result.ok) {
      const status = result.code === "E_PAIR_RATE_LIMITED" ? 429 : 401;
      sendJson(res, status, result);
      return;
    }

    const cookieHeader = auth.buildSetCookieHeader(result.cookieValue, req);
    sendJson(res, 200, { ok: true }, { "Set-Cookie": cookieHeader });
    return;
  }

  // Siri Voice API routes (Protected by siriToken Bearer or localhost or PWA cookie + rate limiter)
  const clientIp = getClientIp(req);
  if (pathname.startsWith("/api/siri/")) {
    if (pathname === "/api/siri/ask" && method === "POST") {
      const siriAuth = auth.validateSiriBearer(req, clientIp);
      if (!siriAuth.authenticated) {
        sendJson(res, 401, { error: "Siri Bearer authorization required" });
        return;
      }
      const limit = deps.rateLimiter?.checkLimit(clientIp);
      if (limit?.limited) {
        sendJson(res, 429, { error: "Siri rate limit exceeded", retryAfterSec: limit.retryAfterSec });
        return;
      }
      const body = await readJsonBody<SiriAskRequest>(req);
      const answer = await deps.siriBridge.handleAsk(body);
      sendJson(res, 200, answer);
      return;
    }

    if (pathname === "/api/siri/status" && method === "GET") {
      const siriAuth = auth.validateSiriBearer(req, clientIp);
      if (!siriAuth.authenticated) {
        sendJson(res, 401, { error: "Siri Bearer authorization required" });
        return;
      }
      const botId = url.searchParams.get("botId") ?? undefined;
      const status = deps.siriBridge.handleStatus(botId);
      sendJson(res, 200, status);
      return;
    }

    // Localhost only for setup, config patch, token rotate
    if (pathname === "/api/siri/setup" && method === "GET") {
      if (!isDirectLocalhostRequest(req)) {
        sendJson(res, 403, { error: "Siri setup details are only visible on localhost" });
        return;
      }
      const siriToken = auth.getSiriToken();
      const tunnelCfg = loadTunnelConfig();
      const endpoints = getLanEndpoints(port, auth.getCredentials().bootstrapToken);
      const publicUrl = tunnelCfg.publicUrl;
      const preferredBaseUrl = publicUrl ?? endpoints.tailscaleUrl ?? endpoints.ipUrl;

      const setupInfo: SiriSetupInfo = {
        siriToken,
        publicUrl,
        preferredBaseUrl,
        endpoints: {
          askUrl: `${preferredBaseUrl}/api/siri/ask`,
          statusUrl: `${preferredBaseUrl}/api/siri/status`,
          pwaUrl: `${preferredBaseUrl}/`,
        },
        geminiFallbackModel: "gemini-3.8-flash",
        siriBotId: SIRI_BOT_ID,
        shortcuts: [
          {
            slug: "ask-antigravity",
            name: "Ask Antigravity",
            description: "Primary Antigravity ACP on Mac with automatic Gemini fallback when Mac is asleep",
            downloadUrl: `/api/siri/shortcuts/ask-antigravity.shortcut`,
          },
          {
            slug: "ask-gemini",
            name: "Ask Gemini",
            description: "Ultra-fast direct Q&A via gemini-3.8-flash without waking Mac ACP workers",
            downloadUrl: `/api/siri/shortcuts/ask-gemini.shortcut`,
          },
          {
            slug: "chat-with-antigravity",
            name: "Chat with Antigravity",
            description: "Hands-free conversational loop for Antigravity with offline Gemini fallback",
            downloadUrl: `/api/siri/shortcuts/chat-with-antigravity.shortcut`,
          },
        ],
        signingSupported: process.platform === "darwin",
      };
      sendJson(res, 200, setupInfo);
      return;
    }

    if (pathname === "/api/siri/config" && method === "PATCH") {
      if (!isDirectLocalhostRequest(req)) {
        sendJson(res, 403, { error: "Only localhost can modify Siri config" });
        return;
      }
      const body = await readJsonBody<{ publicUrl?: string | null }>(req);
      const cfg = loadTunnelConfig();
      cfg.publicUrl = body.publicUrl ? body.publicUrl.trim().replace(/\/+$/, "") : null;
      saveTunnelConfig(cfg);
      sendJson(res, 200, { ok: true, config: cfg });
      return;
    }

    if (pathname === "/api/siri/token/rotate" && method === "POST") {
      if (!isDirectLocalhostRequest(req)) {
        sendJson(res, 403, { error: "Only localhost can rotate Siri token" });
        return;
      }
      const nextToken = auth.rotateSiriToken();
      sendJson(res, 200, { ok: true, siriToken: nextToken });
      return;
    }

    const shortcutMatch = pathname.match(/^\/api\/siri\/shortcuts\/([a-z-]+)\.shortcut$/);
    if (shortcutMatch && method === "GET") {
      const siriAuth = auth.validateSiriBearer(req, clientIp);
      if (!siriAuth.authenticated && !isDirectLocalhostRequest(req)) {
        sendJson(res, 401, { error: "Authentication required to download shortcuts" });
        return;
      }
      const slug = shortcutMatch[1];
      const tunnelCfg = loadTunnelConfig();
      const endpoints = getLanEndpoints(port, auth.getCredentials().bootstrapToken);
      const baseUrl = tunnelCfg.publicUrl ?? endpoints.tailscaleUrl ?? endpoints.ipUrl;
      const siriToken = auth.getSiriToken();

      let xml = "";
      let filename = "Shortcut.shortcut";
      if (slug === "ask-antigravity") {
        xml = generateAskAntigravityShortcutXml({ baseUrl, siriToken });
        filename = "Ask Antigravity.shortcut";
      } else if (slug === "ask-gemini") {
        xml = generateAskGeminiShortcutXml();
        filename = "Ask Gemini.shortcut";
      } else if (slug === "chat-with-antigravity") {
        xml = generateChatLoopShortcutXml({ baseUrl, siriToken });
        filename = "Chat with Antigravity.shortcut";
      } else {
        sendJson(res, 404, { error: "Shortcut not found" });
        return;
      }

      const materialized = await materializeShortcutFile(xml);
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${encodeURIComponent(filename)}"`,
        "Content-Length": materialized.data.length,
        "Cache-Control": "no-store",
      });
      res.end(materialized.data);
      return;
    }
  }

  // Enforce authentication for all remaining /api/* routes
  const authCheck = auth.validateRequest(req);
  if (!authCheck.authenticated) {
    sendJson(res, 401, { error: "Authentication required" });
    return;
  }

  if (method === "GET" && pathname === "/api/auth/pairing") {
    if (!isDirectLocalhostRequest(req)) {
      sendJson(res, 403, { error: "Pairing details are only visible on localhost" });
      return;
    }
    const creds = auth.getCredentials();
    const payload: PairingInfoResponse = {
      pin: creds.pin,
      bootstrapToken: creds.bootstrapToken,
      endpoints: getLanEndpoints(port, creds.bootstrapToken),
    };
    sendJson(res, 200, payload);
    return;
  }

  if (method === "POST" && pathname === "/api/auth/rotate") {
    const creds = auth.rotateCredentials();
    const payload: PairingInfoResponse = {
      pin: creds.pin,
      bootstrapToken: creds.bootstrapToken,
      endpoints: getLanEndpoints(port, creds.bootstrapToken),
    };
    sendJson(res, 200, payload);
    return;
  }

  // 2. Health & Models
  if (method === "GET" && pathname === "/api/health") {
    const memCheck = memoryGovernor.checkHeadroom();
    const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    const health: DaemonHealth = {
      ok: true,
      pid: process.pid,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      rssMb,
      agyVersion: await modelCatalog.getVersion(),
      activeWorkers: workerPool.getActiveWorkerCount(),
      maxConcurrentWorkers: MAX_CONCURRENT_WORKERS,
      workerIdleTimeoutMs: WORKER_IDLE_TIMEOUT_MS,
      memoryHeadroomMb: memCheck.headroomMb,
      minMemoryHeadroomMb: memCheck.minHeadroomMb,
      keepAwakeActive: deps.keepAwakeActive,
    };
    sendJson(res, 200, health);
    return;
  }

  if (method === "GET" && pathname === "/api/models") {
    const refresh = url.searchParams.get("refresh") === "1";
    const models = await modelCatalog.listModels(refresh);
    sendJson(res, 200, { models });
    return;
  }

  // 3. Multi-Device Incremental Sync & Real-Time SSE Stream
  if (method === "GET" && pathname === "/api/sync/changes") {
    const rawSince = url.searchParams.get("sinceRev");
    const sinceRev = rawSince ? Number(rawSince) : 0;
    const changes = db.listTranscriptChangesSince(sinceRev);
    const payload: SyncDeltaResponse = {
      syncRev: changes.syncRev,
      fullReset: changes.fullReset,
      bots: db.listBots(),
      updatedEntries: changes.updatedEntries,
      clearedBotIds: changes.clearedBotIds,
      activeTurns: collectActiveTurns(db, workerPool),
    };
    sendJson(res, 200, payload);
    return;
  }

  if (method === "GET" && pathname === "/api/sync/stream") {
    const clientId = url.searchParams.get("clientId") || `client-${crypto.randomUUID()}`;
    req.socket?.setNoDelay(true);
    req.socket?.setKeepAlive(true, 15_000);

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform, private",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    writeSseEvent(res, { type: "hello", syncRev: db.getSyncRev() });

    const unsubscribe = syncHub.subscribe({
      clientId,
      send: (event) => {
        writeSseEvent(res, event);
      },
      close: () => {
        if (!res.writableEnded) res.end();
      },
    });

    req.on("close", () => {
      unsubscribe();
    });
    return;
  }

  // 4. Bots CRUD & Transcript Hydration
  if (method === "GET" && pathname === "/api/bots") {
    const bots = db.listBots();
    const transcripts = db.listAllTranscripts();
    const activeTurns = collectActiveTurns(db, workerPool);
    const syncRev = db.getSyncRev();
    sendJson(res, 200, { syncRev, bots, transcripts, activeTurns });
    return;
  }

  if (method === "POST" && pathname === "/api/bots") {
    const body = await readJsonBody<{
      name?: string;
      title?: string;
      description?: string;
      systemPrompt?: string;
      modelId?: string | null;
      permissionPolicy?: "ask" | "accept-edits" | "auto";
      workspacePath?: string;
      sandboxEnabled?: boolean;
      isolatedMode?: boolean;
    }>(req);

    if (!body.name || !body.name.trim()) {
      sendJson(res, 400, { error: "Bot name is required" });
      return;
    }

    const workspacePath = body.workspacePath?.trim()
      ? canonicalizeWorkspacePath(body.workspacePath)
      : undefined;

    const bot = db.createBot({
      name: body.name,
      title: body.title,
      description: body.description,
      systemPrompt: body.systemPrompt,
      modelId: body.modelId,
      permissionPolicy: body.permissionPolicy,
      workspacePath,
      sandboxEnabled: body.sandboxEnabled,
      isolatedMode: body.isolatedMode,
    });
    syncHub.publishBotUpsert(bot, db.getSyncRev());
    sendJson(res, 201, { bot });
    return;
  }

  const botMatch = pathname.match(/^\/api\/bots\/([^/]+)$/);
  if (botMatch) {
    const botId = decodeURIComponent(botMatch[1]);
    if (method === "PATCH") {
      const existing = db.getBot(botId);
      if (!existing) {
        sendJson(res, 404, { error: "Bot not found" });
        return;
      }

      const body = await readJsonBody<Record<string, unknown>>(req);
      const agyPatch = (body.antigravity ?? {}) as Record<string, unknown>;
      let workspacePath = agyPatch.workspacePath as string | undefined;
      if (typeof workspacePath === "string" && workspacePath.trim()) {
        workspacePath = canonicalizeWorkspacePath(workspacePath);
      }

      const updated = db.updateBot(botId, {
        name: typeof body.name === "string" ? body.name : undefined,
        title: typeof body.title === "string" ? body.title : undefined,
        description: typeof body.description === "string" ? body.description : undefined,
        avatarModel:
          body.avatarModel && typeof body.avatarModel === "object"
            ? (body.avatarModel as any)
            : undefined,
        isPinned: typeof body.isPinned === "boolean" ? body.isPinned : undefined,
        isHidden: typeof body.isHidden === "boolean" ? body.isHidden : undefined,
        hasUnread: typeof body.hasUnread === "boolean" ? body.hasUnread : undefined,
        unreadCount: typeof body.unreadCount === "number" ? body.unreadCount : undefined,
        antigravity: {
          ...(typeof agyPatch.systemPrompt === "string"
            ? { systemPrompt: agyPatch.systemPrompt }
            : {}),
          ...(agyPatch.modelId === null || typeof agyPatch.modelId === "string"
            ? { modelId: agyPatch.modelId }
            : {}),
          ...(typeof agyPatch.permissionPolicy === "string"
            ? { permissionPolicy: agyPatch.permissionPolicy as any }
            : {}),
          ...(workspacePath ? { workspacePath } : {}),
          ...(typeof agyPatch.sandboxEnabled === "boolean"
            ? { sandboxEnabled: agyPatch.sandboxEnabled }
            : {}),
          ...(typeof agyPatch.isolatedMode === "boolean"
            ? { isolatedMode: agyPatch.isolatedMode }
            : {}),
        },
      });

      const needsRespawn =
        (workspacePath && workspacePath !== existing.antigravity.workspacePath) ||
        (typeof agyPatch.sandboxEnabled === "boolean" &&
          agyPatch.sandboxEnabled !== existing.antigravity.sandboxEnabled) ||
        (typeof agyPatch.isolatedMode === "boolean" &&
          agyPatch.isolatedMode !== existing.antigravity.isolatedMode) ||
        (typeof agyPatch.systemPrompt === "string" &&
          agyPatch.systemPrompt !== existing.antigravity.systemPrompt);

      if (needsRespawn) {
        await workerPool.invalidateBot(botId);
        db.updateBot(botId, { antigravity: { acpSessionId: null } });
      }

      const finalBot = db.getBot(botId) ?? updated;
      if (finalBot) {
        syncHub.publishBotUpsert(finalBot, db.getSyncRev());
      }
      sendJson(res, 200, { bot: finalBot });
      return;
    }

    if (method === "DELETE") {
      await workerPool.invalidateBot(botId);
      const deleted = db.deleteBot(botId);
      if (deleted) {
        syncHub.publishBotDelete(botId, db.getSyncRev());
      }
      sendJson(res, deleted ? 200 : 404, { ok: deleted });
      return;
    }
  }

  // 5. Reset Session
  const resetMatch = pathname.match(/^\/api\/bots\/([^/]+)\/reset-session$/);
  if (method === "POST" && resetMatch) {
    const botId = decodeURIComponent(resetMatch[1]);
    const bot = db.getBot(botId);
    if (!bot) {
      sendJson(res, 404, { error: "Bot not found" });
      return;
    }
    const body = await readJsonBody<{ clearTranscript?: boolean }>(req);
    await workerPool.invalidateBot(botId);
    db.updateBot(botId, { antigravity: { acpSessionId: null } });
    if (body.clearTranscript) {
      const clearRev = db.clearTranscript(botId);
      syncHub.publishTranscriptClear(botId, clearRev);
    }
    const finalBot = db.getBot(botId);
    if (finalBot) {
      syncHub.publishBotUpsert(finalBot, db.getSyncRev());
    }
    sendJson(res, 200, { ok: true, bot: finalBot });
    return;
  }

  // 6. Run Turn (SSE Stream)
  const turnsMatch = pathname.match(/^\/api\/bots\/([^/]+)\/turns$/);
  if (method === "POST" && turnsMatch) {
    const botId = decodeURIComponent(turnsMatch[1]);
    const bot = db.getBot(botId);
    if (!bot) {
      sendJson(res, 404, { error: "Bot not found" });
      return;
    }
    if (workerPool.isBotBusy(botId)) {
      sendJson(res, 409, { error: "Bot is already replying" });
      return;
    }

    const body = await readJsonBody<{ text?: string; clientMessageId?: string }>(req);
    const text = (body.text ?? "").trim();
    if (!text) {
      sendJson(res, 400, { error: "Message text is required" });
      return;
    }

    const originClientIdHeader = req.headers["x-client-id"];
    const originClientId =
      typeof originClientIdHeader === "string" && originClientIdHeader.trim()
        ? originClientIdHeader.trim()
        : undefined;

    const now = Date.now();
    const { entry: userEntry, syncRev } = db.upsertTranscriptEntry({
      id: body.clientMessageId || `usr-${crypto.randomUUID()}`,
      botId,
      kind: "message",
      timestampMs: now,
      payload: {
        role: "user",
        content: text,
      },
    });
    const updatedBot = db.updateBot(botId, {
      lastEntryText: text.replace(/\s+/g, " ").trim().slice(0, 120),
      lastActivityAt: now,
    });
    syncHub.publishTranscriptUpsert(userEntry, syncRev);
    if (updatedBot) {
      syncHub.publishBotUpsert(updatedBot, db.getSyncRev());
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    await workerPool.runTurn(
      bot,
      text,
      (event) => {
        writeSseEvent(res, event);
      },
      { originClientId },
    );

    if (!res.writableEnded) res.end();
    return;
  }

  // 7. Re-attach to Active Turn SSE (for Mobile wake/reconnect)
  const eventsMatch = pathname.match(/^\/api\/bots\/([^/]+)\/events$/);
  if (method === "GET" && eventsMatch) {
    const botId = decodeURIComponent(eventsMatch[1]);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const sub = workerPool.subscribeToActiveTurn(botId, (event) => {
      writeSseEvent(res, event);
      if (event.type === "done" || event.type === "error") {
        sub?.unsubscribe();
        if (!res.writableEnded) res.end();
      }
    });

    if (!sub) {
      writeSseEvent(res, { type: "done" });
      res.end();
      return;
    }

    for (const pastEvent of sub.replay) {
      writeSseEvent(res, pastEvent);
    }

    req.on("close", () => {
      sub.unsubscribe();
    });
    return;
  }

  // 8. Cancel Turn
  const cancelMatch = pathname.match(/^\/api\/bots\/([^/]+)\/cancel$/);
  if (method === "POST" && cancelMatch) {
    const botId = decodeURIComponent(cancelMatch[1]);
    await workerPool.cancelTurn(botId);
    sendJson(res, 200, { ok: true });
    return;
  }

  // 9. Resolve Approval Card
  const approvalMatch = pathname.match(/^\/api\/approvals\/([^/]+)$/);
  if (method === "POST" && approvalMatch) {
    const approvalId = decodeURIComponent(approvalMatch[1]);
    const body = await readJsonBody<{ optionId?: string; cancelled?: boolean }>(req);
    const resolved = approvalBroker.resolveApproval(approvalId, body);
    if (!resolved) {
      sendJson(res, 404, { error: "Approval not found or already resolved" });
      return;
    }
    sendJson(res, 200, { ok: true, decision: resolved.decision });
    return;
  }

  // 10. Native iOS Web Push Subscriptions & Notifications
  if (method === "GET" && pathname === "/api/push/status") {
    const subs = db.listPushSubscriptions();
    const body: PushStatusResponse = {
      enabled: true,
      hasSubscriptions: subs.length > 0,
      subscriptionCount: subs.length,
      vapidPublicKey: deps.pushService.getPublicKey(),
    };
    sendJson(res, 200, body);
    return;
  }

  if (method === "POST" && pathname === "/api/push/subscribe") {
    const body = await readJsonBody<PushSubscriptionInput>(req);
    if (!body.endpoint || !body.keys?.p256dh || !body.keys?.auth) {
      sendJson(res, 400, { error: "Invalid push subscription object" });
      return;
    }
    const rec = db.upsertPushSubscription(body);
    sendJson(res, 200, { ok: true, subscription: rec });
    return;
  }

  if (method === "DELETE" && pathname === "/api/push/subscribe") {
    const body = await readJsonBody<{ endpoint?: string }>(req);
    if (body.endpoint) {
      db.deletePushSubscription(body.endpoint);
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === "POST" && pathname === "/api/push/notify") {
    // Only direct localhost OR authenticated PWA cookie can trigger manual push (never plain siriToken)
    const isLocalhost = isDirectLocalhostRequest(req);
    const pwaAuth = auth.validateRequest(req);
    if (!isLocalhost && !pwaAuth.authenticated) {
      sendJson(res, 403, { error: "Only localhost or authenticated web sessions can broadcast push notifications" });
      return;
    }
    const body = await readJsonBody<PushNotifyRequest>(req);
    if (!body.title || !body.body) {
      sendJson(res, 400, { error: "title and body are required" });
      return;
    }
    const result = await deps.pushService.notifyAll(body);
    sendJson(res, 200, result);
    return;
  }

  sendJson(res, 404, { error: "API route not found" });
}

function serveStaticFile(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  webDistDir: string,
): void {
  if (!fs.existsSync(webDistDir)) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Frontend bundle not built yet. Run `npm run build`.");
    return;
  }

  const safePath = pathname === "/" ? "/index.html" : pathname;
  const resolved = path.resolve(webDistDir, `.${safePath}`);
  let targetFile = resolved;

  if (!resolved.startsWith(webDistDir) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    // SPA fallback for client routes
    targetFile = path.join(webDistDir, "index.html");
  }

  const ext = path.extname(targetFile).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  const stat = fs.statSync(targetFile);
  const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304);
    res.end();
    return;
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": stat.size,
    ETag: etag,
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
  });
  fs.createReadStream(targetFile).pipe(res);
}
