import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_PORT,
  REPO_ROOT,
  SERVER_DIST_ENTRY,
  SERVICE_LABEL,
  V8_MAX_OLD_SPACE_MB,
  getAppPaths,
  resolveAgyBinary,
} from "../config.js";

export const DEFAULT_LOG_MAX_BYTES = 256 * 1024; // 256 KB

export interface LaunchdPlistConfig {
  label: string;
  nodeBin: string;
  cliScriptPath: string;
  port: number;
  logPath: string;
  agyBin: string;
  workingDir?: string;
  maxOldSpaceSizeMb?: number;
}

export interface ServiceStatus {
  label: string;
  loaded: boolean;
  state: "running" | "not running" | "unloaded" | "unknown";
  pid?: number;
  workerPids: number[];
  lastExitCode?: string;
  plistPath: string;
  logPath: string;
  port: number;
  cpuPercent?: number;
  rssMb?: number;
}

export interface PortConflict {
  command: string;
  pid: number;
  user: string;
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function rotateLogIfNeeded(
  logPath: string,
  maxSizeBytes: number = DEFAULT_LOG_MAX_BYTES,
): boolean {
  try {
    if (!fs.existsSync(logPath)) return false;
    const stat = fs.statSync(logPath);
    if (stat.size >= maxSizeBytes) {
      const backupPath = `${logPath}.1`;
      try {
        if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
      } catch {
        // Ignore
      }
      fs.renameSync(logPath, backupPath);
      fs.writeFileSync(logPath, "", "utf-8");
      return true;
    }
  } catch {
    // Ignore
  }
  return false;
}

export function generateLaunchdPlist(config: LaunchdPlistConfig): string {
  const workingDir = config.workingDir ?? REPO_ROOT;
  const maxMem = config.maxOldSpaceSizeMb ?? V8_MAX_OLD_SPACE_MB;
  const home = os.homedir();

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${escapeXml(config.label)}</string>
    <key>WorkingDirectory</key>
    <string>${escapeXml(workingDir)}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${escapeXml(config.nodeBin)}</string>
        <string>--max-old-space-size=${maxMem}</string>
        <string>${escapeXml(config.cliScriptPath)}</string>
        <string>start</string>
        <string>--daemon</string>
        <string>--port</string>
        <string>${config.port}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>ThrottleInterval</key>
    <integer>10</integer>
    <key>ProcessType</key>
    <string>Background</string>
    <key>LowPriorityIO</key>
    <true/>
    <key>LowPriorityBackgroundIO</key>
    <true/>
    <key>Nice</key>
    <integer>10</integer>
    <key>LimitLoadToSessionType</key>
    <string>Aqua</string>
    <key>ExitTimeOut</key>
    <integer>5</integer>
    <key>AbandonProcessGroup</key>
    <false/>
    <key>EnvironmentVariables</key>
    <dict>
        <key>NODE_ENV</key>
        <string>production</string>
        <key>AGY_BIN</key>
        <string>${escapeXml(config.agyBin)}</string>
        <key>PATH</key>
        <string>${escapeXml(path.dirname(config.nodeBin))}:${escapeXml(path.join(home, ".local", "bin"))}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
        <key>HOME</key>
        <string>${escapeXml(home)}</string>
    </dict>
    <key>StandardOutPath</key>
    <string>${escapeXml(config.logPath)}</string>
    <key>StandardErrorPath</key>
    <string>${escapeXml(config.logPath)}</string>
</dict>
</plist>
`;
}

export function parseLaunchctlPrint(output: string): {
  loaded: boolean;
  state: "running" | "not running" | "unloaded" | "unknown";
  pid?: number;
  lastExitCode?: string;
} {
  if (!output || output.includes("Could not find service") || output.includes("No such process")) {
    return { loaded: false, state: "unloaded" };
  }

  const pidMatch = output.match(/pid\s*=\s*(\d+)/i);
  const pid = pidMatch ? parseInt(pidMatch[1], 10) : undefined;

  const exitMatch = output.match(/last exit code\s*=\s*(.+)/i);
  const lastExitCode = exitMatch ? exitMatch[1].trim() : undefined;

  let state: "running" | "not running" | "unloaded" | "unknown" = "unknown";
  const stateMatch = output.match(/state\s*=\s*([a-zA-Z\s]+)/i);
  if (stateMatch) {
    const rawState = stateMatch[1].trim().toLowerCase();
    if (rawState.includes("running") && !rawState.includes("not")) {
      state = "running";
    } else if (rawState.includes("not running")) {
      state = "not running";
    }
  } else if (pid) {
    state = "running";
  }

  return { loaded: true, state, pid, lastExitCode };
}

export function parsePsMetrics(psOutput: string): { cpuPercent: number; rssMb: number } {
  let totalCpu = 0;
  let totalRssKb = 0;
  for (const line of psOutput.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2) {
      const cpu = parseFloat(parts[0]);
      const rss = parseFloat(parts[1]);
      if (!Number.isNaN(cpu)) totalCpu += cpu;
      if (!Number.isNaN(rss)) totalRssKb += rss;
    }
  }
  return {
    cpuPercent: Math.round(totalCpu * 10) / 10,
    rssMb: Math.round((totalRssKb / 1024) * 10) / 10,
  };
}

export function findPortConflict(
  port: number,
  runner: (cmd: string) => string = (cmd) => execSync(cmd, { encoding: "utf-8" }),
): PortConflict | null {
  try {
    const out = runner(`lsof -nP -iTCP:${port} -sTCP:LISTEN 2>/dev/null`);
    const lines = out.trim().split("\n");
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].trim().split(/\s+/);
      if (parts.length >= 3) {
        return {
          command: parts[0],
          pid: parseInt(parts[1], 10),
          user: parts[2],
        };
      }
    }
  } catch {
    // No listener
  }
  return null;
}

export function installLaunchAgent(
  port: number = DEFAULT_PORT,
  options: { force?: boolean; label?: string } = {},
): string {
  const label = options.label ?? SERVICE_LABEL;
  const { plistPath, logPath } = getAppPaths();
  const resolvedPlistPath =
    label === SERVICE_LABEL
      ? plistPath
      : path.join(path.dirname(plistPath), `${label}.plist`);

  if (!fs.existsSync(SERVER_DIST_ENTRY)) {
    throw new Error(`Server build missing: ${SERVER_DIST_ENTRY}. Run "npm run build" first.`);
  }

  fs.mkdirSync(path.dirname(resolvedPlistPath), { recursive: true });
  fs.mkdirSync(path.dirname(logPath), { recursive: true });

  const conflict = findPortConflict(port);
  if (conflict) {
    if (options.force) {
      try {
        process.kill(conflict.pid, "SIGTERM");
      } catch {
        // Ignore
      }
    } else {
      throw new Error(
        `Port ${port} is already in use by ${conflict.command} (PID ${conflict.pid}). Stop it or pass --force.`,
      );
    }
  }

  const plistContent = generateLaunchdPlist({
    label,
    nodeBin: process.execPath,
    cliScriptPath: SERVER_DIST_ENTRY,
    port,
    logPath,
    agyBin: resolveAgyBinary(),
    workingDir: REPO_ROOT,
    maxOldSpaceSizeMb: V8_MAX_OLD_SPACE_MB,
  });

  fs.writeFileSync(resolvedPlistPath, plistContent, "utf-8");

  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  try {
    execSync(`launchctl bootout gui/${uid}/${label} 2>/dev/null || true`);
  } catch {
    // Ignore
  }

  try {
    execSync(`launchctl bootstrap gui/${uid} "${resolvedPlistPath}"`);
    execSync(`launchctl enable gui/${uid}/${label} 2>/dev/null || true`);
  } catch {
    execSync(`launchctl unload "${resolvedPlistPath}" 2>/dev/null || true`);
    execSync(`launchctl load "${resolvedPlistPath}"`);
  }

  return resolvedPlistPath;
}

export function uninstallLaunchAgent(label: string = SERVICE_LABEL): boolean {
  const { plistPath } = getAppPaths();
  const resolvedPlistPath =
    label === SERVICE_LABEL
      ? plistPath
      : path.join(path.dirname(plistPath), `${label}.plist`);
  if (!fs.existsSync(resolvedPlistPath)) return false;

  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  try {
    execSync(`launchctl bootout gui/${uid}/${label} 2>/dev/null || true`);
  } catch {
    // Ignore
  }
  try {
    fs.unlinkSync(resolvedPlistPath);
  } catch {
    // Ignore
  }
  return true;
}

export function startLaunchAgent(label: string = SERVICE_LABEL): void {
  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  const { plistPath } = getAppPaths();
  if (!fs.existsSync(plistPath)) {
    throw new Error(`LaunchAgent plist not found at ${plistPath}. Run "agybot service install" first.`);
  }
  try {
    execSync(`launchctl kickstart -k gui/${uid}/${label}`);
  } catch {
    execSync(`launchctl bootstrap gui/${uid} "${plistPath}"`);
  }
}

export function stopLaunchAgent(label: string = SERVICE_LABEL): void {
  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  execSync(`launchctl kill SIGTERM gui/${uid}/${label}`);
}

export function restartLaunchAgent(label: string = SERVICE_LABEL): void {
  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  try {
    execSync(`launchctl kickstart -k gui/${uid}/${label}`);
  } catch {
    startLaunchAgent(label);
  }
}

export function getLaunchAgentStatus(
  port: number = DEFAULT_PORT,
  label: string = SERVICE_LABEL,
): ServiceStatus {
  const { plistPath, logPath } = getAppPaths();
  if (!fs.existsSync(plistPath)) {
    return {
      label,
      loaded: false,
      state: "unloaded",
      workerPids: [],
      plistPath,
      logPath,
      port,
    };
  }

  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  let printOutput = "";
  try {
    printOutput = execSync(`launchctl print gui/${uid}/${label} 2>&1`, { encoding: "utf-8" });
  } catch (err: unknown) {
    const e = err as { stdout?: string; message?: string };
    printOutput = e.stdout || e.message || "";
  }

  const parsed = parseLaunchctlPrint(printOutput);
  let cpuPercent: number | undefined;
  let rssMb: number | undefined;
  const workerPids: number[] = [];

  if (parsed.pid) {
    try {
      const pgrep = execSync(`pgrep -P ${parsed.pid} 2>/dev/null || true`, {
        encoding: "utf-8",
      }).trim();
      if (pgrep) {
        for (const line of pgrep.split("\n")) {
          const wPid = parseInt(line.trim(), 10);
          if (!Number.isNaN(wPid)) workerPids.push(wPid);
        }
      }
      const allPids = [parsed.pid, ...workerPids].join(",");
      const psOutput = execSync(`ps -o %cpu,rss -p ${allPids} 2>/dev/null | tail -n +2`, {
        encoding: "utf-8",
      });
      const metrics = parsePsMetrics(psOutput);
      cpuPercent = metrics.cpuPercent;
      rssMb = metrics.rssMb;
    } catch {
      // Ignore
    }
  }

  return {
    label,
    loaded: parsed.loaded,
    state: parsed.state,
    pid: parsed.pid,
    workerPids,
    lastExitCode: parsed.lastExitCode,
    plistPath,
    logPath,
    port,
    cpuPercent,
    rssMb,
  };
}

export function readServiceLogs(lines: number = 50): string {
  const { logPath } = getAppPaths();
  if (!fs.existsSync(logPath)) {
    return `No log file found at ${logPath}`;
  }
  return execSync(`tail -n ${lines} "${logPath}"`, { encoding: "utf-8" });
}
