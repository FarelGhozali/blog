import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateQrMatrix, renderQrSvg } from '../src/utils/qrcode';

describe('QR code encoder', () => {
  it('generates deterministic valid QR matrices for canonical blog URLs', () => {
    const url = 'https://blog.farelghozali.dev/en/blog/connect-web-ai-local-codebase-serena-mcp/';
    const m1 = generateQrMatrix(url);
    const m2 = generateQrMatrix(url);

    assert.equal(m1.size, m2.size);
    assert.ok(m1.size >= 21 && (m1.size - 17) % 4 === 0);
    assert.equal(m1.modules.length, m1.size);
    assert.deepEqual(m1.modules, m2.modules);
  });

  it('renders valid SVG and escapes HTML special characters in ariaLabel', () => {
    const svg = renderQrSvg('https://blog.farelghozali.dev/en/', {
      sizePx: 200,
      ariaLabel: 'QR <script>"test"&\'',
    });

    assert.ok(svg.startsWith('<svg '));
    assert.ok(svg.endsWith('</svg>'));
    assert.ok(svg.includes('width="200" height="200"'));
    assert.ok(!svg.includes('<script>'));
    assert.ok(svg.includes('aria-label="QR &lt;script&gt;&quot;test&quot;&amp;\'"'));
  });
});
