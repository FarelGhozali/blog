# Farel's Notes — Obsidian Vault Quickstart Guide

Local content authoring guide for **Farel's Notes** (Astro 7 + Sätteri). Open `src/content` in **Obsidian** to draft and manage bilingual Markdown posts directly alongside your repository.

---

## Instant Writing Workflow

When you open `src/content` as a vault in Obsidian:
- **New Article**: Create a folder inside `src/content/blog/<slug>/` with `en.md` and/or `id.md`.
- **Pasting Images**: Press `Ctrl + V` inside any note. Screenshots and diagrams can be saved directly beside your post in the same folder.
- **Publishing**: Commit and push your changes via Git (or your Git client/Obsidian Git plugin) to trigger deployment.

---

## The Bilingual Page Bundle Architecture

This site uses a **folder-based (Page Bundle)** structure with per-language Markdown files:

```text
src/content/blog/
└── my-awesome-post/
    ├── id.md              # Indonesian article content & frontmatter
    ├── en.md              # English article content & frontmatter
    ├── architecture.png   # Local asset pasted beside the post
    └── benchmark.svg      # Vector diagrams
```

### Why this works well:
1. **Self-Contained**: Moving or deleting a post folder moves all co-located media with it (zero orphaned images).
2. **Native Preview**: Relative image links like `![Architecture](architecture.png)` work inside Obsidian and Astro builds.
3. **Localized Routes**: Astro generates `/en/blog/<slug>/` and `/id/blog/<slug>/` automatically. When a post sets a custom `slug` in frontmatter, legacy folder/cross-language alias redirects are handled in `astro.config.mjs`.

---

## Vault CMS Wizard Mapping (If Starting From Scratch)

If you run the **Vault CMS Setup Wizard** (`Ctrl / Cmd + P` → `Vault CMS: Open Wizard`), use these settings for this repository:

| Wizard Field | Recommended Value | Note |
| :--- | :--- | :--- |
| **Welcome / Preset** | `Get started` (Do not apply theme presets) | Preserves the Contour visual design |
| **Project Root** | `../..` | Auto-detected relative to `src/content` |
| **Config File** | `../../astro.config.mjs` | Astro configuration file |
| **Content Type Name** | `Blog` | Primary collection name |
| **Folder** | `blog` | Directory inside `src/content/` |
| **File Organization** | `folder` (*Folder-based*) | Creates `blog/<slug>/` bundles (`id.md` / `en.md`) |
| **Index File Name** | `en` (or `id`) | Language-specific Markdown filename (rename per locale) |
| **Link Base Path** | `/en/blog/` or `/id/blog/` | Localized route prefix on the site |
| **Title Property** | `title` | Article headline |
| **Date Property** | `pubDate` | Format: `YYYY-MM-DD` |
| **Description Property** | `description` | SEO & social sharing summary |
| **Tags Property** | `tags` | Array of topic tags (no `/`, `\`, `?`, `#`, `%`) |
| **Draft Property** | `draft` | Logic: `true-draft` (`true` hides from production) |
| **Attachment Handling** | `Same folder as current file` | Ensures `Ctrl+V` pastes into the post folder |

---

## Pro-Tips & Frontmatter Schema

1. **Obsidian Attachment Setting**:
   - Go to **Settings** (`Ctrl + ,`) → **Files and links** → **Default location for new attachments**.
   - Set it to **"Same folder as current file"** (or subfolder `./`).
2. **Frontmatter Template** (matches `src/content.config.ts`):
   ```markdown
   ---
   title: "Your Article Title"
   description: "A concise summary for readers and search engines."
   pubDate: 2026-12-18
   # updatedDate: 2026-12-19
   lang: "en" # "en" | "id"
   # slug: "optional-custom-kebab-case-slug"
   tags: ["engineering", "linux"]
   draft: false
   # audio: true
   # series: "Optional Series Name"
   # seriesGroup: "Optional Sub-Track"
   # seriesOrder: 1
   ---
   ```
3. **Updating Community Plugins**:
   - Keep plugins up to date via **Settings** (`Ctrl + ,`) → **Community plugins** → **Check for updates** → **Update all**.

---

## References

- **Repository Overview**: See `../../README.md` for build, branding, and QA commands (`npm run qa`).
- **Vault CMS Official Website**: [vaultcms.org](https://vaultcms.org/)
- **David Kimball's Walkthrough Video**: [YouTube (55s setup demo)](https://www.youtube.com/watch?v=MnXoikTajfI&t=55s)
