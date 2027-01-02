import fs from 'node:fs';
import path from 'node:path';

/**
 * Built-Site Integrity Auditor over dist/.
 * Catches broken internal links/assets, duplicate <title> suffixes, sitemap/noindex conflicts,
 * missing/invalid JSON-LD, unrendered Mermaid blocks, and RSS/search-index regressions.
 */
function walk(dir) {
  let results = [];
  if (!fs.existsSync(dir)) return results;
  for (const file of fs.readdirSync(dir)) {
    const full = path.join(dir, file);
    if (fs.statSync(full).isDirectory()) results = results.concat(walk(full));
    else results.push(full);
  }
  return results;
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

const distFiles = walk('dist');
const htmlFiles = distFiles.filter((f) => f.endsWith('.html'));
const allRoutes = new Set(
  htmlFiles.map((f) => `/${path.relative('dist', f).replace(/\\/g, '/')}`.replace(/\/index\.html$/, '/'))
);

const issues = [];
const stats = {
  htmlPages: htmlFiles.length,
  internalRefsChecked: 0,
  jsonLdBlocksChecked: 0,
  mermaidSvgsVerified: 0,
  rssFeedsChecked: 0,
  searchIndexesChecked: 0,
};

// Load sitemap URLs
const sitemapPaths = new Set();
const sitemapIndexPath = path.join('dist', 'sitemap-index.xml');
if (fs.existsSync(sitemapIndexPath)) {
  const indexXml = fs.readFileSync(sitemapIndexPath, 'utf8');
  for (const m of indexXml.matchAll(/<loc>([^<]+)<\/loc>/gi)) {
    const childFile = path.join('dist', path.basename(m[1].trim().replace(/\/+$/, '')));
    if (!fs.existsSync(childFile)) continue;
    const childXml = fs.readFileSync(childFile, 'utf8');
    for (const loc of childXml.matchAll(/<loc>([^<]+)<\/loc>/gi)) {
      sitemapPaths.add(new URL(loc[1].trim()).pathname);
    }
  }
}

// Ensure every sitemap URL resolves to an existing built route
for (const sp of sitemapPaths) {
  const norm = sp.endsWith('/') ? sp : `${sp}/`;
  if (!allRoutes.has(norm)) {
    issues.push({ category: 'Sitemap', file: 'sitemap-0.xml', detail: `Sitemap URL has no matching built page: ${sp}` });
  }
}

// 1. HTML Page Checks
for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');
  const rel = path.relative('dist', file).replace(/\\/g, '/');
  const route = `/${rel}`.replace(/\/index\.html$/, '/');
  const isRedirect = /<meta\s+http-equiv=["']refresh["']/i.test(html);
  const isNoindex = /<meta\s+name=["']robots["']\s+content=["'][^"']*noindex/i.test(html);

  // 1a. Duplicate site title suffix
  const titleRaw = html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? '';
  const titleText = decodeHtmlEntities(titleRaw);
  if ((titleText.match(/Farel's Notes/g) || []).length > 1) {
    issues.push({ category: 'Duplicate Title', file: rel, detail: `Repeated site name in <title>: "${titleText}"` });
  }

  // 1b. Broken root-relative internal links & asset references
  const cleanHtml = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  for (const m of cleanHtml.matchAll(/\b(?:href|src)=["'](\/(?!\/)[^"'#?]*)["']/gi)) {
    const ref = m[1];
    stats.internalRefsChecked += 1;
    if (
      ref.startsWith('/_astro/') ||
      ref.startsWith('/fonts/') ||
      /\.(?:png|jpe?g|webp|avif|gif|ico|svg|xml|txt|json|webmanifest|js|css)$/i.test(ref)
    ) {
      const diskPath = path.join('dist', ref.slice(1));
      if (!fs.existsSync(diskPath)) {
        issues.push({ category: 'Broken Asset', file: rel, detail: `Missing static asset referenced: ${ref}` });
      }
      continue;
    }
    const norm = ref.endsWith('/') ? ref : `${ref}/`;
    if (!allRoutes.has(norm)) {
      issues.push({ category: 'Broken Link', file: rel, detail: `Broken internal route link: ${ref}` });
    }
  }

  // 1c. Build-time Mermaid SVG verification
  stats.mermaidSvgsVerified += (html.match(/<svg[^>]*class=["']mermaid mermaid-/gi) || []).length;
  if (/data-mermaid-source=/i.test(html)) {
    issues.push({ category: 'Mermaid SSR', file: rel, detail: 'Unrendered raw data-mermaid-source block found in static HTML.' });
  }

  if (isRedirect) continue;

  // 1d. Sitemap vs noindex conflict
  if (isNoindex && sitemapPaths.has(route)) {
    issues.push({ category: 'Sitemap Conflict', file: rel, detail: `Route ${route} is marked noindex yet listed in sitemap.` });
  }

  // 1e. JSON-LD presence & validity on non-404 pages
  if (rel !== '404.html') {
    const ldBlocks = Array.from(
      html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)
    );
    if (ldBlocks.length === 0) {
      issues.push({ category: 'Structured Data', file: rel, detail: 'Missing application/ld+json structured data.' });
    }
    for (const block of ldBlocks) {
      stats.jsonLdBlocksChecked += 1;
      try {
        JSON.parse(block[1]);
      } catch (err) {
        issues.push({ category: 'Structured Data', file: rel, detail: `Invalid JSON-LD block: ${err.message}` });
      }
    }
  }
}

// 2. Verify no client-side Mermaid library chunks leaked into dist/_astro/
const astroJsFiles = distFiles.filter((f) => f.includes(`${path.sep}_astro${path.sep}`) && f.endsWith('.js'));
for (const jsFile of astroJsFiles) {
  const base = path.basename(jsFile);
  if (base.startsWith('Mermaid.astro_')) continue;
  if (/^(?:mermaid|elk|swimlane|layered)\b/i.test(base)) {
    issues.push({
      category: 'Bundle Hygiene',
      file: `_astro/${base}`,
      detail: 'Unexpected client-side Mermaid/ELK layout chunk emitted into dist/_astro/.',
    });
  }
}

// 3. Full-text RSS feeds verification
for (const feedRel of ['en/rss.xml', 'id/rss.xml', 'rss.xml']) {
  const feedPath = path.join('dist', feedRel);
  if (!fs.existsSync(feedPath)) {
    issues.push({ category: 'RSS Feed', file: feedRel, detail: 'Expected RSS feed file is missing.' });
    continue;
  }
  stats.rssFeedsChecked += 1;
  const xml = fs.readFileSync(feedPath, 'utf8');
  const items = (xml.match(/<item>/g) || []).length;
  const encoded = (xml.match(/<content:encoded>/g) || []).length;
  if (items === 0 || encoded !== items) {
    issues.push({ category: 'RSS Feed', file: feedRel, detail: `Expected full-text content:encoded on all items (${encoded}/${items}).` });
  }
  if (!xml.includes('xmlns:atom="http://www.w3.org/2005/Atom"') || !/<atom:link\s+href="[^"]+"\s+rel="self"/.test(xml)) {
    issues.push({ category: 'RSS Feed', file: feedRel, detail: 'Missing Atom self link or xmlns:atom declaration.' });
  }
  if (xml.includes('mermaid-toolbar') || xml.includes('heading-anchor')) {
    issues.push({ category: 'RSS Feed', file: feedRel, detail: 'Interactive UI markup leaked into RSS content:encoded.' });
  }
  if (/href="\/(?!\/)/.test(xml)) {
    issues.push({ category: 'RSS Feed', file: feedRel, detail: 'Relative href="/..." found inside RSS feed (expected absolute URLs).' });
  }
}

// 4. Per-language search index verification
for (const idxRel of ['en/search-index.json', 'id/search-index.json']) {
  const idxPath = path.join('dist', idxRel);
  if (!fs.existsSync(idxPath)) {
    issues.push({ category: 'Search Index', file: idxRel, detail: 'Missing localized search index.' });
    continue;
  }
  stats.searchIndexesChecked += 1;
  try {
    const parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    if (!Array.isArray(parsed.posts) || parsed.posts.length === 0 || !Array.isArray(parsed.tags) || parsed.tags.length === 0) {
      issues.push({ category: 'Search Index', file: idxRel, detail: 'Localized search index has empty posts or tags.' });
    }
  } catch (err) {
    issues.push({ category: 'Search Index', file: idxRel, detail: `Invalid JSON: ${err.message}` });
  }
}

console.log('\n=============================================');
console.log('        BUILT-SITE INTEGRITY REPORT          ');
console.log('=============================================');
console.log(`HTML Pages Audited:     ${stats.htmlPages}`);
console.log(`Internal Refs Checked:  ${stats.internalRefsChecked}`);
console.log(`JSON-LD Blocks Valid:   ${stats.jsonLdBlocksChecked}`);
console.log(`Mermaid SVGs Verified:  ${stats.mermaidSvgsVerified}`);
console.log(`RSS Feeds Verified:     ${stats.rssFeedsChecked}`);
console.log(`Search Indexes Valid:   ${stats.searchIndexesChecked}`);
console.log(`Integrity Issues:       ${issues.length}`);
console.log('=============================================\n');

if (issues.length > 0) {
  console.log('Detected Integrity Findings:');
  issues.forEach((iss, idx) => {
    console.log(`[${idx + 1}] [${iss.category}] in ${iss.file}:`);
    console.log(`    ${iss.detail}`);
  });
  process.exitCode = 1;
} else {
  console.log('🎉 100% INTACT: Zero broken links, zero title dupes, zero sitemap conflicts, valid JSON-LD, static Mermaid SVGs, and full-text RSS verified!');
}
