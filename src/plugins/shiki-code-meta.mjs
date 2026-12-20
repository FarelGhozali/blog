/**
 * Farel's Notes — Shiki Code Block Meta Transformer
 * Parses fenced code block metadata such as:
 *   ```ini title="/etc/systemd/system/timeout.conf"
 *   ```bash file="scripts/deploy.sh"
 *   ```yaml path="compose.yaml"
 * and exposes it as `data-title` on the rendered `<pre>` element for CopyCode.astro.
 */

const META_TITLE_REGEX = /\b(?:title|file|filename|path)=(?:"([^"]+)"|'([^']+)'|([^\s]+))/i;

export function shikiCodeMetaTransformer() {
  return {
    name: 'contour-shiki-code-meta',
    pre(node) {
      const rawMeta = this.options?.meta?.__raw;
      if (!rawMeta || typeof rawMeta !== 'string') return;
      const match = rawMeta.match(META_TITLE_REGEX);
      const title = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
      if (!title) return;
      node.properties = node.properties || {};
      node.properties['data-title'] = title;
    },
  };
}
