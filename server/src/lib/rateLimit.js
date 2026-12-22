/**
 * Sliding-window rate limiter kept in memory. When a shared counter is available
 * (redis, via bus.incrWindow) we use a fixed window there instead so the limit holds
 * across instances.
 */
export function createRateLimiter({ limit, windowMs, shared = null, prefix = 'rl' }) {
  const hits = new Map();

  // forget idle keys so memory doesn't grow forever
  const sweep = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [k, arr] of hits) if (!arr.length || arr[arr.length - 1] < cutoff) hits.delete(k);
  }, Math.max(windowMs, 10_000));
  sweep.unref?.();

  return {
    async hit(key) {
      if (shared) {
        const n = await shared(`${prefix}:${key}:${Math.floor(Date.now() / windowMs)}`, windowMs);
        return { allowed: n <= limit, remaining: Math.max(0, limit - n), retryAfterMs: windowMs - (Date.now() % windowMs) };
      }
      const now = Date.now();
      const arr = (hits.get(key) || []).filter((t) => t > now - windowMs);
      if (arr.length >= limit) {
        hits.set(key, arr);
        return { allowed: false, remaining: 0, retryAfterMs: arr[0] + windowMs - now };
      }
      arr.push(now);
      hits.set(key, arr);
      return { allowed: true, remaining: limit - arr.length, retryAfterMs: 0 };
    },
  };
}
