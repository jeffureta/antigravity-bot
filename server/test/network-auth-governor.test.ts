import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PairingAuthService, isDirectLocalhostRequest } from "../src/auth/pairingAuth.js";
import { MemoryGovernor, parseVmStatOutput } from "../src/capacity/memoryGovernor.js";
import { selectLanHost } from "../src/network/lanInfo.js";
import { SiriRateLimiter } from "../src/siri/siriRateLimit.js";

function fakeReq(opts: {
  remoteAddress: string;
  host: string;
  headers?: Record<string, string>;
}): IncomingMessage {
  return {
    socket: { remoteAddress: opts.remoteAddress } as any,
    headers: { host: opts.host, ...(opts.headers ?? {}) },
  } as unknown as IncomingMessage;
}

describe("network, auth, and memory governor", () => {
  it("prioritizes en0 physical Wi-Fi over utun/awdl/tailscale", () => {
    const sel = selectLanHost({
      lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true } as any],
      utun4: [{ address: "100.64.0.1", family: "IPv4", internal: false } as any],
      awdl0: [{ address: "169.254.1.2", family: "IPv4", internal: false } as any],
      en1: [{ address: "192.168.1.99", family: "IPv4", internal: false } as any],
      en0: [{ address: "192.168.1.42", family: "IPv4", internal: false } as any],
    });
    expect(sel.lanIp).toBe("192.168.1.42");
    expect(sel.selectedInterface).toBe("en0");
    expect(sel.vpnInterfaces).toContain("utun4");
  });

  it("enforces anti-spoof localhost bypass and 6-digit PIN pairing + rate limiting", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agybot-auth-"));
    const auth = new PairingAuthService(path.join(dir, "pairing.json"), {
      maxAttempts: 2,
      lockoutMs: 60_000,
    });

    expect(isDirectLocalhostRequest(fakeReq({ remoteAddress: "127.0.0.1", host: "127.0.0.1:4180" }))).toBe(true);
    expect(
      isDirectLocalhostRequest(
        fakeReq({
          remoteAddress: "127.0.0.1",
          host: "127.0.0.1:4180",
          headers: { "x-forwarded-for": "100.64.0.5" },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalhostRequest(
        fakeReq({ remoteAddress: "127.0.0.1", host: "mac.tailnet.ts.net" }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalhostRequest(
        fakeReq({
          remoteAddress: "127.0.0.1",
          host: "127.0.0.1:4180",
          headers: { "cf-connecting-ip": "1.1.1.1" },
        }),
      ),
    ).toBe(false);
    expect(
      isDirectLocalhostRequest(
        fakeReq({
          remoteAddress: "127.0.0.1",
          host: "127.0.0.1:4180",
          headers: { "cf-ray": "89abcdef" },
        }),
      ),
    ).toBe(false);

    const creds = auth.getCredentials();
    expect(creds.pin).toMatch(/^\d{6}$/);

    // Wrong attempts trigger lockout
    expect(auth.authenticatePin("000000", "192.168.1.5").ok).toBe(false);
    expect(auth.authenticatePin("000000", "192.168.1.5").ok).toBe(false);
    const locked = auth.authenticatePin(creds.pin, "192.168.1.5");
    expect(locked.ok).toBe(false);
    if (!locked.ok) expect(locked.code).toBe("E_PAIR_RATE_LIMITED");

    // Different IP succeeds with PIN and validates cookie
    const ok = auth.authenticatePin(creds.pin, "192.168.1.9");
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      const check = auth.validateRequest(
        fakeReq({
          remoteAddress: "192.168.1.9",
          host: "192.168.1.42:4180",
          headers: { cookie: `ab_session=${encodeURIComponent(ok.cookieValue)}` },
        }),
      );
      expect(check).toEqual({ authenticated: true, isLocalhost: false });
    }

    // Siri Bearer Token tests
    const siriToken = auth.getSiriToken();
    expect(siriToken).toMatch(/^[a-f0-9]{64}$/);

    // Validate Siri Bearer on remote IP
    const validSiri = auth.validateSiriBearer(
      fakeReq({
        remoteAddress: "192.168.1.9",
        host: "bot.example.com",
        headers: { authorization: `Bearer ${siriToken}` },
      }),
      "192.168.1.9",
    );
    expect(validSiri.authenticated).toBe(true);

    // Invalid Siri Bearer is rejected
    const invalidSiri = auth.validateSiriBearer(
      fakeReq({
        remoteAddress: "192.168.1.9",
        host: "bot.example.com",
        headers: { authorization: "Bearer invalid-token-123" },
      }),
      "192.168.1.9",
    );
    expect(invalidSiri.authenticated).toBe(false);

    // Regular validateRequest rejects siriToken to preserve least-privilege
    const leakCheck = auth.validateRequest(
      fakeReq({
        remoteAddress: "192.168.1.9",
        host: "bot.example.com",
        headers: { authorization: `Bearer ${siriToken}` },
      }),
    );
    expect(leakCheck.authenticated).toBe(false);

    // Independent rotation of Siri token does not invalidate PWA session tokens
    const nextSiriToken = auth.rotateSiriToken();
    expect(nextSiriToken).not.toBe(siriToken);
    expect(auth.getSiriToken()).toBe(nextSiriToken);
    if (ok.ok) {
      const stillAuthed = auth.validateRequest(
        fakeReq({
          remoteAddress: "192.168.1.9",
          host: "192.168.1.42:4180",
          headers: { cookie: `ab_session=${encodeURIComponent(ok.cookieValue)}` },
        }),
      );
      expect(stillAuthed.authenticated).toBe(true);
    }

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("parses Apple Silicon vm_stat and triggers 512MB headroom guard", () => {
    const sample = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                               10000.",
      "Pages inactive:                           20000.",
      "Pages speculative:                         2000.",
      "Pages purgeable:                           1000.",
    ].join("\n");

    const mb = parseVmStatOutput(sample);
    // 33000 * 16384 / 1048576 = 515.625 -> 516 MB
    expect(mb).toBe(516);
    expect(new MemoryGovernor(512, () => sample).checkHeadroom().ok).toBe(true);
    expect(new MemoryGovernor(600, () => sample).checkHeadroom().ok).toBe(false);
  });

  it("enforces sliding window rate limits on Siri client IPs", () => {
    const limiter = new SiriRateLimiter({ maxRequests: 3, windowMs: 1000 });
    expect(limiter.checkLimit("1.2.3.4").limited).toBe(false);
    expect(limiter.checkLimit("1.2.3.4").limited).toBe(false);
    expect(limiter.checkLimit("1.2.3.4").limited).toBe(false);
    const blocked = limiter.checkLimit("1.2.3.4");
    expect(blocked.limited).toBe(true);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);

    // Other IPs are unaffected
    expect(limiter.checkLimit("5.6.7.8").limited).toBe(false);
  });
});
