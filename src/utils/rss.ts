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
import { withBase } from './url';

/**
 * Prepares pre-rendered Sätteri HTML for RSS `<content:encoded>`:
 * - Strips interactive toolbar buttons and heading anchor `#` links
 * - Converts root-relative `href`/`src` URLs to absolute URLs
 * - Escapes `]]>` sequences so XML CDATA blocks stay strictly well-formed
 */
export function prepareRssContentHtml(rawHtml: string | undefined, siteOrigin: string): string | undefined {
  if (!rawHtml) return undefined;
  const origin = siteOrigin.replace(/\/+$/, '');

  return rawHtml
    .replace(/<div class="mermaid-toolbar">[\s\S]*?<\/div>/gi, '')
    .replace(/<a\b[^>]*class="[^"]*\bheading-anchor\b[^"]*"[^>]*>[\s\S]*?<\/a>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/\b(href|src)="(\/(?!\/)[^"]*)"/gi, (_, attr: string, relPath: string) => `${attr}="${origin}${relPath}"`)
    .replace(/\]\]>/g, ']]]]><![CDATA[>')
    .trim();
}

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
