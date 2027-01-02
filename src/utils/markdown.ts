/**
 * Strips Markdown and HTML formatting syntax while preserving prose,
 * headings, list text, inline code, and fenced code block contents
 * for lightweight static full-text search indexing.
 */
export function stripMarkdown(markdown: string): string {
  if (!markdown) return '';

  return (
    markdown
      // Remove YAML frontmatter if present
      .replace(/^---[\s\S]*?---\r?\n?/, '')
      // Remove fenced code block delimiters while keeping the code content
      .replace(/^```[^\n]*\r?\n?/gm, '')
      .replace(/^~~~[^\n]*\r?\n?/gm, '')
      // Convert Markdown images ![alt](url) -> alt
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      // Convert Markdown links [text](url) -> text
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // Convert Obsidian wikilinks [[target|alias]] -> alias and [[target]] -> target
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      // Strip HTML tags
      .replace(/<[^>]+>/g, ' ')
      // Strip Obsidian callout markers > [!TYPE]
      .replace(/^>\s*\[![a-zA-Z]+\][+-]?\s*/gm, '')
      // Strip blockquote markers
      .replace(/^>+\s?/gm, '')
      // Strip ATX heading markers
      .replace(/^#{1,6}\s+/gm, '')
      // Strip horizontal rules
      .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ')
      // Strip table alignment separator rows (e.g., | :--- | --- |)
      .replace(/^\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/gm, ' ')
      // Replace table pipe delimiters with spaces
      .replace(/\|/g, ' ')
      // Strip unordered/ordered list bullets and task checkboxes
      .replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/gm, '')
      // Strip inline code backticks while preserving code content
      .replace(/`([^`]+)`/g, '$1')
      // Strip bold, italic, and strikethrough markers
      .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
      .replace(/(\*|_)(.*?)\1/g, '$2')
      // Strip display and inline math delimiters
      .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
      .replace(/\$([^\n$]+?)\$/g, '$1')
      // Decode common HTML entities
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/&nbsp;/g, ' ')
      // Collapse all whitespace into single spaces
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Detects whether Markdown content contains inline (`$...$`) or display (`$$...$$`)
 * LaTeX math outside of fenced and inline code blocks.
 */
export function hasLatexMath(markdown?: string): boolean {
  if (!markdown || !markdown.includes('$')) return false;
  const cleaned = markdown
    .replace(/^---[\s\S]*?---\r?\n?/, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]+`/g, '');
  if (/\$\$[\s\S]+?\$\$/.test(cleaned)) return true;
  return /(?<!\\)\$(?!\s)(?:[^$\n\\]|\\.)+?(?<!\s)\$(?!\d)/.test(cleaned);
}

/** Detects whether Markdown content contains fenced ```mermaid diagram blocks. */
export function hasMermaidBlocks(markdown?: string): boolean {
  if (!markdown) return false;
  return /(?:^|\n)```mermaid\b/i.test(markdown);
}

/**
 * Prepares pre-rendered Sätteri HTML for RSS `<content:encoded>`:
 * - Strips interactive toolbar buttons, heading anchor `#` links, and scripts
 * - Converts root-relative `href`/`src` URLs to absolute URLs
 * - Escapes `]]>` sequences so XML CDATA blocks stay strictly well-formed
 */
export function prepareRssContentHtml(
  rawHtml: string | undefined,
  siteOrigin: string
): string | undefined {
  if (!rawHtml) return undefined;
  const origin = siteOrigin.replace(/\/+$/, '');

  return rawHtml
    .replace(/<div class="mermaid-toolbar">[\s\S]*?<\/div>/gi, '')
    .replace(/<a\b[^>]*class="[^"]*\bheading-anchor\b[^"]*"[^>]*>[\s\S]*?<\/a>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(
      /\b(href|src)="(\/(?!\/)[^"]*)"/gi,
      (_, attr: string, relPath: string) => `${attr}="${origin}${relPath}"`
    )
    .replace(/\]\]>/g, ']]]]><![CDATA[>')
    .trim();
}
