/**
 * Site configuration & granular feature flags.
 * Visual system: Contour DNA (Light/Dark + Blue/Orange/Lime accents).
 */
export type ThemeMode = 'light' | 'dark';
export type AccentColor = 'blue' | 'orange' | 'lime';

export interface SiteFeatures {
  search?: boolean;
  readingProgress?: boolean;
  headingAnchors?: boolean;
  tableOfContents?: boolean;
  readingTime?: boolean;
  audioPlayer?: boolean;
  tags?: boolean;
  socialShare?: boolean;
  qrCode?: boolean;
  themeSwitcher?: boolean;
  accentSwitcher?: boolean;
  backToTop?: boolean;
  imageZoom?: boolean;
  comments?: boolean;
  relatedPosts?: boolean;
  seriesNav?: boolean;
  authorStrip?: boolean;
}

export interface SiteConfig {
  title: string;
  tagline: string;
  description: string;
  author: string;
  siteUrl: string;
  portfolioUrl: string;
  repoUrl: string;
  repoBranch: string;
  defaultTheme: ThemeMode;
  defaultAccent: AccentColor;
  features?: SiteFeatures;
  socialLinks: {
    github?: string;
    twitter?: string;
    linkedin?: string;
    email?: string;
  };
  navLinks: {
    title: string;
    href: string;
    code: string;
  }[];
  comments?: {
    enabled: boolean;
    provider: 'scatterleaf' | 'giscus';
    repo: string;
    repoId?: string;
    category?: string;
    categoryId?: string;
    mapping?: 'pathname' | 'url' | 'title' | 'og:title';
    theme?: 'auto' | 'light' | 'dark';
    lang?: string;
    broker?: string;
    clientId?: string;
    order?: 'oldest' | 'newest';
    features?: {
      reactions?: boolean;
      skinTone?: boolean;
      sorting?: boolean;
      codeScroll?: boolean;
      preview?: boolean;
      search?: boolean;
      images?: boolean;
    };
  };
}

export const siteConfig: SiteConfig = {
  title: "Farel's Notes",
  tagline: 'Technical notes on systems architecture, Linux workflows, and local AI engineering.',
  description: 'Technical notes, systems engineering guides, and low-level computing explorations by Muhammad Farel Al Ghozali.',
  author: 'Muhammad Farel Al Ghozali',
  siteUrl:
    (typeof process !== 'undefined' && process.env?.SITE_URL) ||
    (import.meta as any).env?.SITE_URL ||
    'https://blog.farelghozali.dev',
  portfolioUrl: 'https://farelghozali.dev',
  repoUrl: 'https://github.com/FarelGhozali/blog',
  repoBranch: 'main',
  defaultTheme: 'light',
  defaultAccent: 'blue',
  features: {
    search: true,
    readingProgress: true,
    headingAnchors: true,
    tableOfContents: true,
    readingTime: true,
    audioPlayer: true,
    tags: true,
    socialShare: true,
    qrCode: true,
    themeSwitcher: true,
    accentSwitcher: true,
    backToTop: true,
    imageZoom: true,
    comments: false,
    relatedPosts: true,
    seriesNav: true,
    authorStrip: true,
  },
  socialLinks: {
    github: 'https://github.com/FarelGhozali',
  },
  navLinks: [
    { title: 'Home', href: '/', code: '01' },
    { title: 'Blog', href: '/blog', code: '02' },
    { title: 'Series', href: '/series', code: '03' },
    { title: 'Tags', href: '/tags', code: '04' },
    { title: 'About', href: '/about', code: '05' },
  ],
  comments: {
    enabled: false,
    provider: 'scatterleaf',
    repo: '',
    category: 'General',
    theme: 'auto',
    lang: 'auto',
    clientId: '',
    broker:
      (typeof process !== 'undefined' && process.env?.PUBLIC_SCATTERLEAF_BROKER) ||
      (import.meta as any).env?.PUBLIC_SCATTERLEAF_BROKER ||
      '',
    features: {
      images: true,
    },
  },
};
