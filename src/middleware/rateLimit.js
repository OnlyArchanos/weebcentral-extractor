const activeStores = [];
const activeTimers = [];

/**
 * Creates a proxy-aware per-IP fixed-window rate-limiting Express middleware.
 */
export function createRateLimiter({ name, windowMs, maxRequests }) {
  const buckets = new Map();
  activeStores.push(buckets);

  const sweepMs = Math.max(60_000, Math.min(windowMs, 300_000));
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
      if (now >= entry.resetAt) {
        buckets.delete(key);
      }
    }
  }, sweepMs);
  timer.unref();
  activeTimers.push(timer);

  return (req, res, next) => {
    const now = Date.now();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${name}:${ip}`;
    const entry = buckets.get(key);

    if (!entry || now >= entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (entry.count < maxRequests) {
      entry.count++;
      return next();
    }

    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
      error: 'Too many requests. Please wait before trying again.',
      code: 'rate_limited',
      retryAfterSeconds
    });
  };
}

/**
 * Clears all active rate-limiter bucket stores (intended for test isolation).
 */
export function clearRateLimiters() {
  for (const buckets of activeStores) {
    buckets.clear();
  }
}

/**
 * Stops all background sweep timers created by rate limiters.
 */
export function stopRateLimiterTimers() {
  for (const timer of activeTimers) {
    clearInterval(timer);
  }
  activeTimers.length = 0;
}
