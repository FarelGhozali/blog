# Farel's Notes

Bilingual (`en` / `id`) technical blog by Muhammad Farel Al Ghozali — covering systems architecture, Linux workflows, and local AI engineering. Built on **Astro 7** with the **Contour** visual system (warm off-white paper, hairline grid, Geist typography, Light/Dark modes, and Blue/Orange/Lime accents), synchronized with the `FG.` monogram branding from [farelghozali.dev](https://farelghozali.dev).

## Features

- **Bilingual routing (`en` / `id`)**: folder-based page bundles (`src/content/blog/<slug>/{en,id}.md`) with localized UI strings, hreflang alternates, canonical series pages (`/[lang]/series/`), About & Colophon (`/[lang]/about/`), and full-text per-language RSS feeds
- **Contour design system**: bundled Geist & Geist Mono WOFF2 fonts (zero Google Fonts requests), Light/Dark toggle, Blue/Orange/Lime accent switcher, user-toggleable Contour/Native cursor & scroll mode, and blueprint ruler reading progress
- **Technical authoring**: build-time pre-rendered Mermaid v13 SVGs (CSS-variable themed, zero client Mermaid JS) with interactive zoom/pan lightbox, page-scoped KaTeX math, GitHub/Obsidian callouts, wikilinks, responsive tables, and heading anchor links
- **Reader tooling**: on-demand per-language `⌘K` search modal, Table of Contents, Web Speech audio reader, QR code & share bar with GitHub edit/issue feedback links, on-demand PhotoSwipe image zoom, series navigation, and related posts
- **SEO & AI discovery**: complete Schema.org JSON-LD (`WebSite`, `Blog`, `CollectionPage`, `ProfilePage`, `BlogPosting`, `BreadcrumbList`, `FAQPage`), dynamic Satori + Resvg OG images (articles & series), thin-tag sitemap filtering, `robots.txt`, `llms.txt`, and `llms-full.txt`
- **Built-in QA & unit tests**: native Node.js unit tests (`node --test`) plus automated WCAG, DevSecOps security, Google Search SERP, and static site integrity audits enforced on both PR checks and deployment

## Quick Start

Requires **Node.js `>=22.12.0`**.

```sh
npm install
npm run dev       # http://localhost:4321
npm run check     # astro sync + TypeScript check
npm test          # unit tests (node --test)
npm run build     # static site in dist/
npm run preview   # preview dist/ locally
npm run qa        # check + tests + build + WCAG, security, Google SERP & integrity audits
```

## Project Structure

```text
public/
  fonts/          # Bundled Geist & Geist Mono WOFF2 + OFL license
  favicon.svg     # FG. monogram favicon (synchronized with portfolio)
  favicon.ico     # Multi-size favicon (16/32/48)
  favicon-*.png   # PNG favicons (48, 96)
  apple-touch-icon.png
  web-app-manifest-*.png
  site.webmanifest
  _headers        # Cloudflare Pages / Netlify caching & CSP security headers
  robots.txt
scripts/
  audit-wcag.mjs
  audit-security.mjs
  audit-google-search.mjs
  audit-integrity.mjs
  parse-lighthouse.mjs
  sign-native-bindings.js
src/
  components/     # Header, Footer, TOC, SearchModal, Mermaid, AudioPlayer, etc.
  config/site.ts  # Site metadata, URLs, theme defaults, and feature flags
  content/blog/   # Folder-based bilingual Markdown articles
  layouts/        # BaseLayout.astro
  pages/          # Localized routes (home, blog, series, tags, about, RSS, search, OG PNGs, llms.txt)
  plugins/        # Rehype plugins (callouts, KaTeX, build-time Mermaid, wikilinks, tables)
  scripts/        # Lazy-loaded client modules (grid-overlay.ts)
  styles/         # global.css & lazy grid-overlay.css
  utils/          # i18n, og, markdown, rss, series, qrcode, speechReader, techIcons, url
tests/
  *.test.ts       # Native Node.js unit tests for core utilities
```

## Branding & Configuration

- Primary site configuration lives in `src/config/site.ts` (`siteUrl`, `portfolioUrl`, `repoUrl`, feature flags, optional comments/socials, theme defaults).
- Brand mark (`FG.` SVG monogram with cobalt accent dot) is shared across `src/components/Header.astro`, `public/favicon.svg` (plus generated PNG/ICO assets), and `src/utils/og.ts`.
- Web app manifest colors match the Contour palette: `theme_color: "#0e0e0d"`, `background_color: "#f4f4f0"`.

## Deployment & Security Headers

- Build command: `npm run build`
- Output directory: `dist`
- Deployed to GitHub Pages (`blog.farelghozali.dev`) via `.github/workflows/deploy.yml` and `public/CNAME` (gated by `npm run check`, `npm test`, and all QA audits before upload).
- **Security Headers note**: GitHub Pages ignores `public/_headers` (which is enforced natively by Cloudflare Pages / Netlify). When hosting on GitHub Pages behind Cloudflare DNS proxy, mirror the security headers defined in `public/_headers` using Cloudflare **Response Header Transform Rules** (or deploy directly to Cloudflare Pages).

## License

MIT © Muhammad Farel Al Ghozali. Visual DNA adapted from Contour (MIT © Formgong). Bundled fonts Geist & Geist Mono are licensed under SIL Open Font License 1.1 (`public/fonts/OFL-Geist.txt`).
