import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TunnelConfig, TunnelRoute, TunnelStatus } from "../../../shared/types.js";
import { DEFAULT_PORT, getAppPaths } from "../config.js";
import { parseLaunchctlPrint, parsePsMetrics } from "./launchd.js";

export const TUNNEL_SERVICE_LABEL = "io.github.jeffureta.antigravity-bot-tunnel";

export interface CloudflaredConfigOptions {
  tunnelName: string;
  credentialsFile?: string;
  routes: TunnelRoute[];
}

export interface CloudflaredPlistOptions {
  label?: string;
  cloudflaredBin: string;
  configYamlPath: string;
  tunnelName: string;
  logPath: string;
}

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function resolveCloudflaredBinary(): string {
  const envBin = process.env.CLOUDFLARED_BIN?.trim();
  if (envBin && fs.existsSync(envBin)) return envBin;

  const candidates = [
    "/opt/homebrew/bin/cloudflared",
    "/usr/local/bin/cloudflared",
    path.join(os.homedir(), ".local", "bin", "cloudflared"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return "cloudflared";
}

export function defaultTunnelConfig(): TunnelConfig {
  return {
    tunnelName: "antigravity-bot",
    publicUrl: null,
    routes: [{ hostname: "bot.localhost", port: DEFAULT_PORT, protocol: "http" }],
    haConnections: 1,
    protocol: "http2",
  };
}

export function loadTunnelConfig(configPath?: string): TunnelConfig {
  const p = configPath ?? getAppPaths().tunnelConfigPath;
  try {
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, "utf-8")) as Partial<TunnelConfig>;
      return {
        tunnelName: parsed.tunnelName ?? "antigravity-bot",
        publicUrl: parsed.publicUrl ?? null,
        routes: Array.isArray(parsed.routes) && parsed.routes.length > 0
          ? parsed.routes
          : [{ hostname: "bot.localhost", port: DEFAULT_PORT, protocol: "http" }],
        haConnections: parsed.haConnections ?? 1,
        protocol: parsed.protocol === "quic" ? "quic" : "http2",
      };
    }
  } catch {
    // Fallback to default
  }
  return defaultTunnelConfig();
}

export function saveTunnelConfig(config: TunnelConfig, configPath?: string): void {
  const p = configPath ?? getAppPaths().tunnelConfigPath;
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(p, JSON.stringify(config, null, 2), { encoding: "utf-8", mode: 0o600 });
}

export function addTunnelRoute(
  configPath: string,
  route: TunnelRoute,
): TunnelConfig {
  const cfg = loadTunnelConfig(configPath);
  const filtered = cfg.routes.filter((r) => r.hostname !== route.hostname);
  filtered.push(route);
  cfg.routes = filtered;
  saveTunnelConfig(cfg, configPath);
  return cfg;
}

export function removeTunnelRoute(
  configPath: string,
  hostname: string,
): TunnelConfig {
  const cfg = loadTunnelConfig(configPath);
  cfg.routes = cfg.routes.filter((r) => r.hostname !== hostname);
  if (cfg.routes.length === 0) {
    cfg.routes = [{ hostname: "bot.localhost", port: DEFAULT_PORT, protocol: "http" }];
  }
  saveTunnelConfig(cfg, configPath);
  return cfg;
}

export function generateCloudflaredConfigYaml(options: CloudflaredConfigOptions): string {
  const lines: string[] = [
    `tunnel: ${options.tunnelName}`,
  ];
  if (options.credentialsFile) {
    lines.push(`credentials-file: ${options.credentialsFile}`);
  }
  lines.push("ingress:");
  for (const route of options.routes) {
    const proto = route.protocol ?? "http";
    lines.push(`  - hostname: ${route.hostname}`);
    lines.push(`    service: ${proto}://127.0.0.1:${route.port}`);
  }
  lines.push("  - service: http_status:404");
  return `${lines.join("\n")}\n`;
}

export function generateCloudflaredPlist(options: CloudflaredPlistOptions): string {
  const label = options.label ?? TUNNEL_SERVICE_LABEL;
  const home = os.homedir();

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${escapeXml(label)}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${escapeXml(options.cloudflaredBin)}</string>
        <string>tunnel</string>
        <string>--config</string>
        <string>${escapeXml(options.configYamlPath)}</string>
        <string>--protocol</string>
        <string>http2</string>
        <string>--ha-connections</string>
        <string>1</string>
        <string>--no-autoupdate</string>
        <string>run</string>
        <string>${escapeXml(options.tunnelName)}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>ThrottleInterval</key>
    <integer>15</integer>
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
        <key>HOME</key>
        <string>${escapeXml(home)}</string>
        <key>GOMEMLIMIT</key>
        <string>40MiB</string>
        <key>GOGC</key>
        <string>50</string>
    </dict>
    <key>StandardOutPath</key>
    <string>${escapeXml(options.logPath)}</string>
    <key>StandardErrorPath</key>
    <string>${escapeXml(options.logPath)}</string>
</dict>
</plist>
`;
}

export function getTunnelStatus(): TunnelStatus {
  const paths = getAppPaths();
  const cfg = loadTunnelConfig();
  const plistPath = paths.tunnelPlistPath;
  const logPath = paths.tunnelLogPath;

  if (!fs.existsSync(plistPath)) {
    return {
      installed: false,
      running: false,
      tunnelName: cfg.tunnelName,
      publicUrl: cfg.publicUrl,
      routes: cfg.routes,
      logPath,
      plistPath,
    };
  }

  const uid = typeof process.getuid === "function" ? process.getuid() : 501;
  let printOut = "";
  try {
    printOut = execSync(`launchctl print gui/${uid}/${TUNNEL_SERVICE_LABEL} 2>&1`, { encoding: "utf-8" });
  } catch (err: unknown) {
    const e = err as { stdout?: string; message?: string };
    printOut = e.stdout || e.message || "";
  }

  const parsed = parseLaunchctlPrint(printOut);
  let cpuPercent: number | undefined;
  let rssMb: number | undefined;

  if (parsed.pid) {
    try {
      const psOut = execSync(`ps -o %cpu,rss -p ${parsed.pid} 2>/dev/null | tail -n +2`, {
        encoding: "utf-8",
      });
      const metrics = parsePsMetrics(psOut);
      cpuPercent = metrics.cpuPercent;
      rssMb = metrics.rssMb;
    } catch {
      // Ignore
    }
  }

  return {
    installed: parsed.loaded,
    running: parsed.state === "running",
    pid: parsed.pid,
    tunnelName: cfg.tunnelName,
    publicUrl: cfg.publicUrl,
    routes: cfg.routes,
    cpuPercent,
    rssMb,
    logPath,
    plistPath,
  };
}
