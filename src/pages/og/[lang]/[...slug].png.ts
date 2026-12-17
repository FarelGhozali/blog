import type { APIRoute, GetStaticPaths } from 'astro';
import { getCollection, type CollectionEntry } from 'astro:content';
import {
  LANGUAGES,
  formatPostDate,
  groupPostsByTranslationKey,
  type Lang,
} from '../../../utils/i18n';
import { generateOgImagePng } from '../../../utils/og';

interface RouteProps {
  post: CollectionEntry<'blog'>;
  lang: Lang;
}

export const getStaticPaths: GetStaticPaths = async () => {
  const rawPosts = await getCollection('blog', ({ data }) => !data.draft);
  const byKey = groupPostsByTranslationKey(rawPosts);

  const paths = [];
  for (const group of byKey.values()) {
    for (const lang of LANGUAGES) {
      const chosen = group[lang] ?? group.en ?? group.id;
      if (!chosen) continue;

      paths.push({
        params: { lang, slug: chosen.slug },
        props: {
          post: chosen.entry,
          lang,
        } satisfies RouteProps,
      });
    }
  }

  return paths;
};

export const GET: APIRoute = async ({ props }) => {
  const { post, lang } = props as RouteProps;
  const formattedDate = formatPostDate(post.data.pubDate, lang, 'long');

  const png = await generateOgImagePng({
    title: post.data.title,
    description: post.data.description,
    date: formattedDate,
    tags: post.data.tags,
    lang,
  });

  return new Response(new Uint8Array(png), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
};
