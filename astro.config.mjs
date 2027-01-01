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

/** Parse unique tags from YAML frontmatter (supports inline `[a, b]` and block `- a` syntax). */
function parseFrontmatterTags(fm) {
  const inlineMatch = fm.match(/^tags:\s*\[([^\]]*)\]\s*$/m);
  if (inlineMatch) {
    return [
      ...new Set(
        inlineMatch[1]
          .split(',')
          .map((item) => item.trim().replace(/^["']|["']$/g, '').trim())
          .filter(Boolean)
      ),
    ];
  }

  const blockMatch = fm.match(/^tags:\s*\r?\n((?:[ \t]+-[ \t]+[^\r\n]+\r?\n?)*)/m);
  if (blockMatch) {
    return [
      ...new Set(
        blockMatch[1]
          .split(/\r?\n/)
          .map((line) => line.replace(/^[ \t]*-[ \t]*/, '').trim().replace(/^["']|["']$/g, '').trim())
          .filter(Boolean)
      ),
    ];
  }

  return [];
}

/** Collect legacy alias redirects and thin tag archives (< minTagPosts) excluded from sitemap. */
function getExcludedSitemapPaths(minTagPosts = 2) {
  const excluded = new Set();
  const blogDir = path.resolve('src/content/blog');
  if (!fs.existsSync(blogDir)) return excluded;

  const tagCountsByLang = { id: new Map(), en: new Map() };

  for (const folder of fs.readdirSync(blogDir)) {
    const folderPath = path.join(blogDir, folder);
    if (!fs.statSync(folderPath).isDirectory()) continue;

    const entriesByLang = {};
    for (const lang of ['id', 'en']) {
      for (const ext of ['md', 'mdx']) {
        const filePath = path.join(folderPath, `${lang}.${ext}`);
        if (!fs.existsSync(filePath)) continue;
        const raw = fs.readFileSync(filePath, 'utf8');
        const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
        if (/^draft:\s*true\s*$/m.test(fm)) continue;
        const slugMatch = fm.match(/^slug:\s*["']?([^"'\r\n]+)["']?\s*$/m);
        entriesByLang[lang] = {
          slug: (slugMatch?.[1]?.trim() || folder).replace(/^\/+|\/+$/g, ''),
          tags: parseFrontmatterTags(fm),
        };
      }
    }

    for (const lang of ['id', 'en']) {
      const chosen = entriesByLang[lang] ?? entriesByLang.en ?? entriesByLang.id;
      if (!chosen) continue;

      for (const tag of chosen.tags) {
        tagCountsByLang[lang].set(tag, (tagCountsByLang[lang].get(tag) ?? 0) + 1);
      }

      for (const candidate of [folder, entriesByLang.en?.slug, entriesByLang.id?.slug]) {
        if (candidate && candidate !== chosen.slug) {
          excluded.add(`/${lang}/blog/${candidate}/`);
        }
      }
    }
  }

  for (const lang of ['id', 'en']) {
    for (const [tag, count] of tagCountsByLang[lang].entries()) {
      if (count < minTagPosts) {
        excluded.add(`/${lang}/tags/${tag}/`);
      }
    }
  }

  return excluded;
}

const excludedSitemapPaths = getExcludedSitemapPaths(2);

const contentDir = path.resolve('src/content').replace(/\\/g, '/');

export default defineConfig({
  site: env.SITE_URL || 'https://blog.farelghozali.dev',
  integrations: [
    sitemap({
      filter: (page) => {
        const { pathname } = new URL(page);
        if (excludedSitemapPaths.has(pathname)) return false;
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
