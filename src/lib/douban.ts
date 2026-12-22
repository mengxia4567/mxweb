const DOUBAN_FETCH_TIMEOUT = 4000;
const DOUBAN_CORS_PROXY = 'https://ciao-cors.is-an.org/';

async function fetchDoubanJson<T>(
  url: string,
  headers: HeadersInit
): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DOUBAN_FETCH_TIMEOUT);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers,
    });

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }

    return await response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * 通用的豆瓣数据获取函数
 * @param url 请求的URL
 * @returns Promise<T> 返回指定类型的数据
 */
export async function fetchDoubanData<T>(url: string): Promise<T> {
  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    Referer: 'https://movie.douban.com/',
    Accept: 'application/json, text/plain, */*',
    Origin: 'https://movie.douban.com',
  };

  try {
    return await fetchDoubanJson<T>(url, headers);
  } catch {
    return await fetchDoubanJson<T>(
      `${DOUBAN_CORS_PROXY}${encodeURIComponent(url)}`,
      headers
    );
  }
}
