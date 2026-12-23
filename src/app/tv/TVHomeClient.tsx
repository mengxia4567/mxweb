'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  deletePlayRecords,
  Favorite,
  getAllFavorites,
  getAllPlayRecords,
  PlayRecord,
  subscribeToDataUpdates,
} from '@/lib/db.client';

import { TVCardMenuHandler } from '@/components/tv/TVCard';
import TVLayout from '@/components/tv/TVLayout';
import TVRecordMenu from '@/components/tv/TVRecordMenu';
import TVRow from '@/components/tv/TVRow';
import TVRowSkeleton from '@/components/tv/TVRowSkeleton';
import { TVItem, TVSection } from '@/components/tv/types';

type HomeSectionKey =
  | 'continueWatching'
  | 'favorites'
  | 'hotMovies'
  | 'hotSeries'
  | 'anime'
  | 'variety';

const HOME_SECTIONS: Array<{
  key: HomeSectionKey;
  title: string;
  subtitle: string;
  href?: string;
}> = [
  {
    key: 'continueWatching',
    title: '继续观看',
    subtitle: '最近 20 条播放记录',
  },
  {
    key: 'favorites',
    title: '我的收藏',
    subtitle: '最近收藏的内容',
  },
  {
    key: 'hotMovies',
    title: '热门电影',
    subtitle: '豆瓣热门影片',
    href: '/tv/movie',
  },
  {
    key: 'hotSeries',
    title: '热门剧集',
    subtitle: '豆瓣热门剧集',
    href: '/tv/series',
  },
  {
    key: 'anime',
    title: '动漫推荐',
    subtitle: '新番与经典动画',
    href: '/tv/anime',
  },
  {
    key: 'variety',
    title: '综艺推荐',
    subtitle: '热门综艺节目',
    href: '/tv/variety',
  },
];

const NON_TITLE_CHARACTERS = new RegExp('[^\\p{L}\\p{N}]', 'gu');
const FOUR_DIGIT_YEAR_PATTERN = /(?:19|20)\d{2}/;

async function loadDouban(
  kind: 'movie' | 'tv',
  tag: string,
  type: TVItem['type']
): Promise<TVItem[]> {
  const res = await fetch(
    `/api/douban?type=${kind}&tag=${encodeURIComponent(tag)}&pageSize=12`,
    { cache: 'no-store' }
  );
  if (!res.ok) return [];
  const data = await res.json();
  return (data.list || []).map((item: TVItem) => ({ ...item, type }));
}

function hrefFromKey(
  key: string,
  item: { title: string; year?: string; origin?: 'vod' | 'live' },
  page: 'play' | 'detail' = 'play'
) {
  const plus = key.indexOf('+');
  if (plus > 0) {
    const source = key.slice(0, plus);
    const id = key.slice(plus + 1);
    if (item.origin === 'live') {
      return `/tv/live/play?source=${encodeURIComponent(
        source.replace(/^live_/, '')
      )}&id=${encodeURIComponent(id.replace(/^live_/, ''))}`;
    }
    return `/tv/${page}?source=${encodeURIComponent(
      source
    )}&id=${encodeURIComponent(id)}&title=${encodeURIComponent(item.title)}${
      item.year ? `&year=${encodeURIComponent(item.year)}` : ''
    }`;
  }
  return `/tv/${page}?title=${encodeURIComponent(item.title)}${
    item.year ? `&year=${encodeURIComponent(item.year)}` : ''
  }`;
}

function recordToItem([key, record]: [string, PlayRecord]): TVItem {
  const currentEpisode = Math.max(1, record.index + 1);
  return {
    id: key,
    title: record.title,
    poster: record.cover,
    year: record.year,
    ...(record.origin !== 'live' && {
      currentEpisode,
      totalEpisodes: Math.max(currentEpisode, record.total_episodes || 1),
    }),
    origin: record.origin,
    rate: record.total_time
      ? `${Math.max(
          1,
          Math.round((record.play_time / record.total_time) * 100)
        )}%`
      : '继续',
    href: hrefFromKey(key, record),
    detailHref: hrefFromKey(key, record, 'detail'),
  };
}

