import type { CollectionEntry } from 'astro:content';
import { withBase } from './url';

export const LANGUAGES = ['id', 'en'] as const;
export type Lang = (typeof LANGUAGES)[number];

export const DEFAULT_LANG: Lang = 'en';

export const LANGUAGE_META: Record<
  Lang,
  {
    code: Lang;
    label: string;
    shortLabel: string;
    locale: string;
    htmlLang: string;
  }
> = {
  id: {
    code: 'id',
    label: 'Bahasa Indonesia',
    shortLabel: 'ID',
    locale: 'id-ID',
    htmlLang: 'id',
  },
  en: {
    code: 'en',
    label: 'English',
    shortLabel: 'EN',
    locale: 'en-US',
    htmlLang: 'en',
  },
};

export function isValidLang(value: string | undefined | null): value is Lang {
  return value === 'id' || value === 'en';
}

export function getLangFromPath(pathname: string): Lang | null {
  const clean = pathname.replace(/^\/+|\/+$/g, '');
  const firstSegment = clean.split('/')[0];
  return isValidLang(firstSegment) ? firstSegment : null;
}

export function localizedPath(lang: Lang, path: string = '/'): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  const withoutLang = clean.replace(/^\/(?:id|en)(?=\/|$)/, '') || '/';
  const normalized = withoutLang === '/' ? '/' : `${withoutLang.replace(/\/+$/, '')}/`;
  const target = normalized === '/' ? `/${lang}/` : `/${lang}${normalized}`;
  return withBase(target);
}

export interface ParsedPost {
  entry: CollectionEntry<'blog'>;
  lang: Lang;
  /** Shared folder/key linking translations of the same article across languages */
  translationKey: string;
  /** Localized public URL slug (falls back to translationKey if frontmatter `slug` is omitted) */
  slug: string;
}

/**
 * Extracts normalized article translationKey, localized URL slug, and language from a blog entry.
 * Supports folder-based translations:
 *   src/content/blog/<folder>/id.md -> { translationKey: '<folder>', slug: data.slug ?? '<folder>', lang: 'id' }
 *   src/content/blog/<folder>/en.md -> { translationKey: '<folder>', slug: data.slug ?? '<folder>', lang: 'en' }
 * Also supports legacy single-file index.md with optional frontmatter `lang` and `slug`.
 */
