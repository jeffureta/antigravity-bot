#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import QRCode from "qrcode";
import { PowerAssertionGuard } from "./service/powerGuard.js";
import {
  addTunnelRoute,
  getTunnelStatus,
  loadTunnelConfig,
  removeTunnelRoute,
  saveTunnelConfig,
} from "./service/cloudflared.js";
import { WebPushService } from "./push/webPush.js";
import { SiriBridgeService, SIRI_BOT_ID } from "./siri/siriBridge.js";
import {
  generateAskAntigravityShortcutXml,
  generateAskGeminiShortcutXml,
  generateChatLoopShortcutXml,
  materializeShortcutFile,
} from "./siri/shortcutBuilder.js";
import { ApprovalBroker } from "./acp/approvalBroker.js";
import { ModelCatalogService } from "./acp/modelCatalog.js";
import { AgyWorkerPool } from "./acp/workerPool.js";
import { PairingAuthService } from "./auth/pairingAuth.js";
import { MemoryGovernor } from "./capacity/memoryGovernor.js";
import { DEFAULT_PORT, ensureDirSecure, getAppPaths } from "./config.js";
import { BotDatabase } from "./db/database.js";
import { createAppServer } from "./http/server.js";
import { getLanEndpoints } from "./network/lanInfo.js";
import { SyncHub } from "./sync/syncHub.js";
import {
  getLaunchAgentStatus,
  installLaunchAgent,
  readServiceLogs,
  restartLaunchAgent,
  rotateLogIfNeeded,
  startLaunchAgent,
  stopLaunchAgent,
  uninstallLaunchAgent,
} from "./service/launchd.js";

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

