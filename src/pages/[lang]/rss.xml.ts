import type { APIContext } from 'astro';
import { LANGUAGES, type Lang } from '../../utils/i18n';
import { buildLocalizedRss } from '../../utils/rss';

export function getStaticPaths() {
  return LANGUAGES.map((lang) => ({
    params: { lang },
  }));
}

export async function GET(context: APIContext) {
  const lang = context.params.lang as Lang;
  return buildLocalizedRss(context, lang, `/${lang}/rss.xml`);
}