export function parsePostEntry(entry: CollectionEntry<'blog'>): ParsedPost {
  const sourcePath = (entry.filePath ?? entry.id)
    .replace(/\\/g, '/')
    .replace(/^\/?src\/content\/blog\//, '')
    .replace(/\.(md|mdx)$/i, '');
  const segments = sourcePath.split('/');
  const lastSegment = segments[segments.length - 1];

  let inferredLang: Lang | null = null;
  let keySegments = [...segments];

  if (isValidLang(lastSegment) && segments.length > 1) {
    inferredLang = lastSegment;
    keySegments = segments.slice(0, -1);
  } else if (lastSegment === 'index' && segments.length > 1) {
    keySegments = segments.slice(0, -1);
  }

  const lang: Lang = entry.data.lang ?? inferredLang ?? 'id';
  const translationKey = keySegments.join('/');
  const customSlug = entry.data.slug?.replace(/^\/+|\/+$/g, '').trim();
  const slug = customSlug || translationKey;

  return { entry, lang, translationKey, slug };
}

/**
 * Groups parsed blog posts by their shared folder/translation key.
 */
export function groupPostsByTranslationKey(
  allEntries: CollectionEntry<'blog'>[]
): Map<string, Partial<Record<Lang, ParsedPost>>> {
  const parsed = allEntries.map(parsePostEntry);
  const byKey = new Map<string, Partial<Record<Lang, ParsedPost>>>();

  for (const item of parsed) {
    const group = byKey.get(item.translationKey) ?? {};
    group[item.lang] = item;
    byKey.set(item.translationKey, group);
  }

  return byKey;
}

/**
 * Returns posts for the target language.
 * If an article has not been translated into the target language yet,
 * falls back to the available version so readers never miss content.
 */
/**
 * Deterministic reverse-chronological comparator for blog posts:
 * 1. Newer `pubDate` first.
 * 2. On the exact same timestamp, group by `series` so distinct series never interleave,
 *    and within the same series put higher `seriesOrder` first (keeps later parts on top and Prev/Next consistent).
 * 3. Deterministic fallback by entry `id`.
 */
export function comparePostsByDateDesc(
  a: CollectionEntry<'blog'>,
  b: CollectionEntry<'blog'>
): number {
  const dateDiff = b.data.pubDate.valueOf() - a.data.pubDate.valueOf();
  if (dateDiff !== 0) {
    return dateDiff;
  }

  const seriesA = a.data.series?.trim() ?? '';
  const seriesB = b.data.series?.trim() ?? '';
  if (seriesA && seriesB && seriesA !== seriesB) {
    return seriesA.localeCompare(seriesB);
  }

  const orderA = a.data.seriesOrder;
  const orderB = b.data.seriesOrder;
  if (orderA !== undefined && orderB !== undefined && orderA !== orderB) {
    return orderB - orderA;
  }
  if (orderA !== undefined && orderB === undefined) {
    return -1;
  }
  if (orderA === undefined && orderB !== undefined) {
    return 1;
  }

  return a.id.localeCompare(b.id);
}

export function getLocalizedPosts(
  allEntries: CollectionEntry<'blog'>[],
  targetLang: Lang
): Array<ParsedPost & { isFallback: boolean }> {
  const byKey = groupPostsByTranslationKey(allEntries);

  const result: Array<ParsedPost & { isFallback: boolean }> = [];
  for (const group of byKey.values()) {
    const exact = group[targetLang];
    if (exact) {
      result.push({ ...exact, isFallback: false });
    } else {
      const fallback = group.en ?? group.id;
      if (fallback) {
        result.push({ ...fallback, isFallback: true });
      }
    }
  }

  return result.sort((a, b) => comparePostsByDateDesc(a.entry, b.entry));
}

export function formatPostDate(
  date: Date,
  lang: Lang,
  monthStyle: 'long' | 'short' = 'long'
): string {
  return date.toLocaleDateString(LANGUAGE_META[lang].locale, {
    year: 'numeric',
    month: monthStyle,
    day: 'numeric',
  });
}

export const uiStrings = {
  id: {
    navHome: 'Beranda',
    navBlog: 'Artikel',
    navSeries: 'Seri',
    navTags: 'Topik',
    navAbout: 'Tentang',
    skipToContent: 'Langsung ke konten',
    searchPlaceholder: 'Cari...',
    searchAria: 'Cari (Ctrl + K)',
    heroTitle: 'Catatan seputar membangun sesuatu, mengoprek sistem, dan memecahkan masalah.',
    heroSubtitle:
      'Kumpulan eksperimen praktis, log debugging, dan berbagai hal yang dipelajari di sepanjang jalan.',
    readArticles: 'Baca Artikel →',
    latestArticles: 'Artikel Terbaru',
    viewAll: 'Lihat semua',
    exploreByTopics: 'Jelajahi Topik',
    allTags: 'Semua topik',
    blogPageTitle: 'Artikel & Catatan',
    blogPageDesc:
      'Eksplorasi seputar rekayasa perangkat lunak, arsitektur sistem, dan alur kerja Linux.',
    topicsLabel: 'Topik:',
    allArticles: 'Semua Artikel',
    filterArticlesPlaceholder: 'Filter artikel...',
    noResults: 'Tidak ada artikel yang cocok dengan filter Anda.',
    updatedOn: 'Diperbarui',
    minRead: 'menit baca',
    listenToArticle: 'Dengarkan Artikel',
    onThisPage: 'Daftar Isi',
    olderPost: '← Sebelumnya',
    newerPost: 'Berikutnya →',
    relatedArticles: 'Artikel Terkait',
    seriesLabel: 'Seri Artikel',
    seriesPartOf: 'Bagian {current} dari {total}',
    featuredSeries: 'Seri Panduan',
    viewSeriesArchive: 'Lihat semua seri',
    seriesIndexTitle: 'Seri Panduan Teknis',
    seriesIndexSubtitle:
      'Kumpulan panduan bertahap yang disusun berurutan dari fondasi hingga operasional harian.',
    seriesBreadcrumb: 'Seri',
    seriesPartsHeading: 'Urutan Bagian',
    seriesDetailDesc:
      'Seri panduan teknis {count} bagian (~{minutes} menit baca) membahas {series}.',
    viewSeriesOverview: 'Lihat halaman seri',
    searchAllSeries: 'Semua Seri',
    seriesPartsCount: '{count} bagian',
    startSeries: 'Mulai bagian 1',
    seriesMoreParts: '+{count} bagian lagi',
    filterAllPosts: 'Semua',
    filterSeriesOnly: 'Seri',
    seriesPartBadge: 'Bagian {order}',
    seriesArchiveSummary: '{series} seri · {articles} artikel',
    noSeriesResults: 'Tidak ada seri yang cocok dengan filter Anda.',
    writtenBy: 'Ditulis oleh',
    authorBio:
      'Mahasiswa Teknik Informatika yang mendokumentasikan sistem Linux, infrastruktur server self-hosted, dan rekayasa perangkat lunak.',
    authorSectionLabel: 'Tentang penulis',
    shareLabel: 'Bagikan:',
    shareArticle: 'Bagikan artikel',
    shareButton: 'Bagikan',
    editOnGithub: 'Edit di GitHub',
    reportIssue: 'Laporkan isu',
    articleFeedbackAria: 'Bagikan dan umpan balik artikel',
    commentsTitle: 'Diskusi & Catatan',
    aboutPageTitle: 'Tentang & Kolofon',
    aboutPageDesc:
      'Profil penulis, topik fokus, arsitektur teknis blog, dan kanal umpan balik untuk Farel\'s Notes.',
    aboutEyebrow: 'PROFIL & KOLOFON',
    aboutIntroLead:
      'Farel\'s Notes adalah arsip catatan teknis bilingual (Bahasa Indonesia & English) berisi eksperimen lapangan, log debugging mendalam, dan panduan arsitektur sistem yang benar-benar dijalankan di lingkungan nyata.',
    aboutFocusHeading: 'Fokus & Seri Utama',
    aboutColophonHeading: 'Kolofon & Arsitektur Blog',
    aboutConnectHeading: 'Terhubung & Umpan Balik',
    aboutConnectDesc:
      'Menemukan perintah yang usang, error di distro tertentu, atau ingin mendiskusikan konfigurasi? Laporkan isu atau kirim koreksi langsung di repositori GitHub.',
    aboutReadProfile: 'Tentang penulis',
    searchAllAbout: 'Tentang & Kolofon',
    searchActionMotion: 'Ganti mode kursor & scroll (Contour / Native)',
    searchActionMotionHint: 'motion',
    motionToggleLabel: 'Efek kursor & scroll',
    motionModeContour: 'Contour',
    motionModeNative: 'Native',
    shareDirectlyTo: 'Bagikan langsung ke:',
    copyUrl: 'Salin URL',
    copied: 'Tersalin!',
    qrCodeTitle: 'Kode QR Artikel',
    qrCodeHint: 'Pindai dengan kamera ponsel untuk membuka artikel ini',
    downloadQrPng: 'Unduh PNG',
    downloadQrSvg: 'Unduh SVG',
    qrCodeAlt: 'Kode QR untuk URL artikel',
    tagsHeaderTitle: 'Jelajahi berdasarkan Topik',
    tagsHeaderSubtitle: 'Telusuri catatan dan artikel berdasarkan kategori topik.',
    tagBreadcrumb: 'Topik',
    taggedWith: 'Artikel dengan topik',
    articleSingular: 'artikel',
    articlePlural: 'artikel',
    found: 'ditemukan',
    notFoundTitle: 'Halaman Tidak Ditemukan',
    notFoundText:
      'Catatan atau artikel yang Anda cari telah dipindahkan, diubah namanya, atau tidak tersedia.',
    returnHome: 'Kembali ke Beranda',
    browseAllArticles: 'Lihat Semua Artikel',
    fallbackLanguageNotice:
      'Artikel ini belum tersedia dalam Bahasa Indonesia dan ditampilkan dalam bahasa aslinya.',
    searchModalPlaceholder: 'Cari artikel, perintah, kode, atau topik...',
    searchQuickAccess: 'Akses Cepat & Navigasi',
    searchAllArticles: 'Semua Artikel',
    searchAllTags: 'Semua Topik',
    searchHint: 'Ketik kata kunci apa saja untuk memfilter secara real-time.',
    searchNavigate: 'Navigasi',
    searchSelect: 'Pilih',
    searchClose: 'Tutup',
    searchLoading: 'Memuat indeks pencarian...',
    searchNoResultsPrefix: 'Tidak ada hasil untuk',
    searchNoResultsDesc: 'Coba kata kunci lain seperti',
    searchCategoryArticles: 'Artikel Blog',
    searchCategoryTags: 'Topik & Tag',
    searchCategoryActions: 'Aksi Cepat',
    searchActionTheme: 'Ganti tema terang / gelap',
    searchActionThemeHint: 'tema',
    searchActionAccent: 'Ganti warna aksen',
    searchActionAccentHint: 'aksen',
    searchActionGrid: 'Tampilkan / sembunyikan grid',
    searchActionGridHint: 'G',
    langDropdownHeader: 'PILIH BAHASA',
    specCardLabel: 'SPEC ARSIP',
    specArticles: 'ARTIKEL',
    specSeries: 'SERI',
    specTopics: 'TOPIK',
    specUpdated: 'PEMBARUAN TERAKHIR',
    specFocus: 'FOKUS UTAMA',
    specSearchCta: 'Cari catatan & perintah',
    tagsFilterPlaceholder: 'Filter topik atau judul...',
    tagsBrowseTopic: 'Lihat topik',
    tagsMoreInTopic: '+{count} lainnya',
    tagsNoMatch: 'Tidak ada topik yang cocok dengan pencarian Anda.',
  },
  en: {
    navHome: 'Home',
    navBlog: 'Blog',
    navSeries: 'Series',
    navTags: 'Tags',
    navAbout: 'About',
    skipToContent: 'Skip to content',
    searchPlaceholder: 'Search...',
    searchAria: 'Search (Ctrl + K)',
    heroTitle: 'Notes on building things, tinkering with systems, and solving problems.',
    heroSubtitle:
      'A collection of practical experiments, debugging logs, and things learned along the way.',
    readArticles: 'Read Articles →',
    latestArticles: 'Latest Articles',
    viewAll: 'View all',
    exploreByTopics: 'Explore by Topics',
    allTags: 'All tags',
    blogPageTitle: 'Articles & Notes',
    blogPageDesc:
      'Explorations in software engineering, system architecture, and Linux workflows.',
    topicsLabel: 'Topics:',
    allArticles: 'All Articles',
    filterArticlesPlaceholder: 'Filter articles...',
    noResults: 'No articles found matching your filter.',
    updatedOn: 'Updated',
    minRead: 'min read',
    listenToArticle: 'Listen to Article',
    onThisPage: 'On This Page',
    olderPost: '← Older',
    newerPost: 'Newer →',
    relatedArticles: 'Related Articles',
    seriesLabel: 'Article Series',
    seriesPartOf: 'Part {current} of {total}',
    featuredSeries: 'Technical Series',
    viewSeriesArchive: 'View all series',
    seriesIndexTitle: 'Technical Series',
    seriesIndexSubtitle:
      'Structured multi-part engineering guides ordered from core foundations to day-2 operations.',
    seriesBreadcrumb: 'Series',
    seriesPartsHeading: 'Series Curriculum',
    seriesDetailDesc:
      'A {count}-part technical guide series (~{minutes} min read) covering {series}.',
    viewSeriesOverview: 'View series overview',
    searchAllSeries: 'All Series',
    seriesPartsCount: '{count} parts',
    startSeries: 'Start part 1',
    seriesMoreParts: '+{count} more',
    filterAllPosts: 'All',
    filterSeriesOnly: 'Series',
    seriesPartBadge: 'Part {order}',
    seriesArchiveSummary: '{series} series · {articles} articles',
    noSeriesResults: 'No series found matching your filter.',
    writtenBy: 'Written by',
    authorBio:
      'Informatics Engineering student documenting Linux systems, self-hosted server infrastructure, and software engineering.',
    authorSectionLabel: 'About the author',
    shareLabel: 'Share:',
    shareArticle: 'Share article',
    shareButton: 'Share',
    editOnGithub: 'Edit on GitHub',
    reportIssue: 'Report issue',
    articleFeedbackAria: 'Article sharing and feedback',
    commentsTitle: 'Discussion & Notes',
    aboutPageTitle: 'About & Colophon',
    aboutPageDesc:
      'Author profile, core technical focus areas, blog architecture colophon, and feedback channels for Farel\'s Notes.',
    aboutEyebrow: 'PROFILE & COLOPHON',
    aboutIntroLead:
      'Farel\'s Notes is a bilingual (English & Bahasa Indonesia) technical archive of hands-on experiments, deep debugging post-mortems, and production-tested systems architecture runbooks.',
    aboutFocusHeading: 'Core Focus & Series',
    aboutColophonHeading: 'Colophon & Technical Stack',
    aboutConnectHeading: 'Connect & Feedback',
    aboutConnectDesc:
      'Spotted an outdated command, a distro-specific snag, or want to suggest a correction? Open an issue or submit a fix directly on the blog GitHub repository.',
    aboutReadProfile: 'About & colophon',
    searchAllAbout: 'About & Colophon',
    searchActionMotion: 'Toggle cursor & smooth scroll (Contour / Native)',
    searchActionMotionHint: 'motion',
    motionToggleLabel: 'Cursor & scroll mode',
    motionModeContour: 'Contour',
    motionModeNative: 'Native',
    shareDirectlyTo: 'Share directly to:',
    copyUrl: 'Copy URL',
    copied: 'Copied!',
    qrCodeTitle: 'Article QR Code',
    qrCodeHint: 'Scan with your phone camera to open this article',
    downloadQrPng: 'Download PNG',
    downloadQrSvg: 'Download SVG',
    qrCodeAlt: 'QR Code for article URL',
    tagsHeaderTitle: 'Explore by Tag',
    tagsHeaderSubtitle: 'Browse notes and articles grouped by topics.',
    tagBreadcrumb: 'Tags',
    taggedWith: 'Content tagged with',
    articleSingular: 'article',
    articlePlural: 'articles',
    found: 'found',
    notFoundTitle: 'Page Not Found',
    notFoundText:
      'The note or article you are trying to access has been moved, renamed, or no longer exists.',
    returnHome: 'Return to Home',
    browseAllArticles: 'Browse All Articles',
    fallbackLanguageNotice:
      'This article is not yet translated into English and is displayed in its original language.',
    searchModalPlaceholder: 'Search articles, commands, code, or tags...',
    searchQuickAccess: 'Quick Access & Navigation',
    searchAllArticles: 'All Articles',
    searchAllTags: 'All Tags',
    searchHint: 'Type any keyword to filter in real-time.',
    searchNavigate: 'Navigate',
    searchSelect: 'Select',
    searchClose: 'Close',
    searchLoading: 'Loading search index...',
    searchNoResultsPrefix: 'No results found for',
    searchNoResultsDesc: 'Try searching for keywords like',
    searchCategoryArticles: 'Blog Articles',
    searchCategoryTags: 'Tags & Topics',
    searchCategoryActions: 'Actions',
    searchActionTheme: 'Toggle light / dark',
    searchActionThemeHint: 'theme',
    searchActionAccent: 'Next accent color',
    searchActionAccentHint: 'accent',
    searchActionGrid: 'Toggle grid overlay',
    searchActionGridHint: 'G',
    langDropdownHeader: 'LANGUAGE',
    specCardLabel: 'ARCHIVE SPEC',
    specArticles: 'NOTES',
    specSeries: 'SERIES',
    specTopics: 'TOPICS',
    specUpdated: 'LAST UPDATED',
    specFocus: 'CORE FOCUS',
    specSearchCta: 'Search notes & commands',
    tagsFilterPlaceholder: 'Filter topics or titles...',
    tagsBrowseTopic: 'Browse topic',
    tagsMoreInTopic: '+{count} more',
    tagsNoMatch: 'No topics match your filter.',
  },
} as const;
