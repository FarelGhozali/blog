import type { CollectionEntry } from 'astro:content';
import {
  LANGUAGES,
  getLocalizedPosts,
  localizedPath,
  type Lang,
  type ParsedPost,
} from './i18n';

export type LocalizedPost = ParsedPost & { isFallback: boolean };

/** Minimum number of posts required for a tag archive page to be indexed in search engines & sitemap. */
export const MIN_INDEXABLE_TAG_POSTS = 2;

export interface SeriesPartEntry {
  item: LocalizedPost;
  /** 1-based position across the entire series. */
  globalIndex: number;
  /** 1-based position inside its seriesGroup (or equal to globalIndex when ungrouped). */
  groupIndex: number;
}

export interface SeriesPartSection {
  label?: string;
  parts: SeriesPartEntry[];
}

export interface SeriesGroup {
  name: string;
  slug: string;
  posts: LocalizedPost[];
  sections: SeriesPartSection[];
  hasSubgroups: boolean;
  firstPost: LocalizedPost;
  latestPubDate: number;
  totalReadingMin: number;
  tags: string[];
}

/** Deterministic, language-neutral URL slug for a series title. */
export function slugifySeries(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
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

export function groupSeriesParts(posts: LocalizedPost[]): {
  ordered: LocalizedPost[];
  sections: SeriesPartSection[];
  hasSubgroups: boolean;
} {
  const ordered = sortSeriesPosts(posts);
  const hasSubgroups = ordered.some((item) => Boolean(item.entry.data.seriesGroup?.trim()));

  if (!hasSubgroups) {
    return {
      ordered,
      hasSubgroups: false,
      sections: [
        {
          parts: ordered.map((item, idx) => ({
            item,
            globalIndex: idx + 1,
            groupIndex: idx + 1,
          })),
        },
      ],
    };
  }

  const sections: SeriesPartSection[] = [];
  const byLabel = new Map<string, SeriesPartSection>();

  ordered.forEach((item, idx) => {
    const label = item.entry.data.seriesGroup?.trim() || undefined;
    const key = label ?? '__ungrouped__';
    let section = byLabel.get(key);
    if (!section) {
      section = { label, parts: [] };
      byLabel.set(key, section);
      sections.push(section);
    }
    section.parts.push({
      item,
      globalIndex: idx + 1,
      groupIndex: section.parts.length + 1,
    });
  });

  return { ordered, sections, hasSubgroups: true };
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
      const { ordered, sections, hasSubgroups } = groupSeriesParts(items);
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
        slug: slugifySeries(name),
        posts: ordered,
        sections,
        hasSubgroups,
        firstPost: ordered[0],
        latestPubDate,
        totalReadingMin,
        tags,
      };
    })
    .sort((a, b) => b.latestPubDate - a.latestPubDate || a.name.localeCompare(b.name));
}

/**
 * Resolves localized alternate URLs (`hreflang` + language switcher) for a series group
 * by matching shared post `translationKey`s across all supported languages.
 */
export function getSeriesAlternates(
  rawPosts: CollectionEntry<'blog'>[],
  targetGroup: SeriesGroup,
  minPosts: number = 2
): Array<{ lang: Lang; href: string }> {
  const targetKeys = new Set(targetGroup.posts.map((post) => post.translationKey));
  const alternates: Array<{ lang: Lang; href: string }> = [];

  for (const lang of LANGUAGES) {
    const localized = getLocalizedPosts(rawPosts, lang);
    const groups = groupPostsBySeries(localized, minPosts);
    let bestGroup: SeriesGroup | null = null;
    let bestOverlap = 0;

    for (const candidate of groups) {
      let overlap = 0;
      for (const post of candidate.posts) {
        if (targetKeys.has(post.translationKey)) overlap += 1;
      }
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestGroup = candidate;
      }
    }

    if (bestGroup) {
      alternates.push({
        lang,
        href: localizedPath(lang, `/series/${bestGroup.slug}`),
      });
    }
  }

  return alternates;
}
