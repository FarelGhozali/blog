/**
 * Farel's Notes — Native Heading Anchor Links Plugin for Sätteri (Astro 7)
 * Appends an accessible hover-revealed `#` anchor link to every H2 and H3
 * that has an `id` attribute so readers can copy direct section URLs.
 */

export function rehypeHeadingAnchors() {
  return {
    name: 'rehype-heading-anchors',
    element: {
      filter: ['h2', 'h3'],
      visit(node, ctx) {
        const id = node.properties?.id;
        if (!id || typeof id !== 'string') return;

        const alreadyHasAnchor = node.children?.some(
          (child) =>
            child.type === 'element' &&
            Array.isArray(child.properties?.className) &&
            child.properties.className.includes('heading-anchor')
        );
        if (alreadyHasAnchor) return;

        const headingText = ctx.textContent(node).trim();
        const ariaLabel = headingText
          ? `Copy link to section: ${headingText}`
          : 'Copy link to section';

        node.children = node.children || [];
        node.children.push({
          type: 'element',
          tagName: 'a',
          properties: {
            href: `#${id}`,
            className: ['heading-anchor'],
            ariaLabel,
            'data-heading-anchor': '',
          },
          children: [
            {
              type: 'element',
              tagName: 'span',
              properties: { ariaHidden: 'true' },
              children: [{ type: 'text', value: '#' }],
            },
          ],
        });
      },
    },
  };
}
