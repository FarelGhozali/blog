import fs from 'node:fs';
import path from 'node:path';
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
import { shikiCodeMetaTransformer } from './src/plugins/shiki-code-meta.mjs';

const env = { ...loadEnv(process.env.NODE_ENV ?? 'development', process.cwd(), ''), ...process.env };
if (env.SITE_URL) {
  process.env.SITE_URL = env.SITE_URL;
}

/** Collect legacy alias redirect paths so sitemap only lists canonical URLs. */
function getLegacyRedirectPaths() {
  const redirects = new Set();
  const blogDir = path.resolve('src/content/blog');
  if (!fs.existsSync(blogDir)) return redirects;

  for (const folder of fs.readdirSync(blogDir)) {
    const folderPath = path.join(blogDir, folder);
    if (!fs.statSync(folderPath).isDirectory()) continue;

    const slugsByLang = {};
    for (const lang of ['id', 'en']) {
      for (const ext of ['md', 'mdx']) {
        const filePath = path.join(folderPath, `${lang}.${ext}`);
        if (!fs.existsSync(filePath)) continue;
        const raw = fs.readFileSync(filePath, 'utf8');
        const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        const slugMatch = fmMatch?.[1].match(/^slug:\s*["']?([^"'\r\n]+)["']?\s*$/m);
        slugsByLang[lang] = (slugMatch?.[1]?.trim() || folder).replace(/^\/+|\/+$/g, '');
      }
    }

    for (const lang of ['id', 'en']) {
      const canonical = slugsByLang[lang] ?? slugsByLang.en ?? slugsByLang.id;
      if (!canonical) continue;
      for (const candidate of [folder, slugsByLang.en, slugsByLang.id]) {
        if (candidate && candidate !== canonical) {
          redirects.add(`/${lang}/blog/${candidate}/`);
        }
      }
    }
  }

  return redirects;
}

const legacyRedirectPaths = getLegacyRedirectPaths();

const contentDir = path.resolve('src/content').replace(/\\/g, '/');

export default defineConfig({
  site: env.SITE_URL || 'https://blog.farelghozali.dev',
  integrations: [
    sitemap({
      filter: (page) => {
        const { pathname } = new URL(page);
        if (legacyRedirectPaths.has(pathname)) return false;
        return pathname === '/en/' || pathname === '/id/' || pathname.startsWith('/en/') || pathname.startsWith('/id/');
      },
    }),
  ],
  prefetch: {
    prefetchAll: true,
    defaultStrategy: 'hover',
  },
  markdown: {
    processor: satteri({
      features: {
        math: true,
      },
      hastPlugins: [
        rehypeCallouts(),
        rehypeMermaid(),
        rehypeKatex(),
        rehypeHeadingAnchors(),
        rehypeWikilinks(),
        rehypeTables(),
      ],
    }),
    shikiConfig: {
      themes: {
        light: 'github-light',
        dark: 'github-dark-dimmed',
      },
      defaultColor: false,
      wrap: false,
      transformers: [shikiCodeMetaTransformer()],
    },
  },
  vite: {
    build: {
      // Mermaid 12 lazy-loads mermaid.core (~671 kB), mermaid-parser.core (~644 kB), and elk (~1.49 MB) on demand.
      chunkSizeWarningLimit: 1550,
    },
    server: {
      watch: {
        // Scope VaultCMS ignores to src/content so patterns like '**/home/**' never match /home/<user>/...
        ignored: [
          '**/.obsidian/**',
          ...['_bases', 'bases', '_home', 'home', '_base', 'base'].flatMap((dir) => [
            `${contentDir}/${dir}`,
            `${contentDir}/${dir}/**`,
          ]),
        ],
      },
    },
    assetsInclude: ['**/*.base', '**/_bases/**'],
  },
});