function normalizeRecordTitle(title?: string) {
  return (title || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(NON_TITLE_CHARACTERS, '');
}

function recordDedupeKey(
  record: Pick<PlayRecord, 'title' | 'year' | 'origin'>
) {
  const normalizedTitle =
    normalizeRecordTitle(record.title) ||
    (record.title || '').trim().toLowerCase();
  const year = (record.year || '').match(FOUR_DIGIT_YEAR_PATTERN)?.[0] || '';
  const origin = record.origin === 'live' ? 'live' : 'vod';
  return `${normalizedTitle}\u0000${year}\u0000${origin}`;
}

function recordsToItems(records: Record<string, PlayRecord>): TVItem[] {
  const seen = new Set<string>();
  return Object.entries(records)
    .sort((a, b) => (b[1].save_time || 0) - (a[1].save_time || 0))
    .filter(([, record]) => {
      const key = recordDedupeKey(record);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20)
    .map(recordToItem);
}

function favoritesToItems(favorites: Record<string, Favorite>): TVItem[] {
  return Object.entries(favorites)
    .sort((a, b) => (b[1].save_time || 0) - (a[1].save_time || 0))
    .slice(0, 20)
    .map(favoriteToItem);
}

function favoriteToItem([key, favorite]: [string, Favorite]): TVItem {
  return {
    id: key,
    title: favorite.title,
    poster: favorite.cover,
    year: favorite.year,
    rate: favorite.is_invalid ? undefined : '收藏',
    isInvalid: favorite.is_invalid,
    href: favorite.is_invalid ? undefined : hrefFromKey(key, favorite),
  };
}

export default function TVHomeClient() {
  const [sectionItems, setSectionItems] = useState<
    Partial<Record<HomeSectionKey, TVItem[]>>
  >({});
  const [recordMenu, setRecordMenu] = useState<{
    item: TVItem;
    trigger: HTMLButtonElement;
    neighbors: HTMLButtonElement[];
    openingEvent?: KeyboardEvent;
  } | null>(null);

  useEffect(() => {
    let alive = true;
    let latestRecords: Record<string, PlayRecord> | null = null;
    const unsubscribe = subscribeToDataUpdates<Record<string, PlayRecord>>(
      'playRecordsUpdated',
      (records) => {
        if (!alive) return;
        latestRecords = records;
        setSectionItems((current) => ({
          ...current,
          continueWatching: recordsToItems(records),
        }));
      }
    );

    getAllPlayRecords()
      .catch((): Record<string, PlayRecord> => ({}))
      .then((records) => {
        if (!alive || latestRecords) return;
        setSectionItems((current) => ({
          ...current,
          continueWatching: recordsToItems(records),
        }));
      });

    getAllFavorites()
      .catch((): Record<string, Favorite> => ({}))
      .then((favorites) => {
        if (!alive) return;
        setSectionItems((current) => ({
          ...current,
          favorites: favoritesToItems(favorites),
        }));
      });

    const doubanRequests: Array<[HomeSectionKey, Promise<TVItem[]>]> = [
      ['hotMovies', loadDouban('movie', '热门', 'movie')],
      ['hotSeries', loadDouban('tv', '热门', 'tv')],
      ['anime', loadDouban('tv', '动画', 'tv')],
      ['variety', loadDouban('tv', '综艺', 'tv')],
    ];
    doubanRequests.forEach(([key, request]) => {
      request
        .catch((): TVItem[] => [])
        .then((items) => {
          if (!alive) return;
          setSectionItems((current) => ({ ...current, [key]: items }));
        });
    });

    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  const openRecordMenu = useCallback<TVCardMenuHandler>(
    (item, trigger, openingEvent) => {
      const cards = Array.from(
        trigger
          .closest('[data-tv-focus-row]')
          ?.querySelectorAll<HTMLButtonElement>('[data-tv-record-key]') || []
      );
      const index = cards.indexOf(trigger);
      setRecordMenu({
        item,
        trigger,
        neighbors: [
          ...cards.slice(index + 1),
          ...cards.slice(0, index).reverse(),
        ],
        openingEvent,
      });
    },
    []
  );

  const closeRecordMenu = useCallback(
    (restoreFocus = true) => {
      setRecordMenu(null);
      if (!restoreFocus || !recordMenu) return;
      window.requestAnimationFrame(() => {
        const target =
          [recordMenu.trigger, ...recordMenu.neighbors].find(
            (element) => element.isConnected
          ) ||
          document.querySelector<HTMLElement>(
            '[data-tv-focus-row="horizontal"] button'
          ) ||
          document.querySelector<HTMLElement>('[data-tv-home-nav="true"]');
        target?.focus({ preventScroll: true });
        if (target && !target.closest('header')) {
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      });
    },
    [recordMenu]
  );

  const removeRecord = async (item: TVItem) => {
    const fallbackDedupeKey = recordDedupeKey({
      title: item.title,
      year: item.year || '',
      origin: item.origin,
    });
    const records = await getAllPlayRecords().catch(
      (): Record<string, PlayRecord> => ({})
    );
    const targetRecord = records[item.id];
    const dedupeKey = targetRecord
      ? recordDedupeKey(targetRecord)
      : fallbackDedupeKey;
    const keys = Object.entries(records)
      .filter(([, record]) => recordDedupeKey(record) === dedupeKey)
      .map(([key]) => key);
    if (!keys.includes(item.id)) keys.push(item.id);

    setSectionItems((current) => {
      if (!current.continueWatching) return current;
      return {
        ...current,
        continueWatching: current.continueWatching.filter(
          (record) =>
            record.id !== item.id &&
            recordDedupeKey({
              title: record.title,
              year: record.year || '',
              origin: record.origin,
            }) !== dedupeKey
        ),
      };
    });
    await deletePlayRecords(keys);
  };

  const orderedSections = useMemo(
    () =>
      HOME_SECTIONS.map((section) => ({
        ...section,
        items: sectionItems[section.key],
      })),
    [sectionItems]
  );
  const allResolved = orderedSections.every(
    (section) => section.items !== undefined
  );
  const hasVisibleSections = orderedSections.some(
    (section) => (section.items?.length || 0) > 0
  );

  return (
    <TVLayout>
      {allResolved && !hasVisibleSections ? (
        <div
          role='status'
          className='rounded-2xl border border-white/[0.08] bg-[#19191b] p-8 text-xl text-[#a1a1a6]'
        >
          暂无首页内容，可以使用搜索选片
        </div>
      ) : (
        orderedSections.map((section) => {
          if (section.items === undefined) {
            return (
              <TVRowSkeleton
                key={section.key}
                title={section.title}
                subtitle={section.subtitle}
              />
            );
          }
          if (section.items.length === 0) return null;
          const row: TVSection = {
            title: section.title,
            subtitle: section.subtitle,
            href: section.href,
            items: section.items,
          };
          return (
            <TVRow
              key={section.key}
              section={row}
              onItemMenu={
                section.key === 'continueWatching' ? openRecordMenu : undefined
              }
            />
          );
        })
      )}
      {recordMenu && (
        <TVRecordMenu
          key={recordMenu.item.id}
          item={recordMenu.item}
          openingEvent={recordMenu.openingEvent}
          onClose={closeRecordMenu}
          onDelete={() => removeRecord(recordMenu.item)}
        />
      )}
    </TVLayout>
  );
}
