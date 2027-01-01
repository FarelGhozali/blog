import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import { stripMarkdown } from '../../utils/markdown';
import {
  LANGUAGES,
  formatPostDate,
  getLocalizedPosts,
  localizedPath,
  type Lang,
} from '../../utils/i18n';

export function getStaticPaths() {
  return LANGUAGES.map((lang) => ({
    params: { lang },
  }));
}

export async function GET(context: APIContext) {
  const lang = context.params.lang as Lang;
  const rawPosts = await getCollection('blog', ({ data }) => !data.draft);
  const localized = getLocalizedPosts(rawPosts, lang);

  const tagsMap = new Map<string, number>();
  for (const item of localized) {
    for (const tag of item.entry.data.tags || []) {
      tagsMap.set(tag, (tagsMap.get(tag) ?? 0) + 1);
    }
  }

  const tags = [...tagsMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({
      name,
      count,
      lang,
      url: localizedPath(lang, `/tags/${name}`),
    }));

  const payload = {
    posts: localized.map((item) => ({
      id: item.entry.id,
      translationKey: item.translationKey,
      slug: item.slug,
      lang: item.lang,
      type: 'post' as const,
      title: item.entry.data.title,
      description: item.entry.data.description,
      body: stripMarkdown(item.entry.body ?? ''),
      url: localizedPath(lang, `/blog/${item.slug}`),
      date: formatPostDate(item.entry.data.pubDate, lang, 'short'),
      tags: item.entry.data.tags || [],
    })),
    tags,
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
