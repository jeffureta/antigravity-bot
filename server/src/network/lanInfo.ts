import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import type { LanEndpoints } from "../../../shared/types.js";

export interface LanSelection {
  lanIp: string;
  selectedInterface: string;
  vpnInterfaces: string[];
  isOverride: boolean;
}

const VIRTUAL_PREFIXES = [
  "utun",
  "tun",
  "tap",
  "ppp",
  "wg",
  "ipsec",
  "awdl",
  "llw",
  "bridge",
  "anpi",
  "lo",
  "docker",
  "veth",
  "tailscale",
];

function isVirtualOrVpn(ifaceName: string): boolean {
  const lower = ifaceName.toLowerCase();
  return VIRTUAL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isValidIpv4(address: string): boolean {
  return Boolean(address) && !address.startsWith("127.") && !address.startsWith("169.254.");
}

export function selectLanHost(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>,
  overrideHost?: string,
): LanSelection {
  if (overrideHost && overrideHost.trim()) {
    return {
      lanIp: overrideHost.trim(),
      selectedInterface: "override",
      vpnInterfaces: [],
      isOverride: true,
    };
  }

  const vpnInterfaces: string[] = [];
  const physicalCandidates: Array<{ name: string; ip: string; priority: number }> = [];
  const otherCandidates: Array<{ name: string; ip: string }> = [];

  for (const name of Object.keys(interfaces)) {
    const list = interfaces[name] || [];
    for (const iface of list) {
      if (iface.family === "IPv4" && !iface.internal) {
        if (isVirtualOrVpn(name)) {
          vpnInterfaces.push(name);
        } else if (isValidIpv4(iface.address)) {
          if (name.startsWith("en")) {
            const idx = parseInt(name.replace("en", ""), 10);
            physicalCandidates.push({
              name,
              ip: iface.address,
              priority: Number.isNaN(idx) ? 99 : idx,
            });
          } else {
            otherCandidates.push({ name, ip: iface.address });
          }
        }
      }
    }
  }

  if (physicalCandidates.length > 0) {
    physicalCandidates.sort((a, b) => a.priority - b.priority);
    const chosen = physicalCandidates[0];
    return {
      lanIp: chosen.ip,
      selectedInterface: chosen.name,
      vpnInterfaces,
      isOverride: false,
    };
  }

  if (otherCandidates.length > 0) {
    const chosen = otherCandidates[0];
    return {
      lanIp: chosen.ip,
      selectedInterface: chosen.name,
      vpnInterfaces,
      isOverride: false,
    };
  }

  return {
    lanIp: "127.0.0.1",
    selectedInterface: "lo0",
    vpnInterfaces,
    isOverride: false,
  };
}

export function detectTailscaleServeUrl(
  port: number,
  runner: (cmd: string) => string = (cmd) => execSync(cmd, { encoding: "utf-8", timeout: 1500 }),
): string | null {
  const bins = [
    "/opt/homebrew/bin/tailscale",
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    "tailscale",
  ];
  const bin = bins.find((b) => b === "tailscale" || fs.existsSync(b));
  if (!bin) return null;

  try {
    const serveRaw = runner(`"${bin}" serve status --json 2>/dev/null`);
    if (serveRaw && serveRaw.trim().startsWith("{")) {
      const parsed = JSON.parse(serveRaw) as { Web?: Record<string, unknown> };
      const webHosts = Object.keys(parsed.Web ?? {});
      const matching = webHosts.find((host) => {
        const text = JSON.stringify((parsed.Web ?? {})[host] ?? "");
        return text.includes(`:${port}`) || text.includes(`localhost:${port}`) || text.includes(`127.0.0.1:${port}`);
      });
      if (matching) {
        const cleanHost = matching.replace(/:\d+$/, "");
        return `https://${cleanHost}`;
      }
    }
  } catch {
    // Ignore if Tailscale daemon is off
  }
  return null;
}

export function getLanEndpoints(
  port: number,
  bootstrapToken: string,
  options: {
    overrideHost?: string;
    interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
    tailscaleUrl?: string | null;
    publicUrl?: string | null;
  } = {},
): LanEndpoints {
  let localHostName = os.hostname().replace(/\.local$/, "");
  try {
    const raw = execSync("scutil --get LocalHostName 2>/dev/null", {
      encoding: "utf-8",
      timeout: 1000,
    }).trim();
    if (raw) localHostName = raw;
  } catch {
    // fallback
  }

  const ifaces = options.interfaces ?? os.networkInterfaces();
  const selection = selectLanHost(ifaces, options.overrideHost);
  const mDnsUrl = `http://${localHostName}.local:${port}`;
  const ipUrl = `http://${selection.lanIp}:${port}`;
  const tailscaleUrl =
    options.tailscaleUrl !== undefined ? options.tailscaleUrl : detectTailscaleServeUrl(port);
  const baseUrl = tailscaleUrl ?? ipUrl;
  const pairingUrl = `${baseUrl}/?pair=${bootstrapToken}`;

  return {
    port,
    lanIp: selection.lanIp,
    selectedInterface: selection.selectedInterface,
    localHostName,
    mDnsUrl,
    ipUrl,
    tailscaleUrl,
    publicUrl: options.publicUrl ?? null,
    pairingUrl,
  };
}
