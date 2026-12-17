// src/utils/url.ts
// Helper to prefix internal root-relative paths with Astro's configured BASE_URL
export function withBase(path: string): string {
  if (!path) return import.meta.env.BASE_URL || '/';
  if (/^(?:https?:)?\/\/|^mailto:|^tel:|^#|^data:/.test(path)) {
    return path;
  }
  const base = (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${cleanPath}` || '/';
}
