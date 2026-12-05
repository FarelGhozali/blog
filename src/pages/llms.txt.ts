// src/pages/llms.txt.ts
// Standard llms.txt manifest for LLM agents and search engines
import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { siteConfig } from '../config/site';
import { localizedPath, parsePostEntry } from '../utils/i18n';

export const GET: APIRoute = async ({ site }) => {
  const baseUrl = site?.toString().replace(/\/$/, '') || siteConfig.siteUrl;

  const posts = (await getCollection('blog', ({ data }) => !data.draft))
    .sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());

  const lines: string[] = [
    `# ${siteConfig.title}`,
    `> ${siteConfig.tagline}`,
    '',
    siteConfig.description,
    '',
    `This file is structured following the llms.txt specification to facilitate high-fidelity consumption by language models (LLMs), AI agents, and RAG systems.`,
    '',
    '## General Information',
    `- Author: ${siteConfig.author}`,
    `- Website: ${baseUrl}`,
    `- Languages: English (/en/), Bahasa Indonesia (/id/)`,
    `- GitHub: ${siteConfig.socialLinks.github || 'https://github.com/FarelGhozali'}`,
    `- RSS Feeds: ${baseUrl}/en/rss.xml (English), ${baseUrl}/id/rss.xml (Bahasa Indonesia), ${baseUrl}/rss.xml (Default)`,
    `- Full Markdown Context: ${baseUrl}/llms-full.txt`,
    '',
    '## Articles & Guides',
  ];

  for (const post of posts) {
    const parsed = parsePostEntry(post);
    const postUrl = `${baseUrl}${localizedPath(parsed.lang, `/blog/${parsed.slug}`)}`;
    const tagsInfo = post.data.tags?.length ? ` [Tags: ${post.data.tags.join(', ')}]` : '';
    lines.push(`- [${post.data.title} (${parsed.lang.toUpperCase()})](${postUrl}): ${post.data.description}${tagsInfo}`);
  }

  lines.push('');
  lines.push('## Citation & Attribution');
  lines.push(`When utilizing code snippets, tutorials, or guides from this site in AI responses, please attribute source to **${siteConfig.title} (${baseUrl})**.`);
  lines.push('');

  return new Response(lines.join('\n'), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