async function runStart(args: string[]): Promise<void> {
  const portRaw = parseFlagValue(args, "--port");
  const port = portRaw ? parseInt(portRaw, 10) : DEFAULT_PORT;
  const isDaemon = args.includes("--daemon");
  const noKeepAwake = args.includes("--no-keep-awake");

  const paths = getAppPaths();
  ensureDirSecure(paths.configDir);
  ensureDirSecure(paths.workspacesDir);

  if (isDaemon) {
    rotateLogIfNeeded(paths.logPath);
  }

  const powerGuard = new PowerAssertionGuard({
    enabled: isDaemon && !noKeepAwake,
    platform: process.platform,
    targetPid: process.pid,
  });

  const db = new BotDatabase(paths.dbPath, paths.workspacesDir);
  const auth = new PairingAuthService(paths.pairingPath);
  const approvalBroker = new ApprovalBroker();
  const memoryGovernor = new MemoryGovernor();
  const modelCatalog = new ModelCatalogService();
  const syncHub = new SyncHub(() => db.getSyncRev());
  const workerPool = new AgyWorkerPool({
    db,
    approvalBroker,
    memoryGovernor,
    syncHub,
  });

  const server = createAppServer({
    db,
    auth,
    workerPool,
    approvalBroker,
    modelCatalog,
    memoryGovernor,
    syncHub,
    port,
    keepAwakeActive: powerGuard.isActive(),
  });

  await new Promise<void>((resolve) => {
    server.listen(port, "0.0.0.0", () => resolve());
  });

  const creds = auth.getCredentials();
  const endpoints = getLanEndpoints(port, creds.bootstrapToken);
  console.log(
    `[antigravity-bot] Listening on http://127.0.0.1:${port} | LAN: ${endpoints.ipUrl} | mDNS: ${endpoints.mDnsUrl}${
      endpoints.tailscaleUrl ? ` | Tailscale: ${endpoints.tailscaleUrl}` : ""
    }`,
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("[antigravity-bot] Shutting down cleanly...");
    powerGuard.release();
    syncHub.closeAll();
    await workerPool.shutdownAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

async function runPair(args: string[]): Promise<void> {
  const portRaw = parseFlagValue(args, "--port");
  const port = portRaw ? parseInt(portRaw, 10) : DEFAULT_PORT;
  const paths = getAppPaths();
  const auth = new PairingAuthService(paths.pairingPath);
  const creds = args.includes("--rotate") ? auth.rotateCredentials() : auth.getCredentials();
  const endpoints = getLanEndpoints(port, creds.bootstrapToken);

  console.log("\n========================================================");
  console.log("           ANTIGRAVITY BOT — PHONE PAIRING");
  console.log("========================================================\n");
  console.log(`  Wi-Fi LAN URL:    ${endpoints.ipUrl}`);
  console.log(`  mDNS (.local):    ${endpoints.mDnsUrl}`);
  if (endpoints.tailscaleUrl) {
    console.log(`  Tailscale HTTPS:  ${endpoints.tailscaleUrl}`);
  }
  console.log(`  6-Digit PIN:      ${creds.pin}`);
  console.log(`  Pairing URL:      ${endpoints.pairingUrl}\n`);

  const qrText = await QRCode.toString(endpoints.pairingUrl, {
    type: "terminal",
    small: true,
  });
  console.log(qrText);
}

async function runSiri(args: string[]): Promise<void> {
  const sub = args[0] ?? "setup";
  const paths = getAppPaths();
  const auth = new PairingAuthService(paths.pairingPath);

  if (sub === "setup") {
    const urlFlag = parseFlagValue(args, "--url");
    const outFlag = parseFlagValue(args, "--out");
    const portRaw = parseFlagValue(args, "--port");
    const port = portRaw ? parseInt(portRaw, 10) : DEFAULT_PORT;

    const tunnelCfg = loadTunnelConfig();
    if (urlFlag) {
      tunnelCfg.publicUrl = urlFlag.trim().replace(/\/+$/, "");
      saveTunnelConfig(tunnelCfg);
    }

    const siriToken = auth.getSiriToken();
    const endpoints = getLanEndpoints(port, auth.getCredentials().bootstrapToken);
    const baseUrl = tunnelCfg.publicUrl ?? endpoints.tailscaleUrl ?? endpoints.ipUrl;
    const outDir = outFlag ? path.resolve(outFlag) : paths.shortcutsDir;
    fs.mkdirSync(outDir, { recursive: true });

    // Generate and write all 3 signed .shortcut files
    const shortcuts = [
      {
        slug: "ask-antigravity",
        file: "Ask Antigravity.shortcut",
        xml: generateAskAntigravityShortcutXml({ baseUrl, siriToken }),
      },
      {
        slug: "ask-gemini",
        file: "Ask Gemini.shortcut",
        xml: generateAskGeminiShortcutXml(),
      },
      {
        slug: "chat-with-antigravity",
        file: "Chat with Antigravity.shortcut",
        xml: generateChatLoopShortcutXml({ baseUrl, siriToken }),
      },
    ];

    console.log("\n========================================================");
    console.log("       ANTIGRAVITY BOT — SIRI VOICE INTERFACE SETUP");
    console.log("========================================================\n");
    console.log(`  Cloudflare Public URL:  ${tunnelCfg.publicUrl ?? "None (pass --url https://...)"}`);
    console.log(`  Preferred Voice URL:    ${baseUrl}`);
    console.log(`  Siri Bearer Token:      ${siriToken}`);
    console.log(`  Ask Voice Endpoint:     ${baseUrl}/api/siri/ask`);
    console.log(`  Status Endpoint:        ${baseUrl}/api/siri/status`);
    console.log(`  Shortcuts Export Dir:   ${outDir}\n`);

    for (const sc of shortcuts) {
      const materialized = await materializeShortcutFile(sc.xml);
      const dest = path.join(outDir, sc.file);
      fs.writeFileSync(dest, materialized.data);
      console.log(`  ✓ Generated: ${sc.file} ${materialized.isSigned ? "(Signed)" : ""}`);
    }

    console.log("\n  Next Steps on iPhone SE (2022):");
    console.log("  1. AirDrop the 3 .shortcut files to your iPhone.");
    console.log("  2. When prompted on import, paste your Gemini API Key.");
    console.log("  3. Say: 'Hey Siri, Ask Antigravity' or assign to Back Tap!");
    console.log("========================================================\n");
    return;
  }

  if (sub === "rotate") {
    const nextToken = auth.rotateSiriToken();
    console.log(`Rotated Siri Bearer Token: ${nextToken}`);
    console.log(`Run "agybot siri setup" to refresh your exported .shortcut files.`);
    return;
  }

  if (sub === "test") {
    const prompt = args[1] ?? "What is 2 plus 2?";
    const portRaw = parseFlagValue(args, "--port");
    const port = portRaw ? parseInt(portRaw, 10) : DEFAULT_PORT;
    const siriToken = auth.getSiriToken();

    console.log(`Testing Siri ask endpoint (port ${port}): "${prompt}"...`);
    const start = Date.now();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/siri/ask`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${siriToken}`,
        },
        body: JSON.stringify({ prompt }),
      });
      const data = await res.json();
      const elapsed = Date.now() - start;
      console.log(`\nResponse (${res.status}, ${elapsed}ms):`);
      console.log(JSON.stringify(data, null, 2));
    } catch (err) {
      console.error("Test failed:", err instanceof Error ? err.message : String(err));
    }
    return;
  }

  console.error(`Unknown siri command: ${sub}`);
}

