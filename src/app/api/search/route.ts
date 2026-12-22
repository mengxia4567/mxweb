/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import { NextRequest, NextResponse } from 'next/server';

import { getAuthInfoFromCookie } from '@/lib/auth';
import { getAvailableApiSites, getCacheTime, getConfig } from '@/lib/config';
import { searchFromApi } from '@/lib/downstream';
import { getProxyToken } from '@/lib/emby-token';
import { hasFeaturePermission } from '@/lib/permissions';
import {
  executeSavedSourceScript,
  listEnabledSourceScripts,
  normalizeScriptSearchResults,
  normalizeScriptSources,
} from '@/lib/source-script';
import {
  resolveTVBoxBridgeSites,
  runTVBoxBridgeSearch,
} from '@/lib/tvbox-bridge.server';
import { yellowWords } from '@/lib/yellow';

export const runtime = 'nodejs';

const SOURCE_SEARCH_TIMEOUT_MS = 8000;
const FAST_SEARCH_SOURCE_LIMIT = 8;
const TITLE_TRAILER_PATTERN = /(预告|预告片|花絮|片段|抢先看|先导片)/;

function normalizeMatchTitle(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[\s\u3000·•・\-–—_.,，。!！?？:：'"“”‘’()（）[\]【】]/g, '');
}

/** 按归一化标题收窄 /api/search 结果（用于播放页：避免把 11MB 全量结果发给客户端） */
function filterResultsByMatchTitle(results: any[], matchTitle: string): any[] {
  const target = normalizeMatchTitle(matchTitle);
  if (!target) return results;

  const bestBySource = new Map<
    string,
    { item: any; score: number; episodes: number; trailer: boolean; exact: boolean }
  >();
  let hasExact = false;

  for (const result of results) {
    const title = typeof result?.title === 'string' ? result.title : '';
    const normalized = normalizeMatchTitle(title);
    if (!normalized) continue;
    const exact = normalized === target;
    if (exact) hasExact = true;
    if (!exact && !normalized.includes(target) && !target.includes(normalized)) {
      continue;
    }

    const episodes = Array.isArray(result.episodes) ? result.episodes.length : 0;
    const trailer = TITLE_TRAILER_PATTERN.test(title);
    let score = exact ? 1000 : 500 - Math.min(450, Math.abs(normalized.length - target.length) * 10);
    if (trailer) score -= 350;
    score += Math.min(20, episodes);

    const source = String(result.source || '');
    const previous = bestBySource.get(source);
    if (
      !previous ||
      score > previous.score ||
      (score === previous.score && episodes > previous.episodes)
    ) {
      bestBySource.set(source, { item: result, score, episodes, trailer, exact });
    }
  }

  let candidates = Array.from(bestBySource.values()).filter((c) =>
    hasExact ? c.exact : true,
  );
  if (candidates.length === 0) return [];
  const nonTrailer = candidates.filter((c) => !c.trailer);
  if (nonTrailer.length > 0) candidates = nonTrailer;

  candidates.sort(
    (a, b) => b.score - a.score || b.episodes - a.episodes,
  );
  return candidates.map((c) => c.item);
}

function prepareSearchResults(
  results: any[],
  weightMap: Map<string, number>,
  options: {
    matchTitle?: string | null;
    disableYellowFilter?: boolean;
  }
): any[] {
  let flattenedResults = results.map((result) => ({
    ...result,
    weight: result.weight ?? (weightMap.get(result.source) ?? 0),
  }));

  if (options.matchTitle) {
    flattenedResults = filterResultsByMatchTitle(
      flattenedResults,
      options.matchTitle
    );
  }

  if (!options.disableYellowFilter) {
    flattenedResults = flattenedResults.filter((result) => {
      const typeName = result.type_name || '';
      return !yellowWords.some((word: string) => typeName.includes(word));
    });
  }

  // 按权重降序排序
  flattenedResults.sort((a, b) => {
    const weightA = a.weight ?? 0;
    const weightB = b.weight ?? 0;
    return weightB - weightA;
  });

  return flattenedResults;
}

export async function GET(request: NextRequest) {
  const authInfo = getAuthInfoFromCookie(request);
  if (!authInfo || !authInfo.username) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q');
  const specialOnly = searchParams.get('special') === '1';
  const privateOnly = searchParams.get('privateOnly') === '1';
  const fast = searchParams.get('fast') === '1';
  const matchTitle = searchParams.get('matchTitle');

  if (!query) {
    const cacheTime = await getCacheTime();
    return NextResponse.json(
      { results: [] },
      {
        headers: {
          'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
          'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Netlify-Vary': 'query',
        },
      }
    );
  }

  const config = await getConfig();
  const apiSites = privateOnly
    ? []
    : await getAvailableApiSites(authInfo.username, specialOnly);

  // privateOnly/specialOnly 依赖完整路径，不能把 fast 的公开源结果当作完整结果。
  const useFastSearch = fast && !privateOnly && !specialOnly;

  // 创建权重映射表
  const weightMap = new Map<string, number>();
  config.SourceConfig.forEach((source) => {
    weightMap.set(source.key, source.weight ?? 0);
  });

  const sortedApiSites = [...apiSites].sort((a, b) => {
    const weightA = weightMap.get(a.key) ?? 0;
    const weightB = weightMap.get(b.key) ?? 0;
    return weightB - weightA;
  });
  const searchApiSites = useFastSearch
    ? sortedApiSites.slice(0, FAST_SEARCH_SOURCE_LIMIT)
    : apiSites;

  // 添加超时控制和错误处理，避免慢接口拖累整体响应
  const searchPromises = searchApiSites.map((site) =>
    Promise.race([
      searchFromApi(site, query),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error(`${site.name} timeout`)),
          SOURCE_SEARCH_TIMEOUT_MS
        )
      ),
    ]).catch((err) => {
      console.warn(`搜索失败 ${site.name}:`, err.message);
      return []; // 返回空数组而不是抛出错误
    })
  );

  if (useFastSearch) {
    try {
      const apiResults = (await Promise.all(searchPromises)).flat();
      const flattenedResults = prepareSearchResults(apiResults, weightMap, {
        matchTitle,
        disableYellowFilter: config.SiteConfig.DisableYellowFilter,
      });

      return NextResponse.json(
        {
          results: flattenedResults,
          partial: true,
          searchedSources: searchApiSites.length,
        },
        {
          headers: {
            'Cache-Control': 'no-store',
            'CDN-Cache-Control': 'no-store',
            'Vercel-CDN-Cache-Control': 'no-store',
          },
        }
      );
    } catch (error) {
      console.error('[Search] 快速搜索结果处理失败:', error);
      return NextResponse.json({ error: '搜索失败' }, { status: 500 });
    }
  }

  const [hasOpenListPermission, hasEmbyPermission] = await Promise.all([
    hasFeaturePermission(authInfo.username, 'private_library'),
    hasFeaturePermission(authInfo.username, 'emby'),
  ]);
  // 特殊源入口（/under）只搜影视源：私人影库（OpenList/Emby）不参与搜索。
  // 否则 0 个特殊源时也会去搜私人影库，既串味又要白等 20s 超时。
  const canAccessOpenList = hasOpenListPermission && !specialOnly;
  const canAccessEmby = hasEmbyPermission && !specialOnly;

  // 检查是否配置了 OpenList
  const hasOpenList = !!(
    canAccessOpenList &&
    config.OpenListConfig?.Enabled &&
    config.OpenListConfig?.URL &&
    config.OpenListConfig?.Username &&
    config.OpenListConfig?.Password
  );

  // 获取所有启用的 Emby 源
  const { embyManager } = await import('@/lib/emby-manager');
  const embySourcesMap = await embyManager.getAllClients();
  const embySources = canAccessEmby ? Array.from(embySourcesMap.values()) : [];

  console.log('[Search] Emby sources count:', embySources.length);
  console.log('[Search] Emby sources:', embySources.map(s => ({ key: s.config.key, name: s.config.name })));

  // 获取代理 token（用于图片代理）
  const proxyToken = await getProxyToken(request);

  // 为每个 Emby 源创建搜索 Promise（全部并发，无限制）
  const embyPromises = embySources.map(({ client, config: embyConfig }) =>
    Promise.race([
      (async () => {
        try {
          const searchResult = await client.getItems({
            searchTerm: query,
            IncludeItemTypes: 'Movie,Series',
            Recursive: true,
            Fields: 'Overview,ProductionYear',
            Limit: 50,
          });

          // 如果只有一个Emby源，保持旧格式（向后兼容）
          const sourceValue = embySources.length === 1 ? 'emby' : `emby_${embyConfig.key}`;
          const sourceName = embySources.length === 1 ? 'Emby' : embyConfig.name;

          return searchResult.Items.map((item) => ({
            id: item.Id,
            source: sourceValue,
            source_name: sourceName,
            weight: weightMap.get(sourceValue) ?? 0,
            title: item.Name,
            poster: client.getImageUrl(item.Id, 'Primary', undefined, client.isProxyEnabled() ? proxyToken || undefined : undefined),
            episodes: [],
            episodes_titles: [],
            year: item.ProductionYear?.toString() || '',
            desc: item.Overview || '',
            type_name: item.Type === 'Movie' ? '电影' : '电视剧',
            douban_id: 0,
          }));
        } catch (error) {
          console.error(`[Search] 搜索 ${embyConfig.name} 失败:`, error);
          return [];
        }
      })(),
      new Promise<any[]>((_, reject) =>
        setTimeout(() => reject(new Error(`${embyConfig.name} timeout`)), SOURCE_SEARCH_TIMEOUT_MS)
      ),
    ]).catch((error) => {
      console.error(`[Search] 搜索 ${embyConfig.name} 超时:`, error);
      return [];
    })
  );

  // 搜索 OpenList（如果配置了）- 异步带超时
  const openlistPromise = hasOpenList
    ? Promise.race([
        (async () => {
          try {
            const { getCachedMetaInfo, setCachedMetaInfo } = await import('@/lib/openlist-cache');
            const { getTMDBImageUrl } = await import('@/lib/tmdb.search');
            const { db } = await import('@/lib/db');

            let metaInfo = getCachedMetaInfo();

            if (!metaInfo) {
              const metainfoJson = await db.getGlobalValue('video.metainfo');
              if (metainfoJson) {
                metaInfo = JSON.parse(metainfoJson);
                if (metaInfo) {
                  setCachedMetaInfo(metaInfo);
                }
              }
            }

            if (metaInfo && metaInfo.folders) {
              return Object.entries(metaInfo.folders)
                .filter(([folderName, info]: [string, any]) => {
                  const matchFolder = folderName.toLowerCase().includes(query.toLowerCase());
                  const matchTitle = info.title.toLowerCase().includes(query.toLowerCase());
                  return matchFolder || matchTitle;
                })
                .map(([folderName, info]: [string, any]) => ({
                  id: folderName,
                  source: 'openlist',
                  source_name: '私人影库',
                  weight: weightMap.get('openlist') ?? 0,
                  title: info.title,
                  poster: getTMDBImageUrl(info.poster_path),
                  episodes: [],
                  episodes_titles: [],
                  year: info.release_date.split('-')[0] || '',
                  desc: info.overview,
                  type_name: info.media_type === 'movie' ? '电影' : '电视剧',
                  douban_id: 0,
                }));
            }
            return [];
          } catch (error) {
            console.error('[Search] 搜索 OpenList 失败:', error);
            return [];
          }
        })(),
        new Promise<any[]>((_, reject) =>
          setTimeout(() => reject(new Error('OpenList timeout')), SOURCE_SEARCH_TIMEOUT_MS)
        ),
      ]).catch((error) => {
        console.error('[Search] 搜索 OpenList 超时:', error);
        return [];
      })
    : Promise.resolve([]);

  const scriptSummaries = privateOnly ? [] : await listEnabledSourceScripts();
  const scriptPromises = scriptSummaries.map((script) =>
    Promise.race([
      (async () => {
        try {
          const sourcesExecution = await executeSavedSourceScript({
            key: script.key,
            hook: 'getSources',
            payload: {},
          });
          const sources = normalizeScriptSources(sourcesExecution.result);

          const searchResults = await Promise.all(
            sources.map(async (source) => {
              const execution = await executeSavedSourceScript({
                key: script.key,
                hook: 'search',
                payload: {
                  keyword: query,
                  page: 1,
                  sourceId: source.id,
                },
              });

              return normalizeScriptSearchResults({
                scriptKey: script.key,
                scriptName: script.name,
                sourceId: source.id,
                sourceName: source.name,
                result: execution.result,
              });
            })
          );

          return searchResults.flat();
        } catch (error) {
          console.error(`[Search] 搜索脚本 ${script.name} 失败:`, error);
          return [];
        }
      })(),
      new Promise<any[]>((_, reject) =>
        setTimeout(() => reject(new Error(`${script.name} timeout`)), SOURCE_SEARCH_TIMEOUT_MS)
      ),
    ]).catch((error) => {
      console.error(`[Search] 搜索脚本 ${script.name} 超时:`, error);
      return [];
    })
  );

  // TVBox 桥接源：桥接一次聚合请求跑完全部站点，这里只做收集。
  // 桥接不可达时静默降级为空结果。
  const bridgeSites = privateOnly
    ? []
    : await resolveTVBoxBridgeSites(authInfo.username, specialOnly).catch(
        (error) => {
          console.warn('[Search] 获取 TVBox 桥接站点失败:', error);
          return [];
        }
      );

  const bridgePromise: Promise<any[]> =
    bridgeSites.length > 0
      ? (async () => {
          const collected: any[] = [];
          await runTVBoxBridgeSearch({
            sites: bridgeSites,
            keyword: query,
            onSource: ({ results }) => {
              collected.push(...results);
            },
          });
          return collected;
        })()
      : Promise.resolve([]);

  try {
    const allResults = await Promise.all([
      openlistPromise,
      ...embyPromises,
      ...searchPromises,
      ...scriptPromises,
      bridgePromise,
    ]);

    // 分离结果：第一个是 openlist，接下来是 emby 结果，最后是 api / 脚本 / tvbox 结果
    // 添加安全检查，确保即使某个结果处理出错也不影响其他结果
    const openlistResults = Array.isArray(allResults[0]) ? allResults[0] : [];
    const embyResultsArray = allResults.slice(1, 1 + embyPromises.length);
    const apiResults = allResults.slice(1 + embyPromises.length, 1 + embyPromises.length + searchPromises.length);
    const scriptStart = 1 + embyPromises.length + searchPromises.length;
    const scriptResults = allResults.slice(scriptStart, scriptStart + scriptPromises.length);
    const bridgeResults = allResults.slice(scriptStart + scriptPromises.length);

    // 合并所有 Emby 结果，添加安全检查
    const embyResults = embyResultsArray.filter(Array.isArray).flat();
    const apiResultsFlat = apiResults.filter(Array.isArray).flat();
    const scriptResultsFlat = scriptResults.filter(Array.isArray).flat();
    const bridgeResultsFlat = bridgeResults.filter(Array.isArray).flat();

    const flattenedResults = prepareSearchResults(
      [
        ...openlistResults,
        ...embyResults,
        ...apiResultsFlat,
        ...scriptResultsFlat,
        ...bridgeResultsFlat,
      ],
      weightMap,
      {
        matchTitle,
        disableYellowFilter: config.SiteConfig.DisableYellowFilter,
      }
    );

    const cacheTime = await getCacheTime();

    if (flattenedResults.length === 0) {
      // no cache if empty
      return NextResponse.json({ results: [] }, { status: 200 });
    }

    return NextResponse.json(
      { results: flattenedResults },
      {
        headers: {
          'Cache-Control': `public, max-age=${cacheTime}, s-maxage=${cacheTime}`,
          'CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Vercel-CDN-Cache-Control': `public, s-maxage=${cacheTime}`,
          'Netlify-Vary': 'query',
        },
      }
    );
  } catch (error) {
    console.error('[Search] 搜索结果处理失败:', error);
    return NextResponse.json({ error: '搜索失败' }, { status: 500 });
  }
}
