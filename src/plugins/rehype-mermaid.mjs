/**
 * Farel's Notes — Build-Time Mermaid SVG Plugin for Sätteri (Astro 7)
 * Pre-renders fenced ```mermaid blocks into static SVGs at build time using Mermaid v13.
 * Theme & accent colors (Light/Dark + Blue/Orange/Lime) are driven purely by `--mermaid-*`
 * CSS custom properties in global.css, eliminating client-side Mermaid JS and CLS.
 */

import mermaid from 'mermaid';
import { htmlToHast } from 'satteri';

const PRELOAD_TYPES = [
  'flowchart',
  'sequence',
  'state',
  'class',
  'er',
  'gantt',
  'mindmap',
  'timeline',
  'architecture',
  'gitGraph',
];

await mermaid.preload({ types: PRELOAD_TYPES, themes: ['base'] });

mermaid.initialize({
  startOnLoad: false,
  securityLevel: 'strict',
  theme: 'base',
  themeVariables: {
    useGradient: false,
    dropShadow: 'none',
    nodeShadow: false,
    fontFamily: '"Geist", ui-sans-serif, system-ui, sans-serif',
    fontSize: '14px',
  },
});

let diagramCounter = 0;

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
    if (match) return match[1].toLowerCase();
  }

  const fmLang = ctx?.data?.astro?.frontmatter?.lang;
  return fmLang === 'id' || fmLang === 'en' ? fmLang : 'en';
}

function detectDiagramType(source) {
  const firstLine =
    source
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith('%%')) || '';
  const token = firstLine.split(/[\s{(:]/)[0]?.toLowerCase() || '';
  if (token === 'flowchart' || token === 'graph') return 'FLOWCHART';
  if (token === 'sequencediagram') return 'SEQUENCE';
  if (token === 'classdiagram') return 'CLASS DIAGRAM';
  if (token === 'statediagram' || token === 'statediagram-v2') return 'STATE DIAGRAM';
  if (token === 'erdiagram') return 'ER DIAGRAM';
  if (token === 'gantt') return 'GANTT';
  if (token === 'architecture-beta') return 'ARCHITECTURE';
  if (token === 'mindmap') return 'MINDMAP';
  if (token === 'timeline') return 'TIMELINE';
  return 'DIAGRAM';
}

/**
 * Scope root SVG ID and any referenced IDs (`url(#...)`, `href="#..."`, `aria-*`),
 * while stripping unreferenced internal duplicate IDs emitted by Mermaid v13
 * so every HTML document remains 100% compliant with WCAG 4.1.1 unique IDs.
 */
function sanitizeSvgIds(svg, rootId) {
  const refs = new Set();
  for (const m of svg.matchAll(/(?:url\(#|href="#|aria-labelledby="|aria-describedby=")([^")\s]+)/g)) {
    refs.add(m[1]);
  }

  const idMap = new Map();
  let refIdx = 0;
  let isFirstId = true;

  let cleaned = svg.replace(/\s*\bid="([^"]+)"/g, (full, rawId) => {
    if (isFirstId) {
      isFirstId = false;
      idMap.set(rawId, rootId);
      return ` id="${rootId}"`;
    }
    if (refs.has(rawId)) {
      if (!idMap.has(rawId)) {
        refIdx += 1;
        idMap.set(rawId, `${rootId}-r${refIdx}`);
      }
      return ` id="${idMap.get(rawId)}"`;
    }
    return '';
  });

  if (refs.size > 0) {
    cleaned = cleaned.replace(
      /(url\(#|href="#|aria-labelledby="|aria-describedby=")([^")\s]+)/g,
      (full, attr, rawId) => {
        const mapped = idMap.get(rawId);
        return mapped ? `${attr}${mapped}` : full;
      }
    );
  }

  return cleaned;
}

const EXPAND_ICON_HTML =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>';

export function rehypeMermaid() {
  return {
    name: 'rehype-mermaid',
    element: {
      filter: ['pre'],
      visit(node, ctx) {
        const codeChild = node.children?.find(
          (c) => c.type === 'element' && c.tagName === 'code'
        );
        if (!codeChild) return;

        const classNames = Array.isArray(codeChild.properties?.className)
          ? codeChild.properties.className
          : [];
        const isMermaid =
          node.properties?.dataLanguage === 'mermaid' ||
          node.properties?.['data-language'] === 'mermaid' ||
          classNames.includes('language-mermaid');

        if (!isMermaid) return;

        const rawDiagram = ctx.textContent(codeChild).trim();
        if (!rawDiagram) return;

        const diagramType = detectDiagramType(rawDiagram);
        const lang = inferLangFromContext(ctx);
        const isId = lang === 'id';
        const expandLabel = isId ? 'Perbesar' : 'Expand';
        const expandAria = isId
          ? 'Perbesar diagram untuk zoom dan geser'
          : 'Expand diagram for zoom and pan';

        try {
          diagramCounter += 1;
          const rootId = `contour-mermaid-${diagramCounter}`;
          const { svg } = mermaid.renderSync(rawDiagram, { id: rootId });
          const safeSvg = sanitizeSvgIds(svg, rootId);

          const wrapperHtml =
            `<div class="mermaid-wrapper" data-mermaid-type="${diagramType}">` +
            `<div class="mermaid-toolbar">` +
            `<span class="mermaid-type-badge">${diagramType}</span>` +
            `<button type="button" class="mermaid-expand-btn" aria-label="${expandAria}" title="${expandAria}">${EXPAND_ICON_HTML}<span>${expandLabel}</span></button>` +
            `</div>` +
            `<div class="mermaid" data-rendered="true">${safeSvg}</div>` +
            `</div>`;

          const tree = htmlToHast(wrapperHtml, { fragment: true });
          if ('children' in tree && tree.children?.[0]) {
            ctx.replaceNode(node, tree.children[0]);
            return;
          }
        } catch (err) {
          console.warn(`[rehype-mermaid] Build-time render failed (${diagramType}):`, err?.message ?? err);
        }

        // Graceful fallback: keep readable source inside wrapper if a diagram fails to compile
        ctx.replaceNode(node, {
          type: 'element',
          tagName: 'div',
          properties: {
            className: ['mermaid-wrapper'],
            'data-mermaid-type': diagramType,
          },
          children: [
            {
              type: 'element',
              tagName: 'div',
              properties: {
                className: ['mermaid'],
              },
              children: [{ type: 'text', value: rawDiagram }],
            },
          ],
        });
      },
    },
  };
}
