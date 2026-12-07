# Farel's Notes

> Technical notes on systems architecture, Linux workflows, and local AI engineering.

[Live Site](https://blog.farelghozali.dev) • [GitHub](https://github.com/FarelGhozali) • [License (MIT)](LICENSE)

Personal technical blog and engineering knowledge base by **[Muhammad Farel Al Ghozali](https://github.com/FarelGhozali)**, published at **[blog.farelghozali.dev](https://blog.farelghozali.dev)**.

This repository houses practical experiments, debugging logs, infrastructure notes, and guides across Linux administration, Model Context Protocol (MCP) tooling, local LLM workflows, and systems programming.

---

## Architecture & Key Features

- **Pure Static Site Generation (SSG):** Built with [Astro 7](https://astro.build) and TypeScript for fast delivery and zero runtime server overhead.
- **Bilingual Publishing (`en` & `id`):** Folder-based article localization (`src/content/blog/<slug>/{en,id}.md`) with automatic fallback handling, localized RSS feeds (`/en/rss.xml`, `/id/rss.xml`), and filtered sitemaps.
- **Obsidian-First Workflow:** `src/content/` operates directly as an Obsidian vault with custom Rehype plugins for Obsidian callouts, wikilinks, Mermaid diagrams, KaTeX math, and heading anchor links.
- **Dynamic Open Graph & LLM Endpoints:** Build-time OG image generation using Satori and `@resvg/resvg-js`, alongside `/llms.txt` and `/llms-full.txt` routes for structured AI/LLM indexing.
- **Reader Controls:** Four calibrated color themes (`cream` default, `white`, `slate`, `midnight`), client-side search (`Ctrl/Cmd + K`), sticky table of contents, series navigation, Web Speech audio reader, and PhotoSwipe image zoom.
- **Automated Quality Audits:** Built-in checks for TypeScript/Astro diagnostics, WCAG 2.1/2.2 AA accessibility, Google Search structured metadata, and static security scanning.

---

## Project Structure

```text
blog/
├── .github/workflows/
│   ├── astro-checks.yml       # CI typecheck and build verification
│   └── deploy.yml             # Automated build and deployment to GitHub Pages
├── scripts/
│   ├── audit-google-search.mjs
│   ├── audit-security.mjs
│   └── audit-wcag.mjs
├── src/
│   ├── components/            # UI components (Header, Footer, TOC, SearchModal, etc.)
│   ├── config/
│   │   └── site.ts            # Site metadata, navigation, social links, and feature flags
│   ├── content/
│   │   ├── .obsidian/         # Vault configuration and editor plugins
│   │   └── blog/              # Bilingual Markdown articles (<slug>/en.md, <slug>/id.md)
│   ├── layouts/               # BaseLayout and PostLayout
│   ├── pages/                 # Root, localized [lang] routes, RSS, OG images, and llms.txt
│   ├── plugins/               # Custom Rehype plugins (callouts, mermaid, katex, wikilinks)
│   ├── styles/                # Design tokens and theme palettes
│   └── utils/                 # i18n routing, OG rendering, speech reader, and helpers
├── astro.config.mjs
├── package.json
└── tsconfig.json
```

---

## Authoring Content

Articles live under `src/content/blog/<slug>/` with separate files per language (`en.md` and `id.md`):

```markdown
---
title: "Article Title"
description: "Concise summary for article cards, SEO metadata, and OG image generation."
pubDate: 2026-12-01
tags: ["linux", "mcp", "systems"]
---

Article content in Markdown...
```

---

## Local Development

Requires **Node.js >= 22.12.0**.

```bash
git clone https://github.com/FarelGhozali/blog.git
cd blog
npm install
npm run dev
```

The development server runs at `http://localhost:4321`.

> [!NOTE]
> `npm install` configures a Husky pre-commit hook that executes `npm run check`.

### Environment Variables

Copy `.env.example` to `.env` if you need to override the production site URL locally:

```bash
cp .env.example .env
```

- `SITE_URL` — Canonical base URL used for sitemaps, RSS feeds, canonical tags, and `llms.txt` (defaults to `https://blog.farelghozali.dev`).

### Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start local Astro development server at `http://localhost:4321` |
| `npm run check` | Run Astro and TypeScript diagnostics |
| `npm run build` | Build static production output into `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm run qa` | Run full verification (`check`, `build`, `audit:wcag`, `audit:security`, `audit:google`) |
| `npm run audit:wcag` | Audit generated HTML for WCAG 2.1/2.2 AA accessibility and semantics |
| `npm run audit:security` | Scan project files and build output for exposed secrets or security issues |
| `npm run audit:google` | Validate structured data, SERP snippets, and discovery endpoints |

---

## Deployment

Pushes to the `main` branch automatically trigger [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml), which runs `npm run check`, builds the static site with `SITE_URL=https://blog.farelghozali.dev`, and deploys `dist/` to GitHub Pages.

---

## Credits & License

- **Theme Foundation:** Based on [Minrock](https://github.com/rnt-rez/minrock), created by [Renato Rezende](https://github.com/rnt-rez).
- **Software License:** The theme and codebase are licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 Renato Rezende`, with modifications by Muhammad Farel Al Ghozali). See [`LICENSE`](LICENSE) for full terms.
- **Blog Content:** Articles and notes under `src/content/blog/` are authored by Muhammad Farel Al Ghozali.
