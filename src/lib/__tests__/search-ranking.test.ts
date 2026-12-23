import {
  rankSearchResults,
  SEARCH_RELEVANCE_PER_SOURCE_LIMIT,
  SEARCH_RELEVANCE_TOTAL_LIMIT,
} from '../search-ranking';

function makeResult({
  source,
  id,
  title,
  weight = 0,
  episodes = 1,
}: {
  source: string;
  id: string;
  title: string;
  weight?: number;
  episodes?: number;
}) {
  return {
    source,
    id,
    title,
    weight,
    episodes: Array.from({ length: episodes }, (_, index) => `ep-${index}`),
    source_name: source,
    poster: `${source}-${id}.jpg`,
  };
}

describe('search ranking', () => {
  it('keeps exact matches from lower-weight sources ahead of high-weight partial matches', () => {
    const ranked = rankSearchResults(
      [
        makeResult({
          source: 'high-weight',
          id: 'partial',
          title: '三体人',
          weight: 100,
        }),
        makeResult({
          source: 'low-weight',
          id: 'exact',
          title: '三体',
          weight: 0,
        }),
      ],
      { query: '三体' }
    );

    expect(ranked.map((item) => item.id)).toEqual(['exact', 'partial']);
  });

  it('normalizes punctuation and uses weight to order equal-title matches', () => {
    const ranked = rankSearchResults(
      [
        makeResult({
          source: 'low-weight',
          id: 'low',
          title: 'The.Last.of.Us',
          weight: 10,
        }),
        makeResult({
          source: 'high-weight',
          id: 'high',
          title: 'the last of us',
          weight: 90,
        }),
      ],
      { query: 'The Last of Us' }
    );

    expect(ranked.map((item) => item.id)).toEqual(['high', 'low']);
  });

  it('deduplicates by source and id while keeping the richer duplicate', () => {
    const ranked = rankSearchResults(
      [
        makeResult({
          source: 'source-a',
          id: 'same-id',
          title: '三体',
          episodes: 1,
        }),
        makeResult({
          source: 'source-a',
          id: 'same-id',
          title: '三体',
          episodes: 3,
        }),
        makeResult({
          source: 'source-b',
          id: 'same-id',
          title: '三体',
          episodes: 1,
        }),
      ],
      { query: '三体' }
    );

    expect(ranked).toHaveLength(2);
    expect(
      ranked.find((item) => item.source === 'source-a')?.episodes
    ).toHaveLength(3);
    expect(ranked.find((item) => item.source === 'source-b')).toBeDefined();
  });

  it('does not let a high-weight source crowd out a lower-weight source', () => {
    const highWeightResults = Array.from({ length: 80 }, (_, index) =>
      makeResult({
        source: 'high-weight',
        id: String(index),
        title: '三体',
        weight: 100,
      })
    );
    const lowWeightResult = makeResult({
      source: 'low-weight',
      id: 'low',
      title: '三体',
      weight: 0,
    });

    const ranked = rankSearchResults([...highWeightResults, lowWeightResult], {
      query: '三体',
    });

    expect(ranked).toHaveLength(51);
    expect(ranked.filter((item) => item.source === 'high-weight')).toHaveLength(
      SEARCH_RELEVANCE_PER_SOURCE_LIMIT
    );
    expect(ranked.filter((item) => item.source === 'low-weight')).toHaveLength(
      1
    );
  });

  it('caps results at 50 per source and 500 overall', () => {
    const sourceResults = Array.from(
      { length: SEARCH_RELEVANCE_PER_SOURCE_LIMIT + 5 },
      (_, index) =>
        makeResult({
          source: 'source-a',
          id: String(index),
          title: '三体',
        })
    );

    expect(rankSearchResults(sourceResults, { query: '三体' })).toHaveLength(
      SEARCH_RELEVANCE_PER_SOURCE_LIMIT
    );

    const manySourceResults = Array.from({ length: 12 }, (_, sourceIndex) =>
      Array.from({ length: 50 }, (_, resultIndex) =>
        makeResult({
          source: `source-${sourceIndex}`,
          id: `${sourceIndex}-${resultIndex}`,
          title: '三体',
          weight: 100 - sourceIndex,
        })
      )
    ).flat();

    expect(
      rankSearchResults(manySourceResults, { query: '三体' })
    ).toHaveLength(SEARCH_RELEVANCE_TOTAL_LIMIT);
  });

  it('uses matchTitle over query when selecting the best matching title', () => {
    const ranked = rankSearchResults(
      [
        makeResult({
          source: 'source-a',
          id: 'broad',
          title: '三体',
          weight: 100,
        }),
        makeResult({
          source: 'source-b',
          id: 'narrow',
          title: '三体2',
          weight: 0,
        }),
      ],
      { query: '三体', matchTitle: '三体2' }
    );

    expect(ranked.map((item) => item.id)).toEqual(['narrow', 'broad']);
  });
});
