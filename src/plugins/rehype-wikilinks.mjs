/**
 * Farel's Notes — Native Obsidian Wikilinks Plugin for Sätteri (Astro 7)
 * Converts `[[slug]]`, `[[slug|Alias]]`, `[[slug#section]]`, and `[[slug#section|Alias]]`
 * inside prose elements into localized `<a class="wikilink">` internal links.
 */

const PROSE_TAGS = ['p', 'li', 'blockquote', 'td', 'th', 'dd', 'dt'];
const PROSE_TAG_SET = new Set(PROSE_TAGS);
const SKIP_TAGS = new Set(['code', 'pre', 'a', 'script', 'style']);
const WIKILINK_REGEX = /\[\[([^\]|#]+?)(?:#([^\]|]+?))?(?:\|([^\]]+?))?\]\]/g;

function inferLangFromContext(ctx) {
  const rawPath =
    ctx?.file?.path ??
    ctx?.vfile?.path ??
    ctx?.fileURL?.pathname ??
    (typeof ctx?.fileURL === 'string' ? ctx.fileURL : undefined) ??
    '';

  if (typeof rawPath === 'string' && rawPath) {
    const normalized = rawPath.replace(/\\/g, '/');
    const match = normalized.match(/(?:^|\/)(en|id)\.(?:md|mdx)$/i);
    if (match) {
      return match[1].toLowerCase();
    }
  }

  const fmLang = ctx?.data?.astro?.frontmatter?.lang;
  if (fmLang === 'en' || fmLang === 'id') {
    return fmLang;
  }

  return null;
}

function slugifySection(rawSection) {
  return rawSection
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

function buildWikilinkNode(rawSlug, rawSection, rawAlias, lang) {
  const cleanSlug = rawSlug
    .trim()
    .replace(/^\.?\//, '')
    .replace(/\.(?:md|mdx)$/i, '');

  const section = rawSection?.trim();
  const hash = section ? `#${slugifySection(section)}` : '';
  const href = lang ? `/${lang}/blog/${cleanSlug}${hash}` : `/blog/${cleanSlug}${hash}`;
  const label =
    rawAlias?.trim() || (section ? `${cleanSlug} > ${section}` : cleanSlug);

  return {
    type: 'element',
    tagName: 'a',
    properties: {
      href,
      className: ['wikilink'],
    },
    children: [{ type: 'text', value: label }],
  };
}

function splitTextWithWikilinks(value, lang) {
  WIKILINK_REGEX.lastIndex = 0;
  let match;
  let lastIndex = 0;
  const nodes = [];

  while ((match = WIKILINK_REGEX.exec(value)) !== null) {
    const [fullMatch, rawSlug, rawSection, rawAlias] = match;
    const cleanSlug = rawSlug.trim();
    if (!cleanSlug || /^(?:[a-z]+:|\/\/)/i.test(cleanSlug) || cleanSlug.includes('..')) {
      continue;
    }

    if (match.index > lastIndex) {
      nodes.push({ type: 'text', value: value.slice(lastIndex, match.index) });
    }

    nodes.push(buildWikilinkNode(cleanSlug, rawSection, rawAlias, lang));
    lastIndex = match.index + fullMatch.length;
  }

  if (nodes.length === 0) return null;

  if (lastIndex < value.length) {
    nodes.push({ type: 'text', value: value.slice(lastIndex) });
  }

  return nodes;
}

function transformChildren(children, lang) {
  if (!Array.isArray(children) || children.length === 0) {
    return { children, changed: false };
  }

  let changed = false;
  const nextChildren = [];

  for (const child of children) {
    if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('[[')) {
      const replaced = splitTextWithWikilinks(child.value, lang);
      if (replaced) {
        nextChildren.push(...replaced);
        changed = true;
        continue;
      }
    }

    if (
      child.type === 'element' &&
      !SKIP_TAGS.has(child.tagName) &&
      !PROSE_TAG_SET.has(child.tagName) &&
      Array.isArray(child.children)
    ) {
      const nested = transformChildren(child.children, lang);
      if (nested.changed) {
        nextChildren.push({
          type: 'element',
          tagName: child.tagName,
          properties: child.properties ?? {},
          children: nested.children,
        });
        changed = true;
        continue;
      }
    }

    nextChildren.push(child);
  }

  return { children: nextChildren, changed };
}

function hasSkippedAncestor(node, ctx) {
  let current = ctx.parent(node);
  while (current) {
    if (current.type === 'element' && SKIP_TAGS.has(current.tagName)) {
      return true;
    }
    current = ctx.parent(current);
  }
  return false;
}

export function rehypeWikilinks() {
  return {
    name: 'rehype-wikilinks',
    element: {
      filter: PROSE_TAGS,
      visit(node, ctx) {
        if (!Array.isArray(node.children) || node.children.length === 0) return;
        if (hasSkippedAncestor(node, ctx)) return;

        const lang = inferLangFromContext(ctx);
        const { children, changed } = transformChildren(node.children, lang);
        if (changed) {
          ctx.setProperty(node, 'children', children);
        }
      },
    },
  };
}
