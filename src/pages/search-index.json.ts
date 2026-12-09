import { getCollection } from 'astro:content';
import { stripMarkdown } from '../utils/markdown';
import {
  LANGUAGES,
  formatPostDate,
  getLocalizedPosts,
  localizedPath,
  parsePostEntry,
} from '../utils/i18n';

export async function GET() {
  const rawPosts = (await getCollection('blog', ({ data }) => !data.draft))
    .sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());

  const tags: Array<{ name: string; count: number; lang: 'id' | 'en'; url: string }> = [];

  for (const lang of LANGUAGES) {
    const localized = getLocalizedPosts(rawPosts, lang);
    const tagsMap = new Map<string, number>();
    for (const item of localized) {
      for (const tag of item.entry.data.tags || []) {
        tagsMap.set(tag, (tagsMap.get(tag) ?? 0) + 1);
      }
    }
    for (const [name, count] of [...tagsMap.entries()].sort((a, b) => b[1] - a[1])) {
      tags.push({
        name,
        count,
        lang,
        url: localizedPath(lang, `/tags/${name}`),
      });
    }
  }

  const items = {
    posts: rawPosts.map((p) => {
      const parsed = parsePostEntry(p);
      return {
        id: p.id,
        translationKey: parsed.translationKey,
        slug: parsed.slug,
        lang: parsed.lang,
        type: 'post' as const,
        title: p.data.title,
        description: p.data.description,
        body: stripMarkdown(p.body ?? ''),
        url: localizedPath(parsed.lang, `/blog/${parsed.slug}`),
        date: formatPostDate(p.data.pubDate, parsed.lang, 'short'),
        tags: p.data.tags || [],
      };
    }),
    projects: [],
    tags,
  };

  return new Response(JSON.stringify(items), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
