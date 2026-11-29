import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";

export interface StoredPairingCredentials {
  pin: string;
  bootstrapToken: string;
  cookieSecret: string;
  sessionTokens: string[];
  siriToken: string;
  createdAt: string;
}

export interface PairingAuthOptions {
  maxAttempts?: number;
  lockoutMs?: number;
}

export type AuthResult =
  | { ok: true; token: string; cookieValue: string }
  | {
      ok: false;
      code: "E_PAIR_INVALID_PIN" | "E_PAIR_INVALID_BOOTSTRAP" | "E_PAIR_RATE_LIMITED";
      error: string;
      retryAfterSec?: number;
    };

export const SESSION_COOKIE_NAME = "ab_session";
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days

function generateSixDigitPin(): string {
  return crypto.randomInt(100_000, 1_000_000).toString();
}

export function isDirectLocalhostRequest(req: IncomingMessage): boolean {
  const remote = req.socket?.remoteAddress ?? "";
  const isLoopbackAddr =
    remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  if (!isLoopbackAddr) return false;

  const headers = req.headers;
  if (
    headers["x-forwarded-for"] !== undefined ||
    headers["forwarded"] !== undefined ||
    headers["tailscale-user-login"] !== undefined ||
    headers["cf-connecting-ip"] !== undefined ||
    headers["cf-ray"] !== undefined ||
    headers["cf-visitor"] !== undefined ||
    headers["x-real-ip"] !== undefined
  ) {
    return false;
  }

  const hostHeader = typeof headers.host === "string" ? headers.host.trim() : "";
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(hostHeader);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(val);
  }
  return result;
}

export class PairingAuthService {
  private readonly configPath: string;
  private readonly maxAttempts: number;
  private readonly lockoutMs: number;
  private readonly failedAttempts = new Map<string, { count: number; lastFailedAt: number }>();
  private creds: StoredPairingCredentials;

  constructor(customPath?: string, options: PairingAuthOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? 5;
    this.lockoutMs = options.lockoutMs ?? 15 * 60 * 1000; // 15 min lockout
    this.configPath =
      customPath ?? path.join(os.homedir(), ".config", "antigravity-bot", "pairing.json");
    this.creds = this.loadOrGenerateCredentials();
  }

  public getCredentials(): StoredPairingCredentials {
    return { ...this.creds, sessionTokens: [...this.creds.sessionTokens] };
  }

  public getSiriToken(): string {
    return this.creds.siriToken;
  }

  public rotateSiriToken(): string {
    const nextToken = crypto.randomBytes(32).toString("hex");
    this.creds.siriToken = nextToken;
    this.saveCredentials();
    return nextToken;
  }

  public rotateCredentials(): StoredPairingCredentials {
    this.creds = {
      pin: generateSixDigitPin(),
      bootstrapToken: crypto.randomBytes(16).toString("hex"),
      cookieSecret: crypto.randomBytes(32).toString("hex"),
      sessionTokens: [],
      siriToken: crypto.randomBytes(32).toString("hex"),
      createdAt: new Date().toISOString(),
    };
    this.failedAttempts.clear();
    this.saveCredentials();
    return this.getCredentials();
  }

  public authenticatePin(inputPin: string, clientIp: string): AuthResult {
    const check = this.checkRateLimit(clientIp);
    if (check.limited) {
      return {
        ok: false,
        code: "E_PAIR_RATE_LIMITED",
        error: `Too many failed attempts. Try again in ${check.retryAfterSec}s.`,
        retryAfterSec: check.retryAfterSec,
      };
    }

    if (this.safeCompare(inputPin.trim(), this.creds.pin)) {
      this.failedAttempts.delete(clientIp);
      const token = this.issueSessionToken();
      return { ok: true, token, cookieValue: this.signCookie(token) };
    }

    this.recordFailedAttempt(clientIp);
    return {
      ok: false,
      code: "E_PAIR_INVALID_PIN",
      error: "Incorrect 6-digit pairing PIN.",
    };
  }

  public authenticateBootstrap(inputBootstrap: string, clientIp: string): AuthResult {
    const check = this.checkRateLimit(clientIp);
    if (check.limited) {
      return {
        ok: false,
        code: "E_PAIR_RATE_LIMITED",
        error: `Too many failed attempts. Try again in ${check.retryAfterSec}s.`,
        retryAfterSec: check.retryAfterSec,
      };
    }

    if (this.safeCompare(inputBootstrap.trim(), this.creds.bootstrapToken)) {
      this.failedAttempts.delete(clientIp);
      const token = this.issueSessionToken();
      return { ok: true, token, cookieValue: this.signCookie(token) };
    }

    this.recordFailedAttempt(clientIp);
    return {
      ok: false,
      code: "E_PAIR_INVALID_BOOTSTRAP",
      error: "QR pairing token is invalid or expired.",
    };
  }

  public validateRequest(req: IncomingMessage): { authenticated: boolean; isLocalhost: boolean } {
    const isLocalhost = isDirectLocalhostRequest(req);
    if (isLocalhost) {
      return { authenticated: true, isLocalhost: true };
    }

    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      const bearer = authHeader.slice(7).trim();
      if (this.validateRawToken(bearer)) {
        return { authenticated: true, isLocalhost: false };
      }
    }

