#!/usr/bin/env node
import QRCode from "qrcode";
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

  const paths = getAppPaths();
  ensureDirSecure(paths.configDir);
  ensureDirSecure(paths.workspacesDir);

  if (isDaemon) {
    rotateLogIfNeeded(paths.logPath);
  }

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
  } else {
    console.log(`Usage: agybot <command>
Commands:
  start [--daemon] [--port 4180]     Run server in foreground
  pair [--rotate] [--port 4180]      Show phone pairing QR code & 6-digit PIN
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
