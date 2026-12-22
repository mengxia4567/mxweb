export const SEARCH_CACHE_MAX_BYTES = Math.floor(3.5 * 1024 * 1024);
export const SEARCH_CACHE_MAX_RESULTS = 500;

const SEARCH_CACHE_KEY_PREFIX = 'search_cache_';

export type SearchCacheWritePayload = {
  status: 'complete' | 'partial';
  results: unknown[];
  query: string;
  updatedAt: number;
};

type SessionStorageLike = Pick<
  Storage,
  'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'
>;

function getSerializedByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).length;
  }
  return value.length * 2;
}

export function serializeSearchCachePayload(
  payload: SearchCacheWritePayload,
  options: {
    maxBytes?: number;
    maxResults?: number;
  } = {}
): string | null {
  const maxBytes = options.maxBytes ?? SEARCH_CACHE_MAX_BYTES;
  const maxResults = options.maxResults ?? SEARCH_CACHE_MAX_RESULTS;
  const results =
    payload.results.length > maxResults
      ? payload.results.slice(0, maxResults)
      : payload.results;
  const serialized = JSON.stringify({ ...payload, results });

  return getSerializedByteLength(serialized) <= maxBytes ? serialized : null;
}

function getSearchCacheEntries(
  storage: SessionStorageLike,
  keepKey: string
): Array<{ key: string; updatedAt: number }> {
  const entries: Array<{ key: string; updatedAt: number }> = [];

  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (!key || key === keepKey || !key.startsWith(SEARCH_CACHE_KEY_PREFIX)) {
        continue;
      }

      let updatedAt = 0;
      try {
        const raw = storage.getItem(key);
        const parsed = raw ? JSON.parse(raw) : null;
        if (typeof parsed?.updatedAt === 'number') {
          updatedAt = parsed.updatedAt;
        }
      } catch {
        // 旧缓存格式损坏时按最旧处理
      }
      entries.push({ key, updatedAt });
    }
  } catch {
    return [];
  }

  return entries;
}

export function writeSearchCache(params: {
  storage: SessionStorageLike | null | undefined;
  key: string;
  payload: SearchCacheWritePayload;
  maxBytes?: number;
  maxResults?: number;
}): boolean {
  const { storage, key, payload, maxBytes, maxResults } = params;
  if (!storage) return false;

  let serialized: string | null = null;
  try {
    serialized = serializeSearchCachePayload(payload, {
      maxBytes,
      maxResults,
    });
  } catch {
    return false;
  }
  if (serialized === null) return false;

  try {
    storage.setItem(key, serialized);
    return true;
  } catch {
    // QuotaExceededError 等存储异常交给旧缓存清理后重试，不向页面报错。
  }

  const entries = getSearchCacheEntries(storage, key).sort(
    (a, b) => a.updatedAt - b.updatedAt
  );
  for (const entry of entries) {
    try {
      storage.removeItem(entry.key);
    } catch {
      continue;
    }
    try {
      storage.setItem(key, serialized);
      return true;
    } catch {
      // 继续尝试清理下一条旧搜索结果缓存
    }
  }

  return false;
}
