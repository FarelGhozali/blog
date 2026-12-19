# Farel's Notes

Bilingual (`en` / `id`) technical blog by Muhammad Farel Al Ghozali — covering systems architecture, Linux workflows, and local AI engineering. Built on **Astro 7** with the **Contour** visual system (warm off-white paper, hairline grid, Geist typography, Light/Dark modes, and Blue/Orange/Lime accents), synchronized with the `FG.` monogram branding from [farelghozali.dev](https://farelghozali.dev).

## Features

- **Bilingual routing (`en` / `id`)**: folder-based page bundles (`src/content/blog/<slug>/{en,id}.md`) with localized UI strings, hreflang alternates, and per-language RSS feeds
- **Contour design system**: bundled Geist & Geist Mono WOFF2 fonts (zero Google Fonts requests), Light/Dark toggle, Blue/Orange/Lime accent switcher, and blueprint ruler reading progress
- **Technical authoring**: KaTeX math, client-side Mermaid diagrams, GitHub/Obsidian callouts, wikilinks, responsive tables, and heading anchor links
- **Reader tooling**: `⌘K` search modal, Table of Contents, Web Speech audio reader, QR code & share bar, PhotoSwipe image zoom, series navigation, and related posts
- **SEO & social**: dynamic Satori + Resvg OG image generation with the `FG.` monogram, sitemap, `robots.txt`, `llms.txt`, and `llms-full.txt`
- **Built-in QA**: automated WCAG, security headers/source, and Google Search indexability audits

## Quick Start

Requires **Node.js `>=22.12.0`**.

```sh
npm install
npm run dev       # http://localhost:4321
npm run check     # astro sync + TypeScript check
npm run build     # static site in dist/
npm run preview   # preview dist/ locally
npm run qa        # check + build + WCAG, security, and Google Search audits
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
  _headers        # Cloudflare Pages caching & security headers
  robots.txt
  scatterleaf.js
scripts/
  audit-wcag.mjs
  audit-security.mjs
  audit-google-search.mjs
  parse-lighthouse.mjs
  sign-native-bindings.js
src/
  components/     # Header, Footer, TOC, SearchModal, Mermaid, AudioPlayer, etc.
  config/site.ts  # Site metadata, URLs, theme defaults, and feature flags
  content/blog/   # Folder-based bilingual Markdown articles
  layouts/        # BaseLayout.astro
  pages/          # Localized routes, tag archives, RSS, llms.txt, OG PNG routes
  plugins/        # Rehype plugins (callouts, KaTeX, Mermaid, wikilinks, tables)
  styles/         # global.css (Contour visual DNA tokens & reading typography)
  utils/          # i18n, og, markdown, qrcode, speechReader, techIcons, url
```

## Branding & Configuration

- Primary site configuration lives in `src/config/site.ts` (`siteUrl`, `portfolioUrl`, feature flags, default theme/accent).
- Brand mark (`FG.` SVG monogram with cobalt accent dot) is shared across `src/components/Header.astro`, `public/favicon.svg` (plus generated PNG/ICO assets), and `src/utils/og.ts`.
- Web app manifest colors match the Contour palette: `theme_color: "#0e0e0d"`, `background_color: "#f4f4f0"`.

## Deployment

- Build command: `npm run build`
- Output directory: `dist`
- Deployed to GitHub Pages (`blog.farelghozali.dev`) via `.github/workflows/deploy.yml` and `public/CNAME` (also works on Cloudflare Pages, Netlify, Vercel, or any static host).

## License

MIT © Muhammad Farel Al Ghozali. Visual DNA adapted from Contour (MIT © Formgong). Bundled fonts Geist & Geist Mono are licensed under SIL Open Font License 1.1 (`public/fonts/OFL-Geist.txt`).
