import {
  deleteTVSourceTestCache,
  findTVSourceTestCacheEntry,
  makeTVSourceTestCacheKey,
  readTVSourceTestCache,
  TV_SOURCE_TEST_CACHE_KEY,
  TV_SOURCE_TEST_CACHE_MAX_ENTRIES,
  TV_SOURCE_TEST_CACHE_TTL_MS,
  writeTVSourceTestCache,
} from '../tv-source-test-cache';

class MemoryStorage {
  private values = new Map<string, string>();

  get length() {
    return this.values.size;
  }

  key(index: number) {
    return Array.from(this.values.keys())[index] ?? null;
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  clear() {
    this.values.clear();
  }
}

function makeEntry(score: number, testedAt: number, line?: string) {
  return {
    quality: '1080p',
    loadSpeed: '2.0MB/s',
    pingTime: 120,
    bitrate: '4Mbps',
    score,
    weight: 10,
    line,
    testedAt,
  };
}

describe('TV source test cache', () => {
  const originalWindow = global.window;
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: { localStorage: storage },
    });
  });

  afterAll(() => {
    Object.defineProperty(global, 'window', {
      configurable: true,
      value: originalWindow,
    });
  });

  it('finds an exact line before falling back to the newest cached line', () => {
    const cache = {
      [makeTVSourceTestCacheKey('bridge', '1', 'line-a')]: makeEntry(
        80,
        100,
        'line-a'
      ),
      [makeTVSourceTestCacheKey('bridge', '1', 'line-b')]: makeEntry(
        90,
        200,
        'line-b'
      ),
    };

    expect(findTVSourceTestCacheEntry(cache, 'bridge', '1', 'line-a')).toEqual(
      expect.objectContaining({ score: 80, line: 'line-a' })
    );
    expect(findTVSourceTestCacheEntry(cache, 'bridge', '1')).toEqual(
      expect.objectContaining({ score: 90, line: 'line-b' })
    );
  });

  it('reads legacy untagged entries and deletes every line for a failed source', () => {
    const legacy = makeEntry(75, Date.now());
    storage.setItem(
      TV_SOURCE_TEST_CACHE_KEY,
      JSON.stringify({
        [makeTVSourceTestCacheKey('source-a', '1')]: legacy,
        [makeTVSourceTestCacheKey('source-b', '2')]: makeEntry(60, Date.now()),
      })
    );

    expect(findTVSourceTestCacheEntry(readTVSourceTestCache(), 'source-a', '1')).toEqual(
      legacy
    );

    writeTVSourceTestCache('source-a', '1', makeEntry(80, Date.now(), 'line-a'), Date.now(), 'line-a');
    deleteTVSourceTestCache('source-a', '1');

    const remaining = readTVSourceTestCache();
    expect(
      Object.keys(remaining).filter((key) => key.includes('source-a'))
    ).toHaveLength(0);
    expect(remaining[makeTVSourceTestCacheKey('source-b', '2')]).toBeDefined();
  });

  it('prunes expired/corrupt entries and keeps the newest 200 entries', () => {
    const now = Date.now();
    const stored: Record<string, unknown> = {
      expired: makeEntry(10, now - TV_SOURCE_TEST_CACHE_TTL_MS - 1),
      corrupt: { quality: 'bad' },
    };
    for (let index = 0; index < TV_SOURCE_TEST_CACHE_MAX_ENTRIES + 5; index += 1) {
      stored[`source-${index}`] = makeEntry(index, now - index);
    }
    storage.setItem(TV_SOURCE_TEST_CACHE_KEY, JSON.stringify(stored));

    const cache = readTVSourceTestCache(now);

    expect(Object.keys(cache)).toHaveLength(TV_SOURCE_TEST_CACHE_MAX_ENTRIES);
    expect(cache.expired).toBeUndefined();
    expect(cache.corrupt).toBeUndefined();
    expect(cache['source-0']).toBeDefined();
  });
});
