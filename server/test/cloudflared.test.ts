import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  generateCloudflaredConfigYaml,
  generateCloudflaredPlist,
  loadTunnelConfig,
  saveTunnelConfig,
  addTunnelRoute,
  removeTunnelRoute,
} from "../src/service/cloudflared.js";
import { PowerAssertionGuard } from "../src/service/powerGuard.js";

describe("powerGuard and cloudflared hub", () => {
  it("spawns caffeinate -s -w <pid> on darwin when enabled and cleans up on release", () => {
    const spawned: Array<{ cmd: string; args: string[] }> = [];
    let killed = false;

    const fakeSpawn = (cmd: string, args: string[]) => {
      spawned.push({ cmd, args });
      return {
        pid: 12345,
        kill: () => {
          killed = true;
        },
        unref: () => {},
        on: () => {},
      } as any;
    };

    const guard = new PowerAssertionGuard({
      enabled: true,
      platform: "darwin",
      spawnFn: fakeSpawn,
      targetPid: 9876,
    });

    expect(guard.isActive()).toBe(true);
    expect(spawned).toEqual([
      { cmd: "/usr/bin/caffeinate", args: ["-s", "-w", "9876"] },
    ]);

    guard.release();
    expect(guard.isActive()).toBe(false);
    expect(killed).toBe(true);
  });

  it("does not spawn caffeinate if disabled or not on darwin", () => {
    let callCount = 0;
    const fakeSpawn = () => {
      callCount++;
      return {} as any;
    };

    const disabledGuard = new PowerAssertionGuard({
      enabled: false,
      platform: "darwin",
      spawnFn: fakeSpawn,
    });
    expect(disabledGuard.isActive()).toBe(false);

    const linuxGuard = new PowerAssertionGuard({
      enabled: true,
      platform: "linux",
      spawnFn: fakeSpawn,
    });
    expect(linuxGuard.isActive()).toBe(false);
    expect(callCount).toBe(0);
  });

  it("generates lean cloudflared YAML with multi-service ingress and 404 catch-all", () => {
    const yaml = generateCloudflaredConfigYaml({
      tunnelName: "my-tunnel",
      credentialsFile: "/Users/test/.cloudflared/cert.json",
      routes: [
        { hostname: "bot.example.com", port: 4180 },
        { hostname: "vol.example.com", port: 4818 },
      ],
    });

    expect(yaml).toContain("tunnel: my-tunnel");
    expect(yaml).toContain("credentials-file: /Users/test/.cloudflared/cert.json");
    expect(yaml).toContain("hostname: bot.example.com");
    expect(yaml).toContain("service: http://127.0.0.1:4180");
    expect(yaml).toContain("hostname: vol.example.com");
    expect(yaml).toContain("service: http://127.0.0.1:4818");
    expect(yaml).toContain("service: http_status:404");
  });

  it("generates memory-capped, E-core friendly LaunchAgent plist for cloudflared", () => {
    const plist = generateCloudflaredPlist({
      label: "io.github.jeffureta.antigravity-bot-tunnel",
      cloudflaredBin: "/opt/homebrew/bin/cloudflared",
      configYamlPath: "/Users/test/.config/antigravity-bot/tunnel.yaml",
      tunnelName: "my-tunnel",
      logPath: "/Users/test/Library/Logs/tunnel.log",
    });

    expect(plist).toContain("<string>io.github.jeffureta.antigravity-bot-tunnel</string>");
    expect(plist).toContain("<string>--protocol</string>");
    expect(plist).toContain("<string>http2</string>");
    expect(plist).toContain("<string>--ha-connections</string>");
    expect(plist).toContain("<string>1</string>");
    expect(plist).toContain("<key>GOMEMLIMIT</key>");
    expect(plist).toContain("<string>40MiB</string>");
    expect(plist).toContain("<key>GOGC</key>");
    expect(plist).toContain("<string>50</string>");
    expect(plist).toContain("<key>RunAtLoad</key>");
    expect(plist).toContain("<true/>");
    expect(plist).toContain("<key>KeepAlive</key>");
  });

  it("manages tunnel configuration and multi-service routes in tunnel.json", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cf-test-"));
    const configPath = path.join(tmp, "tunnel.json");

    const initial = loadTunnelConfig(configPath);
    expect(initial.tunnelName).toBe("antigravity-bot");
    expect(initial.routes).toHaveLength(1);
    expect(initial.routes[0].port).toBe(4180);

    const updated = addTunnelRoute(configPath, {
      hostname: "vol.example.com",
      port: 4818,
    });
    expect(updated.routes).toHaveLength(2);
    expect(updated.routes.some((r) => r.hostname === "vol.example.com")).toBe(true);

    const pruned = removeTunnelRoute(configPath, "vol.example.com");
    expect(pruned.routes).toHaveLength(1);
    expect(pruned.routes[0].hostname).not.toBe("vol.example.com");

    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
