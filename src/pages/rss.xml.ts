import type { APIContext } from 'astro';
import { DEFAULT_LANG } from '../utils/i18n';
import { buildLocalizedRss } from '../utils/rss';

export async function GET(context: APIContext) {
  return buildLocalizedRss(context, DEFAULT_LANG, '/rss.xml');
}
