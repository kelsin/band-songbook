/**
 * Per-process failed-attempt limiter. A key that has failed `max` times within
 * a fixed window (starting at its first failure) is blocked until the window
 * ends. In memory only: it resets on restart and is not shared between processes.
 */
export class AttemptLimiter {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max = 5,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Milliseconds until `key` may try again; 0 if it may try now. */
  retryAfterMs(key: string): number {
    const entry = this.live(key);
    return entry && entry.count >= this.max ? entry.resetAt - this.now() : 0;
  }

  fail(key: string): void {
    const entry = this.live(key);
    if (entry) entry.count++;
    else {
      this.sweep();
      this.failures.set(key, { count: 1, resetAt: this.now() + this.windowMs });
    }
  }

  reset(key: string): void {
    this.failures.delete(key);
  }

  private live(key: string) {
    const entry = this.failures.get(key);
    if (entry && entry.resetAt <= this.now()) {
      this.failures.delete(key);
      return undefined;
    }
    return entry;
  }

  /** Bounds memory: drop expired entries once the map grows. */
  private sweep() {
    if (this.failures.size < 10_000) return;
    for (const key of [...this.failures.keys()]) this.live(key);
  }
}
