/**
 * Farel's Notes — Responsive Table Wrapper Plugin for Sätteri (Astro 7)
 * Wraps Markdown <table> nodes in `<div class="table-wrapper">` so wide tables
 * stay contained inside the article column instead of colliding with the TOC sidebar.
 */

const wrappedTables = new WeakSet();

export function rehypeTables() {
  return {
    name: 'rehype-tables',
    element: {
      filter: ['table'],
      visit(node, ctx) {
        if (wrappedTables.has(node)) return;

        const parent = ctx.parent?.(node);
        const parentClasses = Array.isArray(parent?.properties?.className)
          ? parent.properties.className
          : [];
        if (
          parent?.type === 'element' &&
          parent.tagName === 'div' &&
          parentClasses.includes('table-wrapper')
        ) {
          return;
        }

        wrappedTables.add(node);
        ctx.replaceNode(node, {
          type: 'element',
          tagName: 'div',
          properties: {
            className: ['table-frame'],
          },
          children: [
            {
              type: 'element',
              tagName: 'div',
              properties: {
                className: ['table-wrapper'],
              },
              children: [node],
            },
          ],
        });
      },
    },
  };
}
