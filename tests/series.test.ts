import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CollectionEntry } from 'astro:content';
import {
  getReadingTime,
  groupPostsBySeries,
  groupSeriesParts,
  slugifySeries,
  type LocalizedPost,
} from '../src/utils/series';

function makeLocalizedPost(opts: {
  slug: string;
  pubDate: string;
  series?: string;
  seriesGroup?: string;
  seriesOrder?: number;
  tags?: string[];
  body?: string;
}): LocalizedPost {
  const entry = {
    id: opts.slug,
    collection: 'blog',
    body: opts.body ?? 'word '.repeat(210),
    data: {
      title: opts.slug,
      description: 'desc',
      pubDate: new Date(opts.pubDate),
      tags: opts.tags ?? ['linux'],
      draft: false,
      audio: true,
      ...(opts.series ? { series: opts.series } : {}),
      ...(opts.seriesGroup ? { seriesGroup: opts.seriesGroup } : {}),
      ...(opts.seriesOrder !== undefined ? { seriesOrder: opts.seriesOrder } : {}),
    },
  } as unknown as CollectionEntry<'blog'>;

  return {
    entry,
    lang: 'en',
    translationKey: opts.slug,
    slug: opts.slug,
    isFallback: false,
  };
}

describe('series utilities', () => {
  it('slugifies series titles deterministically without language-specific conjunctions', () => {
    assert.equal(
      slugifySeries('NVIDIA Driver & Power Management on Fedora'),
      'nvidia-driver-power-management-on-fedora'
    );
    assert.equal(
      slugifySeries('Serena MCP: Dari Lokal ke Zero-Trust'),
      'serena-mcp-dari-lokal-ke-zero-trust'
    );
  });

  it('computes minimum 1 minute reading time', () => {
    assert.equal(getReadingTime(''), 1);
    assert.equal(getReadingTime('word '.repeat(450)), 3);
  });

  it('groups multi-track series parts preserving per-group numbering', () => {
    const posts = [
      makeLocalizedPost({ slug: 'comm-1', pubDate: '2026-12-05', series: 'Blender MCP', seriesGroup: 'Community', seriesOrder: 5 }),
      makeLocalizedPost({ slug: 'off-2', pubDate: '2026-12-31', series: 'Blender MCP', seriesGroup: 'Official', seriesOrder: 2 }),
      makeLocalizedPost({ slug: 'off-1', pubDate: '2026-12-05', series: 'Blender MCP', seriesGroup: 'Official', seriesOrder: 1 }),
    ];

    const grouped = groupSeriesParts(posts);
    assert.equal(grouped.hasSubgroups, true);
    assert.equal(grouped.sections.length, 2);
    assert.equal(grouped.sections[0].label, 'Official');
    assert.deepEqual(
      grouped.sections[0].parts.map((p) => [p.item.slug, p.groupIndex, p.globalIndex]),
      [
        ['off-1', 1, 1],
        ['off-2', 2, 2],
      ]
    );
    assert.equal(grouped.sections[1].label, 'Community');
    assert.equal(grouped.sections[1].parts[0].groupIndex, 1);
  });

  it('filters out single-article series when minPosts=2 and attaches slug', () => {
    const posts = [
      makeLocalizedPost({ slug: 's1', pubDate: '2026-12-01', series: 'Hybrid Email Architecture', seriesOrder: 1 }),
      makeLocalizedPost({ slug: 's2', pubDate: '2026-12-02', series: 'Hybrid Email Architecture', seriesOrder: 2 }),
      makeLocalizedPost({ slug: 'solo', pubDate: '2026-12-03', series: 'Solo Series', seriesOrder: 1 }),
    ];

    const groups = groupPostsBySeries(posts, 2);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].slug, 'hybrid-email-architecture');
    assert.equal(groups[0].firstPost.slug, 's1');
  });
});
