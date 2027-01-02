import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasLatexMath,
  hasMermaidBlocks,
  prepareRssContentHtml,
  stripMarkdown,
} from '../src/utils/markdown';

describe('markdown & RSS content helpers', () => {
  it('strips markdown formatting while keeping searchable text & wikilink aliases', () => {
    const md = `---
title: Test
---
## Heading

See [[target-slug|Custom Alias]] and **bold** \`inline-cmd\`.`;
    const plain = stripMarkdown(md);
    assert.ok(plain.includes('Heading'));
    assert.ok(plain.includes('Custom Alias'));
    assert.ok(!plain.includes('target-slug'));
    assert.ok(plain.includes('inline-cmd'));
  });

  it('detects LaTeX math accurately without false-positives on Bash variables', () => {
    const bashOnly = '```bash\necho "$HOME" && awk \'$1=="a"{print $2}\'\n```\nRun `echo $PATH` and `$USER`.';
    assert.equal(hasLatexMath(bashOnly), false);
    assert.equal(hasLatexMath('Price is $50 and $100.'), false);
    assert.equal(hasLatexMath('Local hop adds $10\\text{ ms}$ latency.'), true);
    assert.equal(hasLatexMath('$$\nE = mc^2\n$$'), true);
  });

  it('detects fenced mermaid blocks', () => {
    assert.equal(hasMermaidBlocks('```bash\necho hi\n```'), false);
    assert.equal(hasMermaidBlocks('Intro\n\n```mermaid\nflowchart LR\n  A-->B\n```'), true);
  });

  it('cleans and absolutizes HTML for RSS content:encoded', () => {
    const html =
      '<h2>Intro<a class="heading-anchor" href="#intro">#</a></h2>' +
      '<div class="mermaid-toolbar"><button>Expand</button></div>' +
      '<p>Read <a href="/en/blog/post/">this</a> and see <img src="/og/en/post.png" /> and ]]></p>';
    const cleaned = prepareRssContentHtml(html, 'https://blog.farelghozali.dev/');
    assert.ok(cleaned);
    assert.ok(!cleaned.includes('mermaid-toolbar'));
    assert.ok(!cleaned.includes('heading-anchor'));
    assert.ok(cleaned.includes('href="https://blog.farelghozali.dev/en/blog/post/"'));
    assert.ok(cleaned.includes('src="https://blog.farelghozali.dev/og/en/post.png"'));
    assert.ok(cleaned.includes(']]]]><![CDATA[>'));
  });
});
