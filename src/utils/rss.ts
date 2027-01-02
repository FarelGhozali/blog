import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import { siteConfig } from '../config/site';
import {
  LANGUAGE_META,
  getLocalizedPosts,
  localizedPath,
  uiStrings,
  type Lang,
} from './i18n';
import { prepareRssContentHtml } from './markdown';
import { withBase } from './url';

export { prepareRssContentHtml };

export async function buildLocalizedRss(
  context: APIContext,
  lang: Lang,
  selfPath: string
): Promise<Response> {
  const t = uiStrings[lang];
  const siteOrigin = (context.site?.toString() || siteConfig.siteUrl).replace(/\/+$/, '');
  const channelSite = new URL(localizedPath(lang, '/'), `${siteOrigin}/`);
  const selfFeedUrl = new URL(withBase(selfPath), `${siteOrigin}/`).href;

  const posts = await getCollection('blog', ({ data }) => !data.draft);
  const localizedPosts = getLocalizedPosts(posts, lang);

  return rss({
    title: `${siteConfig.title} — ${t.blogPageTitle}`,
    description: t.blogPageDesc,
    site: channelSite,
    xmlns: {
      atom: 'http://www.w3.org/2005/Atom',
    },
    items: localizedPosts.map((item) => {
      const contentHtml = prepareRssContentHtml(item.entry.rendered?.html, siteOrigin);
      return {
        title: item.entry.data.title,
        pubDate: item.entry.data.pubDate,
        description: item.entry.data.description,
        link: localizedPath(lang, `/blog/${item.slug}`),
        categories: item.entry.data.tags,
        ...(contentHtml ? { content: contentHtml } : {}),
      };
    }),
    customData: [
      `<language>${LANGUAGE_META[lang].locale.toLowerCase()}</language>`,
      `<atom:link href="${selfFeedUrl}" rel="self" type="application/rss+xml" />`,
    ].join(''),
  });
}
