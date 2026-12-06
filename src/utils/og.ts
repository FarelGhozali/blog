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
    { name: 'MinrockSans', data: sansRegular, weight: 400, style: 'normal' },
    { name: 'MinrockSans', data: sansBold, weight: 700, style: 'normal' },
    { name: 'MinrockMono', data: monoRegular, weight: 400, style: 'normal' },
  ];

  return cachedFonts;
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function computeTitleFontSize(title: string): number {
  if (title.length <= 42) return 52;
  if (title.length <= 70) return 44;
  return 38;
}

function getInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export async function generateOgImagePng(input: OgImageInput): Promise<Buffer> {
  // Inner width = 1200 - (68 * 2) = 1064px
  const CONTENT_WIDTH = '1064px';

  const safeTitle = truncateText(input.title || siteConfig.title, 105);
  const safeDescription = input.description
    ? truncateText(input.description, 155)
    : '';
  const visibleTags = (input.tags ?? []).slice(0, 3).map((t) => truncateText(t, 15));
  const badgeLabel = input.lang ? LANGUAGE_META[input.lang].shortLabel : 'BLOG';
  const authorName = truncateText(input.author || siteConfig.author, 28);
  const authorInitials = getInitials(authorName) || 'MF';
  const domainLabel = siteConfig.siteUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const titleFontSize = computeTitleFontSize(safeTitle);

  const tagNodes: SatoriVNode[] = visibleTags.map((tag) => ({
    type: 'div',
    props: {
      style: {
        display: 'flex',
        alignItems: 'center',
        flexShrink: 0,
        backgroundColor: '#eee7d5',
        color: '#92400e',
        border: '1px solid #d6c7a7',
        borderRadius: '8px',
        padding: '6px 13px',
        fontSize: '18px',
        fontFamily: 'MinrockMono',
      },
      children: `#${tag}`,
    },
  }));

  // Use display: 'block' with explicit pixel width on text nodes so Satori wraps cleanly within bounds
  const centerChildren: SatoriVNode[] = [
    {
      type: 'div',
      props: {
        style: {
          display: 'block',
          width: CONTENT_WIDTH,
          fontSize: `${titleFontSize}px`,
          fontWeight: 700,
          color: '#292524',
          lineHeight: 1.2,
          letterSpacing: '-0.025em',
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
          marginTop: '20px',
          fontSize: '23px',
          fontWeight: 400,
          color: '#57534e',
          lineHeight: 1.5,
        },
        children: safeDescription,
      },
    });
  }

  const footerMetaChildren: SatoriVNode[] = [
    {
      type: 'div',
      props: {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          width: '36px',
          height: '36px',
          borderRadius: '9999px',
          backgroundColor: '#eee7d5',
          border: '1.5px solid #92400e',
          color: '#92400e',
          fontSize: '14px',
          fontWeight: 700,
          fontFamily: 'MinrockMono',
        },
        children: authorInitials,
      },
    },
    {
      type: 'div',
      props: {
        style: {
          display: 'flex',
          fontSize: '20px',
          fontWeight: 700,
          color: '#292524',
        },
        children: authorName,
      },
    },
  ];

  if (input.date) {
    footerMetaChildren.push({
      type: 'div',
      props: {
        style: {
          display: 'flex',
          fontSize: '19px',
          color: '#57534e',
        },
        children: `·  ${input.date}`,
      },
    });
  }

  // Warm Paper / Cream editorial theme matching siteConfig.defaultTheme ('cream')
  const tree: SatoriVNode = {
    type: 'div',
    props: {
      style: {
        width: '1200px',
        height: '630px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        backgroundColor: '#f7f4ea',
        fontFamily: 'MinrockSans',
      },
      children: [
        // Top warm editorial accent bar
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              width: '1200px',
              height: '8px',
            },
            children: [
              { type: 'div', props: { style: { flex: 2, backgroundColor: '#92400e' } } },
              { type: 'div', props: { style: { flex: 1, backgroundColor: '#d97706' } } },
              { type: 'div', props: { style: { flex: 1, backgroundColor: '#e5dac1' } } },
            ],
          },
        },

        // Main content container (1064px inner width)
        {
          type: 'div',
          props: {
            style: {
              flex: 1,
              width: '1200px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              padding: '46px 68px 50px 68px',
            },
            children: [
              // Top bar: Brand mark (matching site favicon ';') + title + domain + language pill
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: CONTENT_WIDTH,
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
                            type: 'div',
                            props: {
                              style: {
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: '38px',
                                height: '38px',
                                borderRadius: '9px',
                                backgroundColor: '#292524',
                                color: '#fffdf8',
                                fontSize: '25px',
                                fontWeight: 700,
                              },
                              children: ';',
                            },
                          },
                          {
                            type: 'div',
                            props: {
                              style: {
                                display: 'flex',
                                fontSize: '25px',
                                fontWeight: 700,
                                color: '#292524',
                                letterSpacing: '-0.015em',
                              },
                              children: siteConfig.title,
                            },
                          },
                          {
                            type: 'div',
                            props: {
                              style: {
                                display: 'flex',
                                alignItems: 'center',
                                backgroundColor: '#fffdf8',
                                border: '1px solid #e5dac1',
                                borderRadius: '9999px',
                                padding: '5px 14px',
                                fontSize: '17px',
                                fontFamily: 'MinrockMono',
                                color: '#57534e',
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
                          justifyContent: 'center',
                          backgroundColor: '#fffdf8',
                          border: '1px solid #d6c7a7',
                          borderRadius: '9999px',
                          padding: '6px 16px',
                          fontSize: '17px',
                          fontWeight: 700,
                          fontFamily: 'MinrockMono',
                          color: '#92400e',
                        },
                        children: badgeLabel,
                      },
                    },
                  ],
                },
              },

              // Middle: Article Title & Description
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    width: CONTENT_WIDTH,
                    paddingTop: '10px',
                    paddingBottom: '10px',
                  },
                  children: centerChildren,
                },
              },

              // Bottom: Author + Date & Tags
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: CONTENT_WIDTH,
                    borderTop: '1.5px solid #e5dac1',
                    paddingTop: '22px',
                    gap: '16px',
                  },
                  children: [
                    {
                      type: 'div',
                      props: {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: '12px',
                        },
                        children: footerMetaChildren,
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
