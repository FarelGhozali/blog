/**
 * Farel's Notes — Native KaTeX Math Plugin for Sätteri (Astro 7)
 * Renders inline ($...$) and display ($$...$$) math nodes produced by Sätteri's
 * built-in math parser into static KaTeX HTML + MathML at build time.
 */

import katex from 'katex';
import { htmlToHast } from 'satteri';

function hasClass(node, targetClass) {
  const classNames = Array.isArray(node.properties?.className)
    ? node.properties.className
    : [];
  return classNames.includes(targetClass);
}

export function rehypeKatex(options = {}) {
  const katexOptions = {
    throwOnError: false,
    output: 'htmlAndMathml',
    ...options,
  };

  function renderDisplay(latex) {
    const rendered = katex.renderToString(latex, {
      ...katexOptions,
      displayMode: true,
    });
    const tree = htmlToHast(
      `<div class="katex-display-wrapper">${rendered}</div>`,
      { fragment: true }
    );
    return 'children' in tree ? tree.children?.[0] : undefined;
  }

  return {
    name: 'rehype-katex',
    element: {
      filter: ['p', 'pre', 'code'],
      visit(node, ctx) {
        if (node.tagName === 'p') {
          const meaningful = (node.children ?? []).filter(
            (c) => !(c.type === 'text' && !c.value.trim())
          );
          if (meaningful.length !== 1) return;
          const sole = meaningful[0];
          if (sole.type !== 'element' || sole.tagName !== 'code' || !hasClass(sole, 'math-inline')) {
            return;
          }
          const latex = ctx.textContent(sole).trim();
          if (!latex) return;
          const wrapper = renderDisplay(latex);
          if (wrapper) ctx.replaceNode(node, wrapper);
          return;
        }

        if (node.tagName === 'pre') {
          const codeChild = node.children?.find(
            (c) => c.type === 'element' && c.tagName === 'code'
          );
          if (!codeChild || !hasClass(codeChild, 'math-display')) return;

          const latex = ctx.textContent(codeChild).trim();
          if (!latex) return;

          const wrapper = renderDisplay(latex);
          if (wrapper) ctx.replaceNode(node, wrapper);
          return;
        }

        if (node.tagName === 'code') {
          if (!hasClass(node, 'math-inline')) return;

          const latex = ctx.textContent(node).trim();
          if (!latex) return;

          const rendered = katex.renderToString(latex, {
            ...katexOptions,
            displayMode: false,
          });
          const tree = htmlToHast(rendered, { fragment: true });
          if ('children' in tree && tree.children?.[0]) {
            ctx.replaceNode(node, tree.children[0]);
          }
        }
      },
    },
  };
}
