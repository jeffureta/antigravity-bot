import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, "../../../..");
export const WEB_DIST_DIR = path.join(REPO_ROOT, "web", "dist");
export const SERVER_DIST_ENTRY = path.join(REPO_ROOT, "server", "dist", "server", "src", "cli.js");

export const DEFAULT_PORT = 4180;
export const SERVICE_LABEL = "io.github.jeffureta.antigravity-bot";
export const MAX_CONCURRENT_WORKERS = 2;
export const WORKER_IDLE_TIMEOUT_MS = 180_000; // 3 minutes scale-to-zero
export const MIN_MEMORY_HEADROOM_MB = 512;
export const V8_MAX_OLD_SPACE_MB = 128;

export interface AppPaths {
  configDir: string;
  dbPath: string;
  pairingPath: string;
  tunnelConfigPath: string;
  tunnelYamlPath: string;
  tunnelPlistPath: string;
  tunnelLogPath: string;
  vapidPath: string;
  shortcutsDir: string;
  workspacesDir: string;
  logPath: string;
  plistPath: string;
}

export function getAppPaths(customConfigDir?: string): AppPaths {
  const home = os.homedir();
  const configDir = customConfigDir ?? path.join(home, ".config", "antigravity-bot");
  return {
    configDir,
    dbPath: path.join(configDir, "antigravity-bot.db"),
    pairingPath: path.join(configDir, "pairing.json"),
    tunnelConfigPath: path.join(configDir, "tunnel.json"),
    tunnelYamlPath: path.join(configDir, "tunnel.yaml"),
    tunnelPlistPath: path.join(home, "Library", "LaunchAgents", "io.github.jeffureta.antigravity-bot-tunnel.plist"),
    tunnelLogPath: path.join(home, "Library", "Logs", "antigravity-bot-tunnel.log"),
    vapidPath: path.join(configDir, "vapid.json"),
    shortcutsDir: path.join(configDir, "shortcuts"),
    workspacesDir: path.join(configDir, "workspaces"),
    logPath: path.join(home, "Library", "Logs", "antigravity-bot.log"),
    plistPath: path.join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`),
  };
}

export function resolveAgyBinary(): string {
  const envBin = process.env.AGY_BIN?.trim();
  if (envBin && fs.existsSync(envBin)) {
    return envBin;
  }

  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "agy";
}

export function ensureDirSecure(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
}

export function canonicalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error("Workspace path cannot be empty");
  }
  const expanded = trimmed.startsWith("~/")
    ? path.join(os.homedir(), trimmed.slice(2))
    : trimmed;
  if (!path.isAbsolute(expanded)) {
    throw new Error(`Workspace path must be absolute: ${rawPath}`);
  }
  if (!fs.existsSync(expanded)) {
    fs.mkdirSync(expanded, { recursive: true });
  }
  const real = fs.realpathSync(expanded);
  const stat = fs.statSync(real);
  if (!stat.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${real}`);
  }
  return real;
}
