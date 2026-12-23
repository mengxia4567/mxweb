export const SEARCH_RELEVANCE_PER_SOURCE_LIMIT = 50;
export const SEARCH_RELEVANCE_TOTAL_LIMIT = 500;

export type SearchRankingItem = {
  source?: unknown;
  id?: unknown;
  title?: unknown;
  weight?: unknown;
  episodes?: unknown;
};

export type SearchRankingOptions = {
  query?: string | null;
  matchTitle?: string | null;
  maxPerSource?: number;
  maxTotal?: number;
};

const RELEVANCE_BUCKET_SCORE = 100000;
const WEIGHT_SCORE_MULTIPLIER = 100;
const MIN_SOURCE_WEIGHT = -100;
const MAX_SOURCE_WEIGHT = 100;

export function normalizeSearchTitle(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[\s\u3000·•・\-–—_.,，。!！?？:：'"“”‘’()（）[\]【】]/g, '');
}

function clampSourceWeight(value: unknown): number {
  const weight =
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Math.max(MIN_SOURCE_WEIGHT, Math.min(MAX_SOURCE_WEIGHT, weight));
}

function getEpisodeCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function toIdentityPart(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return value.toString();
  return '';
}

function getTitleRelevance(
  title: string,
  query: string
): { bucket: number; detail: number } {
  const normalizedTitle = normalizeSearchTitle(title);
  const normalizedQuery = normalizeSearchTitle(query);
  if (!normalizedTitle || !normalizedQuery) {
    return { bucket: 0, detail: 0 };
  }

  if (normalizedTitle === normalizedQuery) {
    return { bucket: 4, detail: 0 };
  }

  const titleLength = normalizedTitle.length;
  const queryLength = normalizedQuery.length;
  const lengthDelta = Math.abs(titleLength - queryLength);

  if (normalizedTitle.startsWith(normalizedQuery)) {
    return {
      bucket: 3,
      detail: Math.max(0, 99 - lengthDelta * 5),
    };
  }

  const queryIndex = normalizedTitle.indexOf(normalizedQuery);
  if (queryIndex >= 0) {
    return {
      bucket: 2,
      detail: Math.max(0, 99 - queryIndex * 8 - lengthDelta * 3),
    };
  }

  if (
    titleLength >= 2 &&
    normalizedQuery.includes(normalizedTitle) &&
    titleLength >= Math.max(2, Math.ceil(queryLength * 0.6))
  ) {
    return {
      bucket: 2,
      detail: Math.max(0, 80 - (queryLength - titleLength) * 4),
    };
  }

  const titleChars = Array.from(new Set(normalizedTitle));
  const queryChars = new Set(normalizedQuery);
  if (queryChars.size === 0) {
    return { bucket: 0, detail: 0 };
  }

  const overlap =
    titleChars.filter((char) => queryChars.has(char)).length / queryChars.size;
  return {
    bucket: overlap >= 0.5 ? 1 : 0,
    detail: Math.round(overlap * 99),
  };
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

export function rankSearchResults<T extends SearchRankingItem>(
  results: ReadonlyArray<T | null | undefined>,
  options: SearchRankingOptions = {}
): T[] {
  const maxPerSource = normalizeLimit(
    options.maxPerSource,
    SEARCH_RELEVANCE_PER_SOURCE_LIMIT
  );
  const maxTotal = normalizeLimit(
    options.maxTotal,
    SEARCH_RELEVANCE_TOTAL_LIMIT
  );
  if (results.length === 0 || maxTotal === 0) return [];

  const effectiveQuery =
    options.matchTitle?.trim() || options.query?.trim() || '';
  const unique = new Map<
    string,
    { item: T; score: number; episodes: number; order: number }
  >();

  results.forEach((item, index) => {
    if (!item) return;

    const title = typeof item.title === 'string' ? item.title : '';
    const relevance = getTitleRelevance(title, effectiveQuery);
    const episodes = getEpisodeCount(item.episodes);
    const score =
      relevance.bucket * RELEVANCE_BUCKET_SCORE +
      clampSourceWeight(item.weight) * WEIGHT_SCORE_MULTIPLIER +
      relevance.detail +
      Math.min(20, episodes);

    const source = toIdentityPart(item.source);
    const id = toIdentityPart(item.id);
    const key = source && id ? `${source}\u0000${id}` : `__anonymous_${index}`;
    const previous = unique.get(key);
    if (
      !previous ||
      score > previous.score ||
      (score === previous.score && episodes > previous.episodes)
    ) {
      unique.set(key, {
        item,
        score,
        episodes,
        order: previous ? previous.order : index,
      });
    }
  });

  const ranked = Array.from(unique.values()).sort(
    (a, b) => b.score - a.score || b.episodes - a.episodes || a.order - b.order
  );

  const perSourceCounts = new Map<string, number>();
  const limited: T[] = [];
  for (const entry of ranked) {
    const source = toIdentityPart(entry.item.source) || '__anonymous_source__';
    const count = perSourceCounts.get(source) ?? 0;
    if (count >= maxPerSource) continue;

    perSourceCounts.set(source, count + 1);
    limited.push(entry.item);
    if (limited.length >= maxTotal) break;
  }

  return limited;
}
