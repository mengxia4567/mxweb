export type TVSourceTestCacheEntry = {
  quality: string;
  loadSpeed: string;
  pingTime: number;
  bitrate: string;
  score: number;
  weight: number;
  line?: string;
  testedAt: number;
};

export const TV_SOURCE_TEST_CACHE_KEY = 'moontv_tv_source_test_cache_v1';
export const TV_SOURCE_TEST_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const TV_SOURCE_TEST_CACHE_MAX_ENTRIES = 200;

type TVSourceTestCacheStore = Record<string, TVSourceTestCacheEntry>;

export function makeTVSourceTestCacheKey(
  source: string,
  id: string,
  line?: string
) {
  return line
    ? JSON.stringify([source, id, line])
    : JSON.stringify([source, id]);
}

function parseTVSourceTestCacheKey(
  key: string
): { source: string; id: string; line?: string } | null {
  try {
    const parsed = JSON.parse(key);
    if (
      !Array.isArray(parsed) ||
      parsed.length < 2 ||
      typeof parsed[0] !== 'string' ||
      typeof parsed[1] !== 'string' ||
      (parsed.length > 2 && typeof parsed[2] !== 'string')
    ) {
      return null;
    }
    return {
      source: parsed[0],
      id: parsed[1],
      line: parsed[2] || undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Resolve the best cached result for a source. Prefer the requested line (or
 * the untagged key for single-line sources), then fall back to the newest
 * cached line for the same source + id. TVBox list rows often do not know
 * their active line until detail/probing finishes, so an exact-only lookup
 * would miss fresh cache entries on revisit.
 */
export function findTVSourceTestCacheEntry(
  cache: Record<string, TVSourceTestCacheEntry>,
  source: string,
  id: string,
  line?: string
): TVSourceTestCacheEntry | undefined {
  const exact = cache[makeTVSourceTestCacheKey(source, id, line)];
  if (exact) return exact;

  const untagged = cache[makeTVSourceTestCacheKey(source, id)];
  if (untagged) return untagged;

  let newest: TVSourceTestCacheEntry | undefined;
  for (const [key, entry] of Object.entries(cache)) {
    const parsed = parseTVSourceTestCacheKey(key);
    if (!parsed || parsed.source !== source || parsed.id !== id) continue;
    if (!newest || entry.testedAt > newest.testedAt) newest = entry;
  }
  return newest;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isCacheEntry(value: unknown): value is TVSourceTestCacheEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.quality === 'string' &&
    typeof entry.loadSpeed === 'string' &&
    isFiniteNumber(entry.pingTime) &&
    typeof entry.bitrate === 'string' &&
    isFiniteNumber(entry.score) &&
    isFiniteNumber(entry.weight) &&
    (entry.line === undefined || typeof entry.line === 'string') &&
    isFiniteNumber(entry.testedAt)
  );
}

function readRawStore(): {
  store: TVSourceTestCacheStore;
  corrupted: boolean;
} {
  if (typeof window === 'undefined') return { store: {}, corrupted: false };
  try {
    const raw = window.localStorage.getItem(TV_SOURCE_TEST_CACHE_KEY);
    if (!raw) return { store: {}, corrupted: false };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { store: {}, corrupted: true };
    }
    return { store: parsed as TVSourceTestCacheStore, corrupted: false };
  } catch {
    return { store: {}, corrupted: true };
  }
}

function writeStore(store: TVSourceTestCacheStore) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      TV_SOURCE_TEST_CACHE_KEY,
      JSON.stringify(store)
    );
  } catch {
    // Quota or privacy-mode failures should not break source probing.
  }
}

function pruneStore(
  store: TVSourceTestCacheStore,
  now: number
): { store: TVSourceTestCacheStore; changed: boolean } {
  const originalKeys = Object.keys(store);
  const freshEntries = Object.entries(store)
    .filter(([, entry]) => {
      if (!isCacheEntry(entry)) return false;
      const age = now - entry.testedAt;
      return age >= 0 && age < TV_SOURCE_TEST_CACHE_TTL_MS;
    })
    .sort((a, b) => b[1].testedAt - a[1].testedAt)
    .slice(0, TV_SOURCE_TEST_CACHE_MAX_ENTRIES);

  const cleaned: TVSourceTestCacheStore = {};
  for (const [key, entry] of freshEntries) {
    cleaned[key] = entry;
  }
  return {
    store: cleaned,
    changed: freshEntries.length !== originalKeys.length,
  };
}

export function readTVSourceTestCache(
  now = Date.now()
): Record<string, TVSourceTestCacheEntry> {
  const { store, corrupted } = readRawStore();
  const pruned = pruneStore(store, now);
  if (corrupted || pruned.changed) writeStore(pruned.store);
  return pruned.store;
}

export function writeTVSourceTestCache(
  source: string,
  id: string,
  entry: Omit<TVSourceTestCacheEntry, 'testedAt'>,
  testedAt = Date.now(),
  line = entry.line
) {
  if (typeof window === 'undefined') return;
  const store = readTVSourceTestCache(testedAt);
  const cacheLine = line || undefined;
  store[makeTVSourceTestCacheKey(source, id, cacheLine)] = {
    ...entry,
    line: entry.line || cacheLine,
    testedAt,
  };
  const pruned = pruneStore(store, testedAt);
  writeStore(pruned.store);
}

export function deleteTVSourceTestCache(
  source: string,
  id: string,
  line?: string
) {
  if (typeof window === 'undefined') return;
  const store = readTVSourceTestCache();
  let changed = false;
  if (line) {
    const key = makeTVSourceTestCacheKey(source, id, line);
    if (key in store) {
      delete store[key];
      changed = true;
    }
  } else {
    for (const key of Object.keys(store)) {
      const parsed = parseTVSourceTestCacheKey(key);
      if (parsed?.source === source && parsed.id === id) {
        delete store[key];
        changed = true;
      }
    }
  }
  if (changed) writeStore(store);
}
