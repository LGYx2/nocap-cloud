import { randomBytes } from "node:crypto";

/**
 * Short-lived, one-time values kept in memory: passkey challenges and half-finished sign-ins.
 * A restart drops them, and the person simply starts again.
 */
export class Pending<T> {
  private readonly items = new Map<string, { value: T; expires: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly max = 2000,
  ) {}

  add(value: T, now = Date.now()): string {
    for (const [key, item] of this.items) if (item.expires <= now) this.items.delete(key);
    if (this.items.size >= this.max) {
      const oldest = this.items.keys().next().value;
      if (oldest !== undefined) this.items.delete(oldest);
    }
    const id = randomBytes(24).toString("base64url");
    this.items.set(id, { value, expires: now + this.ttlMs });
    return id;
  }

  get(id: string, now = Date.now()): T | null {
    const item = this.items.get(id);
    return item && item.expires > now ? item.value : null;
  }

  /** Returns the value and forgets it, so it works only once. */
  take(id: string, now = Date.now()): T | null {
    const value = this.get(id, now);
    this.items.delete(id);
    return value;
  }
}
