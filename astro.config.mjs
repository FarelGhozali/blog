import { defineConfig } from 'astro/config';
import { loadEnv } from 'vite';
import sitemap from '@astrojs/sitemap';
import { satteri } from '@astrojs/markdown-satteri';
import { rehypeCallouts } from './src/plugins/rehype-callouts.mjs';
import { rehypeMermaid } from './src/plugins/rehype-mermaid.mjs';
import { rehypeKatex } from './src/plugins/rehype-katex.mjs';
import { rehypeHeadingAnchors } from './src/plugins/rehype-heading-anchors.mjs';
import { rehypeWikilinks } from './src/plugins/rehype-wikilinks.mjs';
import { rehypeTables } from './src/plugins/rehype-tables.mjs';

// Honor SITE_URL from the shell, the host (e.g. Cloudflare Pages / Vercel), or a local .env file.
const env = { ...loadEnv(process.env.NODE_ENV ?? 'development', process.cwd(), ''), ...process.env };
if (env.SITE_URL) {
  process.env.SITE_URL = env.SITE_URL;
}

export default defineConfig({
  site: env.SITE_URL || 'https://blog.farelghozali.dev',
  integrations: [
    sitemap({
      filter: (page) => {
        const { pathname } = new URL(page);
        return pathname === '/en/' || pathname === '/id/' || pathname.startsWith('/en/') || pathname.startsWith('/id/');
      },
    }),
  ],
  prefetch: {
    prefetchAll: true,
    defaultStrategy: 'hover'
  },
  markdown: {
    processor: satteri({
      features: {
        math: true,
      },
      hastPlugins: [rehypeCallouts(), rehypeMermaid(), rehypeKatex(), rehypeHeadingAnchors(), rehypeWikilinks(), rehypeTables()],
    }),
    shikiConfig: {
      theme: 'github-dark-dimmed',
      wrap: true
    }
  },
  vite: {
    server: {
      watch: {
        ignored: ['**/.obsidian/**', '**/_bases/**', '**/bases/**', '**/_home/**', '**/home/**', '**/_base/**', '**/base/**']
      }
    },
    assetsInclude: ['**/*.base', '**/_bases/**']
  }
});
