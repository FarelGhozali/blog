import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import { siteConfig } from '../../config/site';
import {
  LANGUAGES,
  LANGUAGE_META,
  getLocalizedPosts,
  uiStrings,
  type Lang,
} from '../../utils/i18n';
import { withBase } from '../../utils/url';

export function getStaticPaths() {
  return LANGUAGES.map((lang) => ({
    params: { lang },
  }));
}

export async function GET(context: APIContext) {
  const lang = context.params.lang as Lang;
  const t = uiStrings[lang];
  const posts = await getCollection('blog', ({ data }) => !data.draft);
  const localizedPosts = getLocalizedPosts(posts, lang);

  return rss({
    title: `${siteConfig.title} — ${t.blogPageTitle}`,
    description: t.blogPageDesc,
    site: context.site || siteConfig.siteUrl,
    items: localizedPosts.map((item) => ({
      title: item.entry.data.title,
      pubDate: item.entry.data.pubDate,
      description: item.entry.data.description,
      link: withBase(`/${lang}/blog/${item.slug}/`),
      categories: item.entry.data.tags,
    })),
    customData: `<language>${LANGUAGE_META[lang].locale.toLowerCase()}</language>`,
  });
}
