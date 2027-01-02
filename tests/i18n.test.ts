import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CollectionEntry } from 'astro:content';
import {
  comparePostsByDateDesc,
  getLangFromPath,
  isValidLang,
  localizedPath,
} from '../src/utils/i18n';

function mockPost(overrides: {
  id: string;
  pubDate: string;
  series?: string;
  seriesOrder?: number;
}): CollectionEntry<'blog'> {
  return {
    id: overrides.id,
    collection: 'blog',
    data: {
      title: overrides.id,
      description: 'desc',
      pubDate: new Date(overrides.pubDate),
      tags: [],
      draft: false,
      audio: true,
      ...(overrides.series ? { series: overrides.series } : {}),
      ...(overrides.seriesOrder !== undefined ? { seriesOrder: overrides.seriesOrder } : {}),
    },
  } as unknown as CollectionEntry<'blog'>;
}

describe('i18n routing & post ordering', () => {
  it('validates supported language codes', () => {
    assert.equal(isValidLang('en'), true);
    assert.equal(isValidLang('id'), true);
    assert.equal(isValidLang('fr'), false);
    assert.equal(isValidLang(undefined), false);
  });

  it('extracts language segment from paths', () => {
    assert.equal(getLangFromPath('/en/blog/test/'), 'en');
    assert.equal(getLangFromPath('/id/tags/linux/'), 'id');
    assert.equal(getLangFromPath('/404'), null);
    assert.equal(getLangFromPath('/'), null);
  });

  it('normalizes localized paths with trailing slash and strips prior locale prefix', () => {
    assert.equal(localizedPath('en', '/'), '/en/');
    assert.equal(localizedPath('id', '/blog'), '/id/blog/');
    assert.equal(localizedPath('id', '/en/series/hybrid-email'), '/id/series/hybrid-email/');
    assert.equal(localizedPath('en', 'about/'), '/en/about/');
  });

  it('orders posts by date desc, grouping same-date series deterministically', () => {
    const a1 = mockPost({ id: 'a1', pubDate: '2026-12-31', series: 'Alpha', seriesOrder: 1 });
    const a2 = mockPost({ id: 'a2', pubDate: '2026-12-31', series: 'Alpha', seriesOrder: 2 });
    const b1 = mockPost({ id: 'b1', pubDate: '2026-12-31', series: 'Beta', seriesOrder: 1 });
    const older = mockPost({ id: 'old', pubDate: '2026-12-01' });

    const sorted = [older, b1, a1, a2].sort(comparePostsByDateDesc);
    assert.deepEqual(
      sorted.map((p) => p.id),
      ['a2', 'a1', 'b1', 'old']
    );
  });
});
