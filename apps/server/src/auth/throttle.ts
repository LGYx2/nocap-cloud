// Slows down guessing against one account, whatever address the guesses come from. The limit per
// address (@fastify/rate-limit) does not stop someone who guesses from many addresses.

interface Entry {
  failures: number;
  lockedUntil: number;
  touched: number;
}

const FORGET_AFTER = 24 * 60 * 60_000;
const MAX_ENTRIES = 10_000;

export class Throttle {
  private readonly entries = new Map<string, Entry>();

  constructor(
    /** Wrong tries before the first wait. */
    private readonly allowed: number,
    private readonly firstWaitMs: number,
    private readonly maxWaitMs: number,
  ) {}

  /** Milliseconds left to wait, or 0. */
  wait(key: string, now = Date.now()): number {
    return Math.max((this.entries.get(key)?.lockedUntil ?? 0) - now, 0);
  }

  /** Counts a wrong try. Each one past the limit doubles the wait. */
  fail(key: string, now = Date.now()): void {
    const old = this.entries.get(key);
    const entry =
      old && now - old.touched < FORGET_AFTER ? old : { failures: 0, lockedUntil: 0, touched: now };
    entry.failures += 1;
    entry.touched = now;
    const over = entry.failures - this.allowed;
    if (over >= 0) {
      entry.lockedUntil =
        now + Math.min(this.firstWaitMs * 2 ** Math.min(over, 20), this.maxWaitMs);
    }
    // Re-insert, so the map stays ordered by last use and the oldest entry is the first one.
    this.entries.delete(key);
    this.entries.set(key, entry);
    if (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }

  clear(key: string): void {
    this.entries.delete(key);
  }
}
