// src/utils/url.ts
// Helper to prefix internal root-relative paths with Astro's configured BASE_URL
export function withBase(path: string): string {
  const rawBase =
    (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL || '/';
  if (!path) return rawBase;
  if (/^(?:https?:)?\/\/|^mailto:|^tel:|^#|^data:/.test(path)) {
    return path;
  }
  const base = rawBase.replace(/\/$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${cleanPath}` || '/';
}
