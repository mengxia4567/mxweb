import {
  serializeSearchCachePayload,
  writeSearchCache,
} from './search-client-cache';

class MemoryStorage {
  private values = new Map<string, string>();

  constructor(private maxBytes = Number.POSITIVE_INFINITY) {}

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
    const currentSize = Array.from(this.values.entries()).reduce(
      (total, [entryKey, entryValue]) =>
        entryKey === key ? total : total + entryValue.length,
      0
    );
    if (currentSize + value.length > this.maxBytes) {
      const error = new Error('QuotaExceededError');
      error.name = 'QuotaExceededError';
      throw error;
    }
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}

function makeResult(id: string, episodes: string[]) {
  return {
    id,
    source: 'source-a',
    episodes,
  };
}

describe('search client cache', () => {
  it('caps whole result entries without truncating episode arrays', () => {
    const results = [
      makeResult('1', ['ep1', 'ep2', 'ep3']),
      makeResult('2', ['ep1']),
      makeResult('3', ['ep1', 'ep2']),
    ];

    const serialized = serializeSearchCachePayload(
      {
        status: 'complete',
        results,
        query: 'test',
        updatedAt: 1,
      },
      { maxBytes: 1024 * 1024, maxResults: 2 }
    );

    expect(serialized).not.toBeNull();
    const parsed = JSON.parse(serialized as string);
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results[0].episodes).toEqual(['ep1', 'ep2', 'ep3']);
  });

  it('skips writes that exceed the serialized size limit', () => {
    const serialized = serializeSearchCachePayload(
      {
        status: 'complete',
        results: [makeResult('1', ['x'.repeat(100)])],
        query: 'test',
        updatedAt: 1,
      },
      { maxBytes: 80 }
    );

    expect(serialized).toBeNull();
  });

  it('evicts the oldest search cache on quota errors and preserves other storage', () => {
    const bookValue = 'b'.repeat(50);
    const oldValue = JSON.stringify({
      updatedAt: 100,
      data: 'o'.repeat(50),
    });
    const newValue = JSON.stringify({
      updatedAt: 200,
      data: 'n'.repeat(50),
    });
    const storage = new MemoryStorage(
      bookValue.length + oldValue.length + newValue.length + 50
    );
    storage.setItem('book_search_cache_keep', bookValue);
    storage.setItem('search_cache_old', oldValue);
    storage.setItem('search_cache_new', newValue);

    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const written = writeSearchCache({
      storage,
      key: 'search_cache_current',
      payload: {
        status: 'complete',
        results: [makeResult('1', ['ep1', 'ep2'])],
        query: 'test',
        updatedAt: 300,
      },
    });

    expect(written).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    expect(storage.getItem('search_cache_old')).toBeNull();
    expect(storage.getItem('search_cache_new')).toBe(newValue);
    expect(storage.getItem('book_search_cache_keep')).toBe(bookValue);
    expect(storage.getItem('search_cache_current')).not.toBeNull();
  });
});
