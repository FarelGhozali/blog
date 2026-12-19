/**
 * Farel's Notes — Native Mermaid Diagram Plugin for Sätteri (Astro 7)
 * Converts fenced ```mermaid code blocks into semantic `<div class="mermaid-wrapper"><div class="mermaid">`
 * containers ready for client-side SVG rendering without triggering CopyCode overlays.
 */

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

        ctx.replaceNode(node, {
          type: 'element',
          tagName: 'div',
          properties: {
            className: ['mermaid-wrapper'],
          },
          children: [
            {
              type: 'element',
              tagName: 'div',
              properties: {
                className: ['mermaid'],
                'data-mermaid-source': rawDiagram,
              },
              children: [{ type: 'text', value: rawDiagram }],
            },
          ],
        });
      },
    },
  };
}
