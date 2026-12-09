/**
 * Granular Feature Flags ("Complete by default, minimalist on demand")
 *
 * All flags default to `true` when omitted.
 * Set any flag to `false` to completely eliminate markup, styles, and scripts during SSG build.
 */
export interface SiteFeatures {
  /** Full-text search modal + Ctrl/Cmd+K shortcuts + header triggers */
  search?: boolean;
  /** Thin top-of-viewport reading progress indicator for long articles */
  readingProgress?: boolean;
  /** Hover-revealed H2/H3 section anchor links (#) */
  headingAnchors?: boolean;
  /** Sticky sidebar table of contents in blog posts */
  tableOfContents?: boolean;
  /** "X min read" badge in post headers */
  readingTime?: boolean;
  /** Accessible text-to-speech audio reader in blog posts */
  audioPlayer?: boolean;
  /** Tag badges in post headers, article cards, and tag clouds */
  tags?: boolean;
  /** Share modal and trigger bar in blog posts */
  socialShare?: boolean;
  /** QR code generator and download inside the article share modal */
  qrCode?: boolean;
  /** Theme toggle dropdown (White, Cream, Slate, Midnight) */
  themeSwitcher?: boolean;
  /** Floating smooth-scroll back-to-top button */
  backToTop?: boolean;
  /** Smooth image zoom modal on click */
  imageZoom?: boolean;
  /** Interactive blog comments powered by ScatterLeaf */
  comments?: boolean;
  /** Tag-based related articles section at the end of blog posts */
  relatedPosts?: boolean;
  /** Multi-part article series navigation box in blog posts */
  seriesNav?: boolean;
}

export interface SiteConfig {
  title: string;
  tagline: string;
  description: string;
  author: string;
  siteUrl: string;
  defaultTheme: 'white' | 'cream' | 'slate' | 'midnight';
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
  }[];
  comments?: {
    enabled: boolean;
    provider: 'scatterleaf';
    repo: string;
    category?: string;
    theme?: 'auto' | 'light' | 'dark' | 'cream' | 'midnight' | 'slate' | 'white' | 'clean-white';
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
  siteUrl: (typeof process !== 'undefined' && process.env?.SITE_URL) || (import.meta as any).env?.SITE_URL || 'https://blog.farelghozali.dev',
  defaultTheme: 'cream',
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
    backToTop: true,
    imageZoom: true,
    comments: false,
    relatedPosts: true,
    seriesNav: true
  },
  socialLinks: {
    github: 'https://github.com/FarelGhozali'
  },
  navLinks: [
    { title: 'Home', href: '/' },
    { title: 'Blog', href: '/blog' },
    { title: 'Tags', href: '/tags' }
  ],
  comments: {
    enabled: false,
    provider: 'scatterleaf',
    repo: '',
    category: 'General',
    theme: 'auto',
    lang: 'auto',
    clientId: '',
    broker: (typeof process !== 'undefined' && process.env?.PUBLIC_SCATTERLEAF_BROKER) || (import.meta as any).env?.PUBLIC_SCATTERLEAF_BROKER || '',
    features: {
      images: true
    }
  }
};