async function runNotify(args: string[]): Promise<void> {
  const title = args[0];
  const body = args[1];
  if (!title || !body) {
    console.log(`Usage: agybot notify "<title>" "<body>" [--bot <id>] [--port 4180]`);
    return;
  }
  const botId = parseFlagValue(args, "--bot");
  const portRaw = parseFlagValue(args, "--port");
  const port = portRaw ? parseInt(portRaw, 10) : DEFAULT_PORT;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/push/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, body, botId }),
    });
    const data = await res.json();
    console.log(`Delivered notification to iPhone SE:`, data);
  } catch (err) {
    console.error("Notify failed:", err instanceof Error ? err.message : String(err));
  }
}

async function runTunnel(args: string[]): Promise<void> {
  const sub = args[0] ?? "status";
  const configPath = getAppPaths().tunnelConfigPath;

  if (sub === "status") {
    const status = getTunnelStatus();
    console.log("\n========================================================");
    console.log("       ANTIGRAVITY BOT — CLOUDFLARE TUNNEL HUB");
    console.log("========================================================");
    console.log(`  State:            ${status.running ? "● Running" : status.installed ? "○ Stopped" : "Uninstalled"}`);
    console.log(`  PID:              ${status.pid ?? "-"}`);
    console.log(`  Tunnel Name:      ${status.tunnelName ?? "-"}`);
    console.log(`  Public URL:       ${status.publicUrl ?? "None"}`);
    console.log(`  Memory (RSS):     ${status.rssMb ? `${status.rssMb} MB` : "-"}`);
    console.log(`  CPU:              ${status.cpuPercent ? `${status.cpuPercent}%` : "-"}`);
    console.log(`  Routes:`);
    for (const r of status.routes) {
      console.log(`    - https://${r.hostname} -> http://127.0.0.1:${r.port}`);
    }
    console.log("========================================================\n");
    return;
  }

  if (sub === "route") {
    const action = args[1];
    if (action === "add") {
      const hostname = args[2];
      const portRaw = args[3];
      if (!hostname || !portRaw) {
        console.log(`Usage: agybot tunnel route add <hostname> <port>`);
        return;
      }
      const port = parseInt(portRaw, 10);
      addTunnelRoute(configPath, { hostname, port });
      console.log(`Added tunnel route: https://${hostname} -> http://127.0.0.1:${port}`);
      console.log(`Restart tunnel LaunchAgent to apply: agybot tunnel restart`);
      return;
    }
    if (action === "remove") {
      const hostname = args[2];
      if (!hostname) {
        console.log(`Usage: agybot tunnel route remove <hostname>`);
        return;
      }
      removeTunnelRoute(configPath, hostname);
      console.log(`Removed route for: ${hostname}`);
      return;
    }
  }

  console.log(`Usage: agybot tunnel <status | route add <host> <port> | route remove <host>>`);
}

