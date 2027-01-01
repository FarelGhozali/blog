import type { APIRoute, GetStaticPaths } from 'astro';
import { getCollection } from 'astro:content';
import {
  LANGUAGES,
  formatPostDate,
  getLocalizedPosts,
  uiStrings,
  type Lang,
} from '../../../../utils/i18n';
import { generateOgImagePng } from '../../../../utils/og';
import { groupPostsBySeries, type SeriesGroup } from '../../../../utils/series';

interface RouteProps {
  group: SeriesGroup;
  lang: Lang;
}

export const getStaticPaths: GetStaticPaths = async () => {
  const rawPosts = await getCollection('blog', ({ data }) => !data.draft);
  const paths = [];

  for (const lang of LANGUAGES) {
    const localized = getLocalizedPosts(rawPosts, lang);
    const groups = groupPostsBySeries(localized, 2);

    for (const group of groups) {
      paths.push({
        params: { lang, series: group.slug },
        props: {
          group,
          lang,
        } satisfies RouteProps,
      });
    }
  }

  return paths;
};

export const GET: APIRoute = async ({ props }) => {
  const { group, lang } = props as RouteProps;
  const t = uiStrings[lang];
  const description = t.seriesDetailDesc
    .replace('{count}', String(group.posts.length))
    .replace('{minutes}', String(group.totalReadingMin))
    .replace('{series}', group.name);
  const formattedDate = formatPostDate(new Date(group.latestPubDate), lang, 'long');

  const png = await generateOgImagePng({
    title: group.name,
    description,
    date: formattedDate,
    tags: group.tags,
    lang,
  });

  return new Response(new Uint8Array(png), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
};
