import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PushNotifyRequest, PushNotifyResponse, PushSubscriptionRecord } from "../../../shared/types.js";
import { getAppPaths } from "../config.js";
import type { BotDatabase } from "../db/database.js";

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export interface EncryptedPayload {
  ciphertext: Buffer;
  contentEncoding: "aes128gcm";
}

export function base64UrlEncode(buf: Buffer): string {
  return buf.toString("base64url");
}

export function base64UrlDecode(str: string): Buffer {
  return Buffer.from(str, "base64url");
}

export function generateVapidKeys(): VapidKeys {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const rawPublic = ecdh.getPublicKey(); // 65-byte uncompressed point
  const publicKey = base64UrlEncode(rawPublic);

  const keypair = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  // Re-derive standard uncompressed public key from keypair
  const jwk = crypto.createPublicKey(keypair.publicKey).export({ format: "jwk" });
  const x = base64UrlDecode(jwk.x!);
  const y = base64UrlDecode(jwk.y!);
  const fullPublic = Buffer.concat([Buffer.from([0x04]), x, y]);

  return {
    publicKey: base64UrlEncode(fullPublic),
    privateKey: keypair.privateKey,
  };
}

export function loadOrGenerateVapidKeys(vapidPath?: string): VapidKeys {
  const p = vapidPath ?? getAppPaths().vapidPath;
  try {
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, "utf-8")) as Partial<VapidKeys>;
      if (parsed.publicKey && parsed.privateKey) {
        return parsed as VapidKeys;
      }
    }
  } catch {
    // Regenerate
  }

  const generated = generateVapidKeys();
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  fs.writeFileSync(p, JSON.stringify(generated, null, 2), { encoding: "utf-8", mode: 0o600 });
  return generated;
}

export function buildVapidAuthHeader(options: {
  audience: string;
  subject: string;
  publicKey: string;
  privateKey: string;
  expirationSeconds?: number;
}): string {
  const exp = Math.floor(Date.now() / 1000) + (options.expirationSeconds ?? 12 * 3600);
  const header = base64UrlEncode(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = base64UrlEncode(
    Buffer.from(
      JSON.stringify({
        aud: options.audience,
        exp,
        sub: options.subject,
      }),
    ),
  );

  const unsigned = `${header}.${payload}`;
  const signer = crypto.createSign("SHA256");
  signer.update(unsigned);
  const sig = signer.sign({
    key: options.privateKey,
    dsaEncoding: "ieee-p1363",
  });

  const jwt = `${unsigned}.${base64UrlEncode(sig)}`;
  return `vapid t=${jwt}, k=${options.publicKey}`;
}

export function encryptWebPushPayload(options: {
  payload: string | Buffer;
  p256dh: string;
  auth: string;
}): EncryptedPayload {
  const userPublicKey = base64UrlDecode(options.p256dh);
  const userAuth = base64UrlDecode(options.auth);
  const rawPayload = typeof options.payload === "string" ? Buffer.from(options.payload, "utf-8") : options.payload;

  // Ephemeral server keypair
  const localEcdh = crypto.createECDH("prime256v1");
  localEcdh.generateKeys();
  const localPublicKey = localEcdh.getPublicKey(); // 65 bytes
  const sharedSecret = localEcdh.computeSecret(userPublicKey);

  // Derive IKM via HKDF with userAuth
  const authInfo = Buffer.from("WebPush: info\0", "utf-8");
  const ikmBuffer = Buffer.from(crypto.hkdfSync("sha256", sharedSecret, userAuth, authInfo, 32));

  // Derive PRK and CEK / Nonce
  const salt = crypto.randomBytes(16);
  const keyInfo = Buffer.from("Content-Encoding: aes128gcm\0", "utf-8");
  const nonceInfo = Buffer.from("Content-Encoding: nonce\0", "utf-8");

  const cek = Buffer.from(crypto.hkdfSync("sha256", ikmBuffer, salt, keyInfo, 16));
  const nonce = Buffer.from(crypto.hkdfSync("sha256", ikmBuffer, salt, nonceInfo, 12));

  // RFC 8291 record framing: payload + 0x02 delimiter
  const padded = Buffer.concat([rawPayload, Buffer.from([0x02])]);

  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  // Record header (RFC 8291 Section 4):
  // salt (16) || rs (4) || idlen (1) || keyid (65 bytes uncompressed server public key)
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const idLen = Buffer.from([localPublicKey.length]);

  const recordHeader = Buffer.concat([salt, rs, idLen, localPublicKey]);
  const ciphertext = Buffer.concat([recordHeader, encrypted]);

  return {
    ciphertext,
    contentEncoding: "aes128gcm",
  };
}

export interface WebPushServiceOptions {
  db: BotDatabase;
  vapidPath?: string;
  subject?: string;
  fetchFn?: typeof fetch;
}

export class WebPushService {
  private readonly db: BotDatabase;
  private readonly vapidKeys: VapidKeys;
  private readonly subject: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: WebPushServiceOptions) {
    this.db = options.db;
    this.vapidKeys = loadOrGenerateVapidKeys(options.vapidPath);
    this.subject = options.subject ?? "mailto:antigravity-bot@localhost";
    this.fetchFn = options.fetchFn ?? fetch;
  }

  public getPublicKey(): string {
    return this.vapidKeys.publicKey;
  }

  public async notifyAll(request: PushNotifyRequest): Promise<PushNotifyResponse> {
    const subscriptions = this.db.listPushSubscriptions();
    let deliveredCount = 0;
    let prunedCount = 0;

    const payloadText = JSON.stringify({
      title: request.title,
      body: request.body,
      tag: request.tag ?? "antigravity-bot",
      url: request.url ?? (request.botId ? `/?bot=${encodeURIComponent(request.botId)}` : "/"),
      botId: request.botId,
      approvalId: request.approvalId,
      ts: Date.now(),
    });

    for (const sub of subscriptions) {
      const ok = await this.deliverToOne(sub, payloadText);
      if (ok === "delivered") {
        deliveredCount += 1;
      } else if (ok === "pruned") {
        prunedCount += 1;
      }
    }

    return { ok: true, deliveredCount, prunedCount };
  }

  private async deliverToOne(
    sub: PushSubscriptionRecord,
    payloadText: string,
  ): Promise<"delivered" | "pruned" | "failed"> {
    try {
      const url = new URL(sub.endpoint);
      const audience = `${url.protocol}//${url.host}`;
      const vapidHeader = buildVapidAuthHeader({
        audience,
        subject: this.subject,
        publicKey: this.vapidKeys.publicKey,
        privateKey: this.vapidKeys.privateKey,
      });

      const encrypted = encryptWebPushPayload({
        payload: payloadText,
        p256dh: sub.p256dh,
        auth: sub.auth,
      });

      const res = await this.fetchFn(sub.endpoint, {
        method: "POST",
        headers: {
          Authorization: vapidHeader,
          "Content-Encoding": encrypted.contentEncoding,
          "Content-Type": "application/octet-stream",
          TTL: "3600",
          Urgency: "high",
        },
        body: encrypted.ciphertext as any,
      });

      if (res.status === 404 || res.status === 410) {
        this.db.deletePushSubscription(sub.endpoint);
        return "pruned";
      }

      if (res.ok || res.status === 201) {
        return "delivered";
      }
      return "failed";
    } catch {
      return "failed";
    }
  }
}
