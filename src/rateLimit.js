// Sliding-window rate limit kept in process memory. Good enough for one
// instance; with several instances the window would move to Redis (see
// ARCHITECTURE.md, "What breaks first at 100,000 fans").
const windows = new Map();

export function rateLimit({ key, limit, windowMs }) {
  const now = Date.now();
  const hits = (windows.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    windows.set(key, hits);
    return { allowed: false, retryAfterMs: windowMs - (now - hits[0]) };
  }
  hits.push(now);
  windows.set(key, hits);
  return { allowed: true, remaining: limit - hits.length };
}

// Keep the map from growing with every user id that ever chatted.
setInterval(() => {
  const now = Date.now();
  for (const [key, hits] of windows) {
    if (!hits.length || now - hits[hits.length - 1] > 10 * 60 * 1000) windows.delete(key);
  }
}, 10 * 60 * 1000).unref();
