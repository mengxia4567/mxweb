'use client';

import {
  ChevronLeft,
  ChevronRight,
  Film,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { addSearchHistory, getSearchHistory } from '@/lib/db.client';
import { writeSearchCache } from '@/lib/search-client-cache';
import {
  getTVSearchGroupKey,
  getTVSearchType,
  getTVSearchYear,
  uniqueTVSearchSources,
} from '@/lib/tv-search';
import { SearchResult } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

import TVLayout from '@/components/tv/TVLayout';

const RESULTS_PER_PAGE = 18;

const hot = [
  '庆余年',
  '流浪地球',
  '繁花',
  '甄嬛传',
  '鬼灭之刃',
  '歌手',
  '三体',
  '权力的游戏',
];

type TVSearchDisplayItem = {
  key: string;
  title: string;
  poster?: string;
  year?: string;
  vodRemarks?: string;
  sourceName?: string;
  sourceNames: string[];
  source?: string;
  id?: string;
  stype: 'movie' | 'tv';
  isAggregate: boolean;
};

interface TVSearchPageProps {
  searchParams?: Record<string, string | string[] | undefined>;
}

type SearchApiResponse = {
  results?: SearchResult[];
  partial?: boolean;
  searchedSources?: number;
};

function getInitialQuery(searchParams?: TVSearchPageProps['searchParams']) {
  const value = searchParams?.q;
  return (Array.isArray(value) ? value[0] : value)?.trim() || '';
}

function getResultKey(item: SearchResult) {
  return JSON.stringify([item.source, item.id]);
}

function mergeSearchResults(
  fastResults: SearchResult[],
  fullResults: SearchResult[]
): SearchResult[] {
  const fullByKey = new Map<string, SearchResult>();
  for (const item of fullResults) {
    if (!item) continue;
    const key = getResultKey(item);
    if (!fullByKey.has(key)) fullByKey.set(key, item);
  }

  const seen = new Set<string>();
  const merged: SearchResult[] = [];

  for (const item of fastResults) {
    if (!item) continue;
    const key = getResultKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(fullByKey.get(key) || item);
  }

  for (const item of fullResults) {
    if (!item) continue;
    const key = getResultKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }

  return merged;
}

function writeFinalSearchCache(query: string, results: SearchResult[]) {
  const keyword = query.trim();
  if (!keyword || typeof window === 'undefined') return;

  try {
    writeSearchCache({
      storage: window.sessionStorage,
      key: `search_cache_${keyword}`,
      payload: {
        status: 'complete',
        results,
        query: keyword,
        updatedAt: Date.now(),
      },
    });
  } catch {
    // sessionStorage may be unavailable
  }
}

async function fetchTVSearch(
  query: string,
  fast: boolean,
  signal: AbortSignal
): Promise<SearchResult[]> {
  const params = new URLSearchParams({ q: query });
  if (fast) params.set('fast', '1');

  const response = await fetch(`/api/search?${params.toString()}`, {
    signal,
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('搜索失败');

  const data = (await response.json()) as SearchApiResponse;
  return Array.isArray(data.results) ? data.results : [];
}

function getTVDetailUrl(item: TVSearchDisplayItem, query: string) {
  const params = new URLSearchParams({
    title: item.title,
    year: getTVSearchYear(item),
    stype: item.stype,
    q: query,
  });
  if (item.source) params.set('source', item.source);
  if (item.id) params.set('id', item.id);
  return `/tv/detail?${params.toString()}`;
}

export default function TVSearchPage({ searchParams }: TVSearchPageProps) {
  const initialQuery = getInitialQuery(searchParams);
  const [keyword, setKeyword] = useState(initialQuery);
  const [history, setHistory] = useState<string[]>([]);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [refining, setRefining] = useState(false);
  const [fullFailed, setFullFailed] = useState(false);
  const [searched, setSearched] = useState('');
  const [error, setError] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const firstResultRef = useRef<HTMLButtonElement | null>(null);
  const autoSearchedQueryRef = useRef('');
  const searchIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const focusPendingRef = useRef(false);
  const router = useRouter();

  useEffect(() => {
    getSearchHistory()
      .then(setHistory)
      .catch(() => setHistory([]));
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const runFullSearch = useCallback(
    async (
      q: string,
      fastResults: SearchResult[],
      searchId: number,
      controller: AbortController
    ) => {
      const isCurrent = () =>
        searchIdRef.current === searchId && !controller.signal.aborted;

      try {
        const fullResults = await fetchTVSearch(q, false, controller.signal);
        if (!isCurrent()) return;

        const mergedResults = mergeSearchResults(fastResults, fullResults);
        setResults(mergedResults);
        writeFinalSearchCache(q, mergedResults);
        setError('');
        setFullFailed(false);
        setRefining(false);
        setLoading(false);
      } catch (err) {
        if (!isCurrent()) return;
        setRefining(false);
        setLoading(false);
        if (fastResults.length > 0) {
          setFullFailed(true);
        } else {
          setError(err instanceof Error ? err.message : '搜索失败');
        }
      }
    },
    []
  );

  const runSearch = useCallback(
    (value: string, options?: { updateUrl?: boolean }) => {
      const q = value.trim();
      if (!q) return;

      searchIdRef.current += 1;
      const searchId = searchIdRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setKeyword(q);
      setSearched(q);
      setLoading(true);
      setRefining(false);
      setFullFailed(false);
      setError('');
      setResults([]);
      setCurrentPage(1);
      focusPendingRef.current = true;
      addSearchHistory(q).catch(() => undefined);

      if (options?.updateUrl !== false) {
        autoSearchedQueryRef.current = q;
        if (typeof window !== 'undefined') {
          try {
            window.history.replaceState(
              null,
              '',
              `/tv/search?q=${encodeURIComponent(q)}`
            );
          } catch {
            // URL 更新失败不影响搜索
          }
        }
      }

      const isCurrent = () =>
        searchIdRef.current === searchId && !controller.signal.aborted;

      void (async () => {
        let fastResults: SearchResult[] = [];
        try {
          fastResults = await fetchTVSearch(q, true, controller.signal);
        } catch {
          if (!isCurrent()) return;
        }
        if (!isCurrent()) return;

        if (fastResults.length > 0) {
          setResults(fastResults);
          setLoading(false);
          setRefining(true);
        }

        await runFullSearch(q, fastResults, searchId, controller);
      })();
    },
    [runFullSearch]
  );

  const retryFullSearch = useCallback(() => {
    const q = searched.trim();
    if (!q || results.length === 0) return;

    searchIdRef.current += 1;
    const searchId = searchIdRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setRefining(true);
    setFullFailed(false);
    setError('');
    focusPendingRef.current = true;
    void runFullSearch(q, results, searchId, controller);
  }, [results, runFullSearch, searched]);

  useEffect(() => {
    const queryFromLocation =
      typeof window === 'undefined'
        ? ''
        : new URLSearchParams(window.location.search).get('q')?.trim() || '';
    const query = (initialQuery || queryFromLocation).trim();
    if (!query || autoSearchedQueryRef.current === query) return;
    autoSearchedQueryRef.current = query;
    setKeyword(query);
    runSearch(query, { updateUrl: false });
  }, [initialQuery, runSearch]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    runSearch(keyword);
  };

  const displayResults = useMemo<TVSearchDisplayItem[]>(() => {
    const groups = new Map<string, SearchResult[]>();
    const order: string[] = [];

    results.forEach((item) => {
      const key = getTVSearchGroupKey(item);
      if (!groups.has(key)) {
        groups.set(key, []);
        order.push(key);
      }
      groups.get(key)?.push(item);
    });

    return order.map((key) => {
      const group = uniqueTVSearchSources(groups.get(key) || []);
      const first = group[0];
      const sourceNames = group
        .map((item) => item.source_name || item.source)
        .filter(Boolean);
      const bestPoster =
        group.find((item) => item.poster)?.poster || first?.poster || '';
      const bestYear =
        group.find((item) => getTVSearchYear(item) !== 'unknown')?.year ||
        first?.year ||
        '';
      const bestRemarks =
        group.find((item) => item.vod_remarks)?.vod_remarks ||
        first?.vod_remarks ||
        '';

      return {
        key,
        title: first?.title || '',
        poster: bestPoster,
        year: bestYear,
        vodRemarks: bestRemarks,
        sourceName: first?.source_name || first?.source || '',
        sourceNames,
        source: first?.source,
        id: first?.id,
        stype: getTVSearchType(first),
        isAggregate: group.length > 1,
      };
    });
  }, [results]);

  const totalPages = Math.max(
    1,
    Math.ceil(displayResults.length / RESULTS_PER_PAGE)
  );
  const safePage = Math.min(currentPage, totalPages);
  const paginatedResults = useMemo(
    () =>
      displayResults.slice(
        (safePage - 1) * RESULTS_PER_PAGE,
        safePage * RESULTS_PER_PAGE
      ),
    [displayResults, safePage]
  );

  const changePage = (page: number) => {
    const nextPage = Math.max(1, Math.min(totalPages, page));
    if (nextPage === safePage) return;
    focusPendingRef.current = true;
    setCurrentPage(nextPage);
  };

  useEffect(() => {
    if (
      loading ||
      error ||
      displayResults.length === 0 ||
      !focusPendingRef.current
    ) {
      return;
    }

    focusPendingRef.current = false;
    const searchId = searchIdRef.current;
    window.requestAnimationFrame(() => {
      if (searchIdRef.current !== searchId) return;
      firstResultRef.current?.focus({ preventScroll: true });
      firstResultRef.current?.scrollIntoView({
        block: 'center',
        inline: 'nearest',
      });
    });
  }, [displayResults.length, error, loading, refining, safePage]);

  return (
    <TVLayout>
      <div data-tv-focus-scope='active'>
        <section className='rounded-2xl border border-white/[0.08] bg-[#19191b] p-6 lg:p-8'>
          <h1 className='text-4xl font-medium leading-tight lg:text-5xl'>
            搜索
          </h1>
          <p className='mt-3 text-xl leading-8 text-[#a1a1a6]'>
            搜索片名，选择影片查看详情
          </p>
          <form
            onSubmit={submit}
            method='get'
            action='/tv/search'
            className='mt-6 flex flex-col gap-3 sm:flex-row'
          >
            <label className='sr-only' htmlFor='tv-search'>
              搜索片名
            </label>
            <input
              id='tv-search'
              name='q'
              autoFocus
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder='输入片名'
              className='tv-focusable h-16 w-full min-w-0 rounded-lg border border-white/[0.08] bg-[#232325] px-5 text-xl text-[#ededed] outline-none placeholder:text-[#8d8d93] focus:border-white/20 sm:w-auto sm:flex-1 lg:text-2xl'
            />
            <button
              type='submit'
              className='tv-focusable tv-focusable-light flex h-16 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#ededed] px-6 text-xl font-medium text-[#171717] outline-none hover:bg-white lg:text-2xl'
            >
              <Search
                className='h-[18px] w-[18px]'
                strokeWidth={1.5}
                aria-hidden='true'
              />{' '}
              搜索
            </button>
          </form>
        </section>
        {(loading || searched || error) && (
          <section className='mt-8'>
            <div className='mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2'>
              <h2 className='break-words text-2xl font-medium lg:text-3xl'>
                {searched ? `“${searched}” 的搜索结果` : '搜索结果'}
              </h2>
              {refining && !error && (
                <div
                  role='status'
                  aria-live='polite'
                  className='flex items-center gap-2 text-base text-[#8d8d93]'
                >
                  <Loader2
                    aria-hidden='true'
                    strokeWidth={1.5}
                    className='h-4 w-4 animate-spin motion-reduce:animate-none'
                  />
                  快速结果已就绪，正在补齐其余源
                </div>
              )}
              {fullFailed && !refining && !error && (
                <button
                  type='button'
                  onClick={retryFullSearch}
                  className='tv-focusable flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border border-amber-400/25 bg-amber-500/10 px-4 text-base font-medium text-amber-100 outline-none hover:bg-amber-500/15'
                >
                  <RefreshCw
                    aria-hidden='true'
                    strokeWidth={1.5}
                    className='h-4 w-4'
                  />
                  完整聚合失败 · 重试
                </button>
              )}
            </div>
            {error ? (
              <div
                role='alert'
                className='rounded-2xl border border-red-500/20 bg-[#19191b] p-6 text-xl text-red-300'
              >
                {error}
              </div>
            ) : loading ? (
              <div
                role='status'
                className='flex min-h-48 flex-col items-center justify-center gap-5 text-xl text-[#a1a1a6]'
              >
                <Search
                  aria-hidden='true'
                  strokeWidth={1.5}
                  className='h-16 w-16 text-[#8d8d93]'
                />
                <div className='flex items-center gap-3'>
                  <Loader2
                    aria-hidden='true'
                    strokeWidth={1.5}
                    className='h-[18px] w-[18px] animate-spin motion-reduce:animate-none'
                  />
                  正在搜索
                </div>
              </div>
            ) : displayResults.length === 0 ? (
              <div
                role='status'
                className='rounded-2xl border border-white/[0.08] bg-[#19191b] p-6 text-xl text-[#a1a1a6]'
              >
                未找到相关结果
              </div>
            ) : (
              <>
                <div className='grid grid-cols-2 items-start gap-4 md:grid-cols-4 2xl:grid-cols-6'>
                  {paginatedResults.map((item, index) => (
                    <button
                      key={item.key}
                      type='button'
                      aria-label={item.title}
                      ref={index === 0 ? firstResultRef : undefined}
                      onClick={() =>
                        router.push(getTVDetailUrl(item, searched))
                      }
                      className='tv-focusable cursor-pointer rounded-2xl p-2 text-left outline-none hover:bg-[#232325] focus:bg-[#232325]'
                    >
                      <div className='aspect-[2/3] overflow-hidden rounded-lg bg-[#232325]'>
                        {item.poster ? (
                          <img
                            src={processImageUrl(item.poster)}
                            alt=''
                            className='h-full w-full object-cover'
                          />
                        ) : (
                          <div className='flex h-full items-center justify-center'>
                            <Film
                              className='h-12 w-12 text-[#8d8d93]'
                              strokeWidth={1.5}
                              aria-hidden='true'
                            />
                          </div>
                        )}
                      </div>
                      <div className='pt-3'>
                        <div className='line-clamp-1 text-xl font-medium leading-7 text-[#ededed]'>
                          {item.title}
                        </div>
                        <div className='mt-1 line-clamp-1 text-lg text-[#a1a1a6]'>
                          {item.isAggregate
                            ? `${item.sourceNames.length} 个播放源`
                            : item.sourceName}
                        </div>
                        <div className='mt-2 flex flex-wrap gap-2 text-base tabular-nums text-[#8d8d93]'>
                          <span>{item.stype === 'movie' ? '电影' : '剧集'}</span>
                          {item.year && <span>{item.year}</span>}
                          {item.vodRemarks && <span>{item.vodRemarks}</span>}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
                {totalPages > 1 && (
                  <nav
                    aria-label='搜索结果分页'
                    data-tv-focus-row='horizontal'
                    className='mt-8 flex flex-wrap items-center justify-center gap-2'
                  >
                    <button
                      type='button'
                      disabled={safePage === 1}
                      onClick={() => changePage(safePage - 1)}
                      className='tv-focusable flex h-12 cursor-pointer items-center gap-1 rounded-lg border border-white/[0.08] bg-[#19191b] px-4 text-lg text-[#ededed] outline-none hover:bg-[#232325] disabled:cursor-not-allowed disabled:opacity-40'
                    >
                      <ChevronLeft
                        aria-hidden='true'
                        strokeWidth={1.5}
                        className='h-5 w-5'
                      />
                      上一页
                    </button>
                    {Array.from({ length: totalPages }, (_, index) => {
                      const page = index + 1;
                      const active = page === safePage;
                      return (
                        <button
                          key={page}
                          type='button'
                          aria-current={active ? 'page' : undefined}
                          aria-label={`第 ${page} 页`}
                          onClick={() => changePage(page)}
                          className={`tv-focusable h-12 w-12 cursor-pointer rounded-lg border text-lg tabular-nums outline-none ${
                            active
                              ? 'border-white/30 bg-[#ededed] text-[#171717] hover:bg-white'
                              : 'border-white/[0.08] bg-[#19191b] text-[#ededed] hover:bg-[#232325]'
                          }`}
                        >
                          {page}
                        </button>
                      );
                    })}
                    <button
                      type='button'
                      disabled={safePage === totalPages}
                      onClick={() => changePage(safePage + 1)}
                      className='tv-focusable flex h-12 cursor-pointer items-center gap-1 rounded-lg border border-white/[0.08] bg-[#19191b] px-4 text-lg text-[#ededed] outline-none hover:bg-[#232325] disabled:cursor-not-allowed disabled:opacity-40'
                    >
                      下一页
                      <ChevronRight
                        aria-hidden='true'
                        strokeWidth={1.5}
                        className='h-5 w-5'
                      />
                    </button>
                  </nav>
                )}
              </>
            )}
          </section>
        )}
        {!searched && (
          <>
            {history.length > 0 && (
              <section className='mt-8'>
                <h2 className='text-2xl font-medium lg:text-3xl'>搜索历史</h2>
                <div className='mt-4 grid grid-cols-2 gap-3 md:grid-cols-4'>
                  {history.slice(0, 20).map((item) => (
                    <button
                      key={item}
                      type='button'
                      onClick={() => runSearch(item)}
                      title={item}
                      className='tv-focusable h-[5.5rem] min-w-0 cursor-pointer overflow-hidden rounded-lg border border-white/[0.08] bg-[#19191b] px-4 py-3 text-left text-xl text-[#ededed] outline-none hover:bg-[#232325]'
                    >
                      <span className='line-clamp-2 break-words'>{item}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            <section className='mt-8'>
              <h2 className='text-2xl font-medium lg:text-3xl'>热门搜索</h2>
              <div className='mt-4 grid grid-cols-2 gap-3 md:grid-cols-4'>
                {hot.map((item) => (
                  <button
                    key={item}
                    onClick={() => runSearch(item)}
                    className='tv-focusable min-h-16 cursor-pointer break-words rounded-lg border border-white/[0.08] bg-[#19191b] px-4 py-3 text-xl text-[#ededed] outline-none hover:bg-[#232325]'
                  >
                    {item}
                  </button>
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </TVLayout>
  );
}
