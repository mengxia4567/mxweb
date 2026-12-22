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

export function makeTVSourceTestCacheKey(source: string, id: string) {
  return JSON.stringify([source, id]);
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

function readRawStore(): TVSourceTestCacheStore {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(TV_SOURCE_TEST_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed as TVSourceTestCacheStore;
  } catch {
    return {};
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
  const pruned = pruneStore(readRawStore(), now);
  if (pruned.changed) writeStore(pruned.store);
  return pruned.store;
}

export function writeTVSourceTestCache(
  source: string,
  id: string,
  entry: Omit<TVSourceTestCacheEntry, 'testedAt'>,
  testedAt = Date.now()
) {
  if (typeof window === 'undefined') return;
  const store = readTVSourceTestCache(testedAt);
  store[makeTVSourceTestCacheKey(source, id)] = { ...entry, testedAt };
  const pruned = pruneStore(store, testedAt);
  writeStore(pruned.store);
}

export function deleteTVSourceTestCache(source: string, id: string) {
  if (typeof window === 'undefined') return;
  const store = readTVSourceTestCache();
  const key = makeTVSourceTestCacheKey(source, id);
  if (!(key in store)) return;
  delete store[key];
  writeStore(store);
}
