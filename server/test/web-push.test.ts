import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  generateVapidKeys,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  WebPushService,
} from "../src/push/webPush.js";
import { BotDatabase } from "../src/db/database.js";

describe("zero-dependency Web Push (RFC 8291 / 8292)", () => {
  it("generates VAPID EC P-256 keys and valid JWT auth header", () => {
    const keys = generateVapidKeys();
    expect(keys.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(keys.privateKey).toContain("-----BEGIN PRIVATE KEY-----");

    const header = buildVapidAuthHeader({
      audience: "https://web.push.apple.com",
      subject: "mailto:antigravity-bot@localhost",
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
    });

    expect(header).toMatch(/^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]{87}$/);
  });

  it("encrypts payload using RFC 8291 aes128gcm with valid headers", () => {
    // Generate receiver ECDH P-256 keypair
    const receiverEcdh = crypto.createECDH("prime256v1");
    receiverEcdh.generateKeys();
    const p256dh = receiverEcdh.getPublicKey("base64url");
    const auth = crypto.randomBytes(16).toString("base64url");

    const payload = JSON.stringify({ title: "Test", body: "Hello iPhone SE!" });
    const encrypted = encryptWebPushPayload({
      payload,
      p256dh,
      auth,
    });

    expect(encrypted.ciphertext).toBeInstanceOf(Buffer);
    expect(encrypted.ciphertext.length).toBeGreaterThan(payload.length + 86);
    expect(encrypted.contentEncoding).toBe("aes128gcm");
  });

  it("stores, lists, and auto-prunes push subscriptions in BotDatabase", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "push-test-"));
    const db = new BotDatabase(path.join(tmp, "db.sqlite"), path.join(tmp, "ws"));

    const receiverEcdh = crypto.createECDH("prime256v1");
    receiverEcdh.generateKeys();
    const p256dh = receiverEcdh.getPublicKey("base64url");
    const auth = crypto.randomBytes(16).toString("base64url");

    const sub1 = {
      endpoint: "https://web.push.apple.com/sub/1",
      keys: { p256dh, auth },
      label: "iPhone SE 2022",
    };
    db.upsertPushSubscription(sub1);

    const list = db.listPushSubscriptions();
    expect(list).toHaveLength(1);
    expect(list[0].endpoint).toBe("https://web.push.apple.com/sub/1");
    expect(list[0].label).toBe("iPhone SE 2022");

    // Mock fetch for WebPushService
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fakeFetch = async (url: string, init: any) => {
      calls.push({ url, headers: init.headers });
      if (url.includes("/sub/prune")) {
        return { status: 410, ok: false } as any;
      }
      return { status: 201, ok: true } as any;
    };

    db.upsertPushSubscription({
      endpoint: "https://web.push.apple.com/sub/prune",
      keys: { p256dh, auth },
    });

    const pushService = new WebPushService({
      db,
      vapidPath: path.join(tmp, "vapid.json"),
      fetchFn: fakeFetch as any,
    });

    const result = await pushService.notifyAll({
      title: "Task Complete",
      body: "Antigravity finished your request.",
    });

    expect(result.deliveredCount).toBe(1);
    expect(result.prunedCount).toBe(1);
    expect(db.listPushSubscriptions()).toHaveLength(1);

    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
