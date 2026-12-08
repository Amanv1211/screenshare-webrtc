/**
 * Fixed-window counter keyed by an arbitrary string (e.g. client IP).
 * Used for WebSocket upgrades, which express-rate-limit doesn't see.
 */
export class FixedWindowLimiter {
  #limit;
  #windowMs;
  #entries = new Map();
  #sweeper;

  constructor({ limit, windowMs }) {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#sweeper = setInterval(() => this.#sweep(), windowMs * 5);
    this.#sweeper.unref(); // never keep the process alive on its own
  }

  allow(key, now = Date.now()) {
    const entry = this.#entries.get(key);
    if (!entry || now - entry.start >= this.#windowMs) {
      this.#entries.set(key, { start: now, count: 1 });
      return true;
    }
    if (entry.count >= this.#limit) return false;
    entry.count++;
    return true;
  }

  #sweep(now = Date.now()) {
    for (const [key, entry] of this.#entries) {
      if (now - entry.start >= this.#windowMs) this.#entries.delete(key);
    }
  }

  stop() {
    clearInterval(this.#sweeper);
    this.#entries.clear();
  }
}
