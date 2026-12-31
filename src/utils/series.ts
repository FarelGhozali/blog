import type { ParsedPost } from './i18n';

export type LocalizedPost = ParsedPost & { isFallback: boolean };

export interface SeriesGroup {
  name: string;
  posts: LocalizedPost[];
  firstPost: LocalizedPost;
  latestPubDate: number;
  totalReadingMin: number;
  tags: string[];
}

export function getReadingTime(body?: string): number {
  return Math.max(1, Math.ceil((body ?? '').split(/\s+/).filter(Boolean).length / 200));
}

export function sortSeriesPosts(posts: LocalizedPost[]): LocalizedPost[] {
  return [...posts].sort((a, b) => {
    const orderA = a.entry.data.seriesOrder;
    const orderB = b.entry.data.seriesOrder;

    if (orderA !== undefined && orderB !== undefined && orderA !== orderB) {
      return orderA - orderB;
    }
    if (orderA !== undefined && orderB === undefined) return -1;
    if (orderA === undefined && orderB !== undefined) return 1;

    const dateDiff = a.entry.data.pubDate.valueOf() - b.entry.data.pubDate.valueOf();
    return dateDiff !== 0 ? dateDiff : a.slug.localeCompare(b.slug);
  });
}

export function groupPostsBySeries(
  posts: LocalizedPost[],
  minPosts: number = 2
): SeriesGroup[] {
  const seriesMap = new Map<string, LocalizedPost[]>();

  for (const item of posts) {
    const seriesName = item.entry.data.series?.trim();
    if (!seriesName) continue;
    const list = seriesMap.get(seriesName) ?? [];
    list.push(item);
    seriesMap.set(seriesName, list);
  }

  return [...seriesMap.entries()]
    .filter(([, items]) => items.length >= minPosts)
    .map(([name, items]) => {
      const ordered = sortSeriesPosts(items);
      const latestPubDate = Math.max(
        ...ordered.map((p) => (p.entry.data.updatedDate ?? p.entry.data.pubDate).valueOf())
      );
      const totalReadingMin = ordered.reduce(
        (sum, p) => sum + getReadingTime(p.entry.body),
        0
      );

      const tagCounts = new Map<string, number>();
      for (const part of ordered) {
        for (const tag of part.entry.data.tags || []) {
          tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        }
      }
      const tags = [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([tag]) => tag);

      return {
        name,
        posts: ordered,
        firstPost: ordered[0],
        latestPubDate,
        totalReadingMin,
        tags,
      };
    })
    .sort((a, b) => b.latestPubDate - a.latestPubDate || a.name.localeCompare(b.name));
}
