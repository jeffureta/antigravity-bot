import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  findPortConflict,
  generateLaunchdPlist,
  parseLaunchctlPrint,
  parsePsMetrics,
  rotateLogIfNeeded,
} from "../src/service/launchd.js";

describe("launchd service manager", () => {
  it("generates an Apple Silicon E-core hardened plist with XML escaping", () => {
    const plist = generateLaunchdPlist({
      label: "io.github.jeffureta.antigravity-bot",
      nodeBin: "/usr/local/bin/node",
      cliScriptPath: "/opt/app & test/cli.js",
      port: 4180,
      logPath: "/Users/test/Library/Logs/antigravity-bot.log",
      agyBin: "/Users/test/.local/bin/agy",
      workingDir: "/Users/test/repo",
      maxOldSpaceSizeMb: 128,
    });

    expect(plist).toContain("<string>io.github.jeffureta.antigravity-bot</string>");
    expect(plist).toContain("<string>--max-old-space-size=128</string>");
    expect(plist).toContain("<string>/opt/app &amp; test/cli.js</string>");
    expect(plist).toContain("<key>RunAtLoad</key>\n    <true/>");
    expect(plist).toContain("<key>SuccessfulExit</key>\n        <false/>");
    expect(plist).toContain("<key>ProcessType</key>\n    <string>Background</string>");
    expect(plist).toContain("<key>LowPriorityIO</key>\n    <true/>");
    expect(plist).toContain("<key>LowPriorityBackgroundIO</key>\n    <true/>");
    expect(plist).toContain("<key>Nice</key>\n    <integer>10</integer>");
    expect(plist).toContain("<key>LimitLoadToSessionType</key>\n    <string>Aqua</string>");
    expect(plist).toContain("<key>AbandonProcessGroup</key>\n    <false/>");
  });

  it("rotates logs once exceeding threshold", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-log-"));
    const logPath = path.join(dir, "antigravity-bot.log");
    fs.writeFileSync(logPath, "x".repeat(300));

    expect(rotateLogIfNeeded(logPath, 500)).toBe(false);
    expect(rotateLogIfNeeded(logPath, 256)).toBe(true);
    expect(fs.existsSync(`${logPath}.1`)).toBe(true);
    expect(fs.readFileSync(logPath, "utf-8")).toBe("");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("parses launchctl print, ps metrics, and lsof conflicts", () => {
    const parsed = parseLaunchctlPrint("state = running\npid = 4242\nlast exit code = 0");
    expect(parsed).toEqual({
      loaded: true,
      state: "running",
      pid: 4242,
      lastExitCode: "0",
    });

    const metrics = parsePsMetrics(" 0.1  32768\n 0.2  16384\n");
    expect(metrics).toEqual({ cpuPercent: 0.3, rssMb: 48 });

    const conflict = findPortConflict(4180, () => "COMMAND PID USER FD\nnode 991 jeff 22u\n");
    expect(conflict).toEqual({ command: "node", pid: 991, user: "jeff" });
  });
});