    const cookies = parseCookies(req.headers.cookie);
    const cookieVal = cookies[SESSION_COOKIE_NAME];
    if (cookieVal && this.verifySignedCookie(cookieVal)) {
      return { authenticated: true, isLocalhost: false };
    }

    return { authenticated: false, isLocalhost: false };
  }

  public validateSiriBearer(
    req: IncomingMessage,
    clientIp: string,
  ): { authenticated: boolean; isLocalhost: boolean } {
    const isLocalhost = isDirectLocalhostRequest(req);
    if (isLocalhost) {
      return { authenticated: true, isLocalhost: true };
    }

    const check = this.checkRateLimit(clientIp);
    if (check.limited) {
      return { authenticated: false, isLocalhost: false };
    }

    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      const bearer = authHeader.slice(7).trim();
      if (this.safeCompare(bearer, this.creds.siriToken)) {
        this.failedAttempts.delete(clientIp);
        return { authenticated: true, isLocalhost: false };
      }
    }

    // PWA session cookies are also permitted to call Siri API
    const cookies = parseCookies(req.headers.cookie);
    const cookieVal = cookies[SESSION_COOKIE_NAME];
    if (cookieVal && this.verifySignedCookie(cookieVal)) {
      return { authenticated: true, isLocalhost: false };
    }

    this.recordFailedAttempt(clientIp);
    return { authenticated: false, isLocalhost: false };
  }

  public buildSetCookieHeader(cookieValue: string, req: IncomingMessage): string {
    const isHttps =
      req.headers["x-forwarded-proto"] === "https" ||
      Boolean((req.socket as { encrypted?: boolean }).encrypted);
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(cookieValue)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${SESSION_MAX_AGE_SEC}`,
    ];
    if (isHttps) parts.push("Secure");
    return parts.join("; ");
  }

  private issueSessionToken(): string {
    const token = crypto.randomBytes(32).toString("hex");
    this.creds.sessionTokens.push(token);
    if (this.creds.sessionTokens.length > 20) {
      this.creds.sessionTokens = this.creds.sessionTokens.slice(-20);
    }
    this.saveCredentials();
    return token;
  }

  private signCookie(token: string): string {
    const sig = crypto
      .createHmac("sha256", this.creds.cookieSecret)
      .update(token)
      .digest("hex");
    return `${token}.${sig}`;
  }

  private verifySignedCookie(cookieVal: string): boolean {
    const dot = cookieVal.indexOf(".");
    if (dot <= 0) return false;
    const token = cookieVal.slice(0, dot);
    const sig = cookieVal.slice(dot + 1);
    const expectedSig = crypto
      .createHmac("sha256", this.creds.cookieSecret)
      .update(token)
      .digest("hex");
    if (!this.safeCompare(sig, expectedSig)) return false;
    return this.validateRawToken(token);
  }

  private validateRawToken(token: string): boolean {
    if (!token) return false;
    return this.creds.sessionTokens.some((saved) => this.safeCompare(token, saved));
  }

  private checkRateLimit(ip: string): { limited: boolean; retryAfterSec?: number } {
    const record = this.failedAttempts.get(ip);
    if (!record) return { limited: false };
    const elapsed = Date.now() - record.lastFailedAt;
    if (elapsed > this.lockoutMs) {
      this.failedAttempts.delete(ip);
      return { limited: false };
    }
    if (record.count >= this.maxAttempts) {
      return {
        limited: true,
        retryAfterSec: Math.max(1, Math.ceil((this.lockoutMs - elapsed) / 1000)),
      };
    }
    return { limited: false };
  }

  private recordFailedAttempt(ip: string): void {
    const now = Date.now();
    const record = this.failedAttempts.get(ip);
    if (!record || now - record.lastFailedAt > this.lockoutMs) {
      this.failedAttempts.set(ip, { count: 1, lastFailedAt: now });
    } else {
      record.count += 1;
      record.lastFailedAt = now;
    }
  }

  private safeCompare(a: string, b: string): boolean {
    const bufA = Buffer.from(a || "");
    const bufB = Buffer.from(b || "");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  private loadOrGenerateCredentials(): StoredPairingCredentials {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, "utf-8"));
        if (
          typeof parsed.pin === "string" &&
          typeof parsed.bootstrapToken === "string" &&
          typeof parsed.cookieSecret === "string" &&
          Array.isArray(parsed.sessionTokens)
        ) {
          if (typeof parsed.siriToken !== "string" || !parsed.siriToken.trim()) {
            parsed.siriToken = crypto.randomBytes(32).toString("hex");
            fs.writeFileSync(this.configPath, JSON.stringify(parsed, null, 2), {
              encoding: "utf-8",
              mode: 0o600,
            });
          }
          return parsed as StoredPairingCredentials;
        }
      }
    } catch {
      // Regenerate corrupted credentials
    }

    const creds: StoredPairingCredentials = {
      pin: generateSixDigitPin(),
      bootstrapToken: crypto.randomBytes(16).toString("hex"),
      cookieSecret: crypto.randomBytes(32).toString("hex"),
      sessionTokens: [],
      siriToken: crypto.randomBytes(32).toString("hex"),
      createdAt: new Date().toISOString(),
    };
    this.creds = creds;
    this.saveCredentials();
    return creds;
  }

  private saveCredentials(): void {
    const dir = path.dirname(this.configPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    fs.writeFileSync(this.configPath, JSON.stringify(this.creds, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
    fs.chmodSync(this.configPath, 0o600);
  }
}
