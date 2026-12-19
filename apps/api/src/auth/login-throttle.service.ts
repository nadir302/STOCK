import { Injectable } from '@nestjs/common';
import { loadAppConfig } from '../config/env.js';

interface Bucket {
  count: number;
  resetAt: number;
}

export interface ThrottleDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

@Injectable()
export class LoginThrottleService {
  private readonly windowMs: number;
  private readonly limit: number;
  private readonly ipBuckets = new Map<string, Bucket>();
  private readonly identityBuckets = new Map<string, Bucket>();
  private nowFn: () => number = () => Date.now();

  constructor() {
    const config = loadAppConfig();
    this.windowMs = config.loginThrottleWindowSeconds * 1000;
    this.limit = config.loginThrottleLimit;
  }

  /**
   * Independent IP and identity buckets. All login attempts (success and failure)
   * are counted when the request is allowed through throttle. A request is
   * blocked when EITHER dimension exceeds quota (independent enforcement).
   * When blocked, no bucket is incremented. Retry-After is the remaining time of
   * the blocking bucket; when both block, the larger remaining time is returned.
   */
  consume(ip: string, identity: string, now = this.nowFn()): ThrottleDecision {
    const ipKey = this.normalizeIp(ip);
    const identityKey = this.normalizeIdentity(identity);
    this.pruneIfExpired(this.ipBuckets, ipKey, now);
    this.pruneIfExpired(this.identityBuckets, identityKey, now);

    const ipBucket = this.ipBuckets.get(ipKey);
    const identityBucket = this.identityBuckets.get(identityKey);
    const ipBlocked = (ipBucket?.count ?? 0) >= this.limit;
    const identityBlocked = (identityBucket?.count ?? 0) >= this.limit;
    if (ipBlocked || identityBlocked) {
      const blocked = [ipBlocked ? ipBucket : undefined, identityBlocked ? identityBucket : undefined];
      return {
        allowed: false,
        retryAfterSeconds: this.retryAfterSeconds(blocked, now),
      };
    }

    // Count all attempts (success and failure) to avoid account/IP probing.
    this.increment(this.ipBuckets, ipKey, now);
    this.increment(this.identityBuckets, identityKey, now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  // Exposed for tests.
  reset(): void {
    this.ipBuckets.clear();
    this.identityBuckets.clear();
  }

  // Exposed for tests (fake clock).
  setClock(nowFn: () => number): void {
    this.nowFn = nowFn;
  }

  private increment(store: Map<string, Bucket>, key: string, now: number): void {
    const existing = store.get(key);
    if (!existing || existing.resetAt <= now) {
      store.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    existing.count += 1;
  }

  private pruneIfExpired(store: Map<string, Bucket>, key: string, now: number): void {
    const existing = store.get(key);
    if (existing && existing.resetAt <= now) {
      store.delete(key);
    }
  }

  private normalizeIp(ip: string): string {
    const normalized = (ip || '').trim().toLowerCase();
    return normalized || 'unknown-ip';
  }

  private normalizeIdentity(identity: string): string {
    return (identity || '').trim().toLowerCase();
  }

  private retryAfterSeconds(buckets: Array<Bucket | undefined>, now: number): number {
    const resets = buckets
      .filter((b): b is Bucket => Boolean(b && b.count >= this.limit && b.resetAt > now))
      .map((b) => b.resetAt);
    if (resets.length === 0) return Math.max(1, Math.ceil(this.windowMs / 1000));
    // Larger remaining time when multiple buckets block.
    return Math.max(1, Math.ceil((Math.max(...resets) - now) / 1000));
  }
}
