const DEFAULT_TTL_MS = Number(process.env.CACHE_TTL_MS) || 30_000;

function createCacheService({ ttlMs = DEFAULT_TTL_MS, now = () => Date.now() } = {}) {
  const entries = new Map();

  const removeExpired = () => {
    const currentTime = now();
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= currentTime) {
        entries.delete(key);
      }
    }
  };

  return {
    keys: {
      tasksList: () => 'tasks:list',
      task: (id) => `task:${id}`,
    },

    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= now()) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },

    set(key, value) {
      if (value === null || value === undefined) return value;
      entries.set(key, { value, expiresAt: now() + ttlMs });
      return value;
    },

    delete(key) {
      return entries.delete(key);
    },

    clear() {
      entries.clear();
    },

    size() {
      removeExpired();
      return entries.size;
    },
  };
}

module.exports = { createCacheService, DEFAULT_TTL_MS };
