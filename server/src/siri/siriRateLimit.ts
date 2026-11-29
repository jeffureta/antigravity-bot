export interface RateLimitOptions {
  maxRequests?: number;
  windowMs?: number;
}

export interface RateLimitResult {
  limited: boolean;
  remaining: number;
  retryAfterSec?: number;
}

interface ClientBucket {
  count: number;
  resetAt: number;
}

export class SiriRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, ClientBucket>();
  private lastPrune = Date.now();

  constructor(options: RateLimitOptions = {}) {
    this.maxRequests = options.maxRequests ?? 30;
    this.windowMs = options.windowMs ?? 60_000;
  }

  public checkLimit(clientKey: string): RateLimitResult {
    const now = Date.now();
    if (now - this.lastPrune > 60_000) {
      this.prune(now);
    }

    const key = clientKey.trim() || "unknown";
    let bucket = this.buckets.get(key);

    if (!bucket || now >= bucket.resetAt) {
      bucket = {
        count: 1,
        resetAt: now + this.windowMs,
      };
      this.buckets.set(key, bucket);
      return { limited: false, remaining: this.maxRequests - 1 };
    }

    if (bucket.count >= this.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      return {
        limited: true,
        remaining: 0,
        retryAfterSec,
      };
    }

    bucket.count += 1;
    return {
      limited: false,
      remaining: this.maxRequests - bucket.count,
    };
  }

  public reset(clientKey: string): void {
    this.buckets.delete(clientKey.trim());
  }

  private prune(now: number): void {
    this.lastPrune = now;
    for (const [key, bucket] of this.buckets.entries()) {
      if (now >= bucket.resetAt) {
        this.buckets.delete(key);
      }
    }
  }
}
