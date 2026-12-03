import type { APIRoute } from 'astro';
import { siteConfig } from '../config/site';
import { generateOgImagePng } from '../utils/og';

export const GET: APIRoute = async () => {
  const png = await generateOgImagePng({
    title: siteConfig.title,
    description: siteConfig.tagline,
    tags: ['astro', 'obsidian', 'technical-writing'],
  });

  return new Response(new Uint8Array(png), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
    },
  });
};
