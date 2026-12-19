import fs from 'node:fs';
import path from 'node:path';
import satori, { type Font } from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { siteConfig } from '../config/site';
import { LANGUAGE_META, type Lang } from './i18n';

export interface OgImageInput {
  title: string;
  description?: string;
  date?: string;
  tags?: string[];
  lang?: Lang;
  author?: string;
}

interface SatoriVNode {
  type: string;
  props: Record<string, unknown>;
}

let cachedFonts: Font[] | null = null;

function loadOgFonts(): Font[] {
  if (cachedFonts) return cachedFonts;

  const fontDir = path.resolve(process.cwd(), 'node_modules/katex/dist/fonts');
  const sansRegular = fs.readFileSync(path.join(fontDir, 'KaTeX_SansSerif-Regular.ttf'));
  const sansBold = fs.readFileSync(path.join(fontDir, 'KaTeX_SansSerif-Bold.ttf'));
  const monoRegular = fs.readFileSync(path.join(fontDir, 'KaTeX_Typewriter-Regular.ttf'));

  cachedFonts = [
    { name: 'ContourSans', data: sansRegular, weight: 400, style: 'normal' },
    { name: 'ContourSans', data: sansBold, weight: 700, style: 'normal' },
    { name: 'ContourMono', data: monoRegular, weight: 400, style: 'normal' },
  ];

  return cachedFonts;
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function computeTitleFontSize(title: string): number {
  if (title.length <= 42) return 54;
  if (title.length <= 70) return 45;
  return 38;
}

export async function generateOgImagePng(input: OgImageInput): Promise<Buffer> {
  const CONTENT_WIDTH = '1064px';

  const safeTitle = truncateText(input.title || siteConfig.title, 105);
  const safeDescription = input.description
    ? truncateText(input.description, 155)
    : '';
  const visibleTags = (input.tags ?? []).slice(0, 3).map((t) => truncateText(t, 15));
  const badgeLabel = input.lang ? LANGUAGE_META[input.lang].shortLabel : 'NOTES';
  const authorName = truncateText(input.author || siteConfig.author, 32);
  const domainLabel = siteConfig.siteUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const titleFontSize = computeTitleFontSize(safeTitle);

  const tagNodes: SatoriVNode[] = visibleTags.map((tag) => ({
    type: 'div',
    props: {
      style: {
        display: 'flex',
        alignItems: 'center',
        flexShrink: 0,
        backgroundColor: '#ecece6',
        color: '#0e0e0d',
        border: '1px solid #b8b8b0',
        borderRadius: '4px',
        padding: '6px 12px',
        fontSize: '17px',
        fontFamily: 'ContourMono',
        textTransform: 'uppercase',
      },
      children: `#${tag}`,
    },
  }));

  const centerChildren: SatoriVNode[] = [
    {
      type: 'div',
      props: {
        style: {
          display: 'block',
          width: CONTENT_WIDTH,
          fontSize: `${titleFontSize}px`,
          fontWeight: 700,
          color: '#0e0e0d',
          lineHeight: 1.15,
          letterSpacing: '-0.03em',
        },
        children: safeTitle,
      },
    },
  ];

  if (safeDescription) {
    centerChildren.push({
      type: 'div',
      props: {
        style: {
          display: 'block',
          width: CONTENT_WIDTH,
          marginTop: '22px',
          fontSize: '23px',
          fontWeight: 400,
          color: '#5a5a54',
          lineHeight: 1.48,
        },
        children: safeDescription,
      },
    });
  }

  // Contour blueprint palette: #f4f4f0 paper, #0e0e0d ink, #2f5bff cobalt accent
  const tree: SatoriVNode = {
    type: 'div',
    props: {
      style: {
        width: '1200px',
        height: '630px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        backgroundColor: '#f4f4f0',
        fontFamily: 'ContourSans',
        position: 'relative',
      },
      children: [
        // Top cobalt blueprint hairline bar
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              width: '1200px',
              height: '6px',
            },
            children: [
              { type: 'div', props: { style: { flex: 3, backgroundColor: '#2f5bff' } } },
              { type: 'div', props: { style: { flex: 1, backgroundColor: '#0e0e0d' } } },
            ],
          },
        },

        // Framed inner content container
        {
          type: 'div',
          props: {
            style: {
              flex: 1,
              width: '1200px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              padding: '44px 68px 48px 68px',
            },
            children: [
              // Top metadata bar (.section-head style)
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: CONTENT_WIDTH,
                    borderBottom: '1px solid #b8b8b0',
                    paddingBottom: '18px',
                  },
                  children: [
                    {
                      type: 'div',
                      props: {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: '14px',
                        },
                        children: [
                          {
                            type: 'svg',
                            props: {
                              width: '54',
                              height: '32',
                              viewBox: '0 0 68 40',
                              children: [
                                {
                                  type: 'path',
                                  props: {
                                    d: 'M4 37V3h20M4 20h15',
                                    fill: 'none',
                                    stroke: '#0e0e0d',
                                    strokeWidth: '4.6',
                                    strokeLinecap: 'square',
                                    strokeLinejoin: 'miter',
                                  },
                                },
                                {
                                  type: 'path',
                                  props: {
                                    d: 'M56 9V3H34v34h22V20H45',
                                    fill: 'none',
                                    stroke: '#0e0e0d',
                                    strokeWidth: '4.6',
                                    strokeLinecap: 'square',
                                    strokeLinejoin: 'miter',
                                  },
                                },
                                {
                                  type: 'circle',
                                  props: {
                                    cx: '64',
                                    cy: '36',
                                    r: '2.8',
                                    fill: '#2f5bff',
                                  },
                                },
                              ],
                            },
                          },
                          {
                            type: 'div',
                            props: {
                              style: {
                                display: 'flex',
                                fontSize: '24px',
                                fontWeight: 700,
                                color: '#0e0e0d',
                                letterSpacing: '-0.02em',
                              },
                              children: siteConfig.title,
                            },
                          },
                          {
                            type: 'div',
                            props: {
                              style: {
                                display: 'flex',
                                width: '1px',
                                height: '18px',
                                backgroundColor: '#b8b8b0',
                              },
                            },
                          },
                          {
                            type: 'div',
                            props: {
                              style: {
                                display: 'flex',
                                fontSize: '16px',
                                fontFamily: 'ContourMono',
                                color: '#5a5a54',
                                textTransform: 'uppercase',
                              },
                              children: domainLabel,
                            },
                          },
                        ],
                      },
                    },
                    {
                      type: 'div',
                      props: {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          border: '1px solid #2f5bff',
                          color: '#2046db',
                          borderRadius: '9999px',
                          padding: '5px 14px',
                          fontSize: '15px',
                          fontWeight: 700,
                          fontFamily: 'ContourMono',
                        },
                        children: badgeLabel,
                      },
                    },
                  ],
                },
              },

              // Middle: Article Headline & Description
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    width: CONTENT_WIDTH,
                    paddingTop: '12px',
                    paddingBottom: '12px',
                  },
                  children: centerChildren,
                },
              },

              // Bottom: Ledger metadata line
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: CONTENT_WIDTH,
                    borderTop: '1px solid #0e0e0d',
                    paddingTop: '20px',
                    gap: '16px',
                  },
                  children: [
                    {
                      type: 'div',
                      props: {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: '14px',
                          fontFamily: 'ContourMono',
                          fontSize: '17px',
                          color: '#0e0e0d',
                          textTransform: 'uppercase',
                        },
                        children: [
                          { type: 'div', props: { style: { display: 'flex' }, children: authorName } },
                          ...(input.date
                            ? [
                                {
                                  type: 'div',
                                  props: {
                                    style: { display: 'flex', color: '#5a5a54' },
                                    children: `— ${input.date}`,
                                  },
                                },
                              ]
                            : []),
                        ],
                      },
                    },
                    {
                      type: 'div',
                      props: {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          flexShrink: 0,
                        },
                        children: tagNodes,
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
  };

  const svg = await satori(tree, {
    width: 1200,
    height: 630,
    fonts: loadOgFonts(),
  });

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
  });

  return resvg.render().asPng();
}