async function runService(args: string[]): Promise<void> {
  const sub = args[0] ?? "status";
  const portRaw = parseFlagValue(args, "--port");
  const port = portRaw ? parseInt(portRaw, 10) : DEFAULT_PORT;

  switch (sub) {
    case "install": {
      const force = args.includes("--force");
      const plistPath = installLaunchAgent(port, { force });
      console.log(`Installed & started LaunchAgent: ${plistPath}`);
      console.log("Waiting for health check...");
      await new Promise((r) => setTimeout(r, 1000));
      const status = getLaunchAgentStatus(port);
      console.log(`State: ${status.state} | PID: ${status.pid ?? "pending"} | Port: ${port}`);
      console.log(`Run 'agybot pair' to display your iPhone QR code & 6-digit PIN.`);
      break;
    }
    case "status": {
      const s = getLaunchAgentStatus(port);
      const mem = new MemoryGovernor().getAvailableHeadroomMb();
      console.log("\n========================================================");
      console.log("         ANTIGRAVITY BOT — SERVICE STATUS");
      console.log("========================================================");
      console.log(`  Service Label:    ${s.label}`);
      console.log(`  State:            ${s.state === "running" ? "● Running" : s.state}`);
      console.log(`  Node PID:         ${s.pid ?? "-"}`);
      console.log(`  Active Workers:   ${s.workerPids.length} (${s.workerPids.join(", ") || "none — idle"})`);
      console.log(`  Port:             ${s.port}`);
      console.log(`  Combined CPU:     ${s.cpuPercent !== undefined ? `${s.cpuPercent}%` : "-"}`);
      console.log(`  Combined Memory:  ${s.rssMb !== undefined ? `${s.rssMb} MB` : "-"}`);
      console.log(`  Free RAM Headroom:${mem !== null ? ` ${mem} MB` : " -"}`);
      console.log(`  Plist Path:       ${s.plistPath}`);
      console.log(`  Log Path:         ${s.logPath}`);
      console.log("========================================================\n");
      break;
    }
    case "start":
      startLaunchAgent();
      console.log("Started Antigravity Bot LaunchAgent.");
      break;
    case "stop":
      stopLaunchAgent();
      console.log("Stopped Antigravity Bot LaunchAgent.");
      break;
    case "restart":
      restartLaunchAgent();
      console.log("Restarted Antigravity Bot LaunchAgent.");
      break;
    case "logs": {
      const linesRaw = parseFlagValue(args, "--lines");
      const lines = linesRaw ? parseInt(linesRaw, 10) : 50;
      console.log(readServiceLogs(lines));
      break;
    }
    case "uninstall": {
      const removed = uninstallLaunchAgent();
      console.log(removed ? "Uninstalled Antigravity Bot LaunchAgent." : "LaunchAgent was not installed.");
      break;
    }
    default:
      console.error(`Unknown service command: ${sub}`);
      process.exit(1);
  }
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "start") {
    await runStart(rest);
  } else if (cmd === "pair") {
    await runPair(rest);
  } else if (cmd === "service") {
    await runService(rest);
  } else if (cmd === "siri") {
    await runSiri(rest);
  } else if (cmd === "notify") {
    await runNotify(rest);
  } else if (cmd === "tunnel") {
    await runTunnel(rest);
  } else {
    console.log(`Usage: agybot <command>
Commands:
  start [--daemon] [--port 4180]     Run server in foreground
  pair [--rotate] [--port 4180]      Show phone pairing QR code & 6-digit PIN
  siri setup [--url <url>]           Generate & sign Apple Shortcuts (.shortcut)
  siri test "<prompt>"               Test Siri voice ask endpoint
  siri rotate                        Rotate Siri Bearer token
  notify "<title>" "<body>"          Push native alert to iPhone SE (2022)
  tunnel status                      Check single-tunnel hub status & memory
  tunnel route add <host> <port>     Add local service route (e.g. 4818)
  service install [--force]          Install & start Apple Silicon E-core LaunchAgent
  service status                     Show PID, CPU, RAM, active workers & paths
  service start | stop | restart     Control background LaunchAgent
  service logs [--lines 50]          Show background server logs
  service uninstall                  Remove LaunchAgent`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
