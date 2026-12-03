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
  if (title.length <= 42) return 56;
  if (title.length <= 72) return 46;
  return 38;
}

export async function generateOgImagePng(input: OgImageInput): Promise<Buffer> {
  const safeTitle = truncateText(input.title || siteConfig.title, 110);
  const safeDescription = input.description
    ? truncateText(input.description, 150)
    : '';
  const visibleTags = (input.tags ?? []).slice(0, 4);
  const badgeLabel = input.lang ? LANGUAGE_META[input.lang].shortLabel : 'BLOG';
  const authorName = input.author || siteConfig.author;
  const domainLabel = siteConfig.siteUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const titleFontSize = computeTitleFontSize(safeTitle);

  const footerLeftItems = [input.date, authorName].filter(Boolean).join('  ·  ');

  const tagNodes: SatoriVNode[] = visibleTags.map((tag) => ({
    type: 'div',
    props: {
      style: {
        display: 'flex',
        alignItems: 'center',
        backgroundColor: '#eee7d5',
        color: '#92400e',
        border: '1px solid #d6c7a7',
        borderRadius: '8px',
        padding: '6px 14px',
        fontSize: '20px',
        fontFamily: 'MinrockMono',
      },
      children: `#${tag}`,
    },
  }));

  const centerChildren: SatoriVNode[] = [
    {
      type: 'div',
      props: {
        style: {
          display: 'flex',
          fontSize: `${titleFontSize}px`,
          fontWeight: 700,
          color: '#292524',
          lineHeight: 1.18,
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
          display: 'flex',
          marginTop: '20px',
          fontSize: '24px',
          fontWeight: 400,
          color: '#57534e',
          lineHeight: 1.45,
        },
        children: safeDescription,
      },
    });
  }

  const tree: SatoriVNode = {
    type: 'div',
    props: {
      style: {
        width: '1200px',
        height: '630px',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: '#f7f4ea',
        padding: '36px',
        fontFamily: 'MinrockSans',
      },
      children: [
        {
          type: 'div',
          props: {
            style: {
              width: '100%',
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              backgroundColor: '#fffdf8',
              border: '2px solid #e5dac1',
              borderRadius: '20px',
              padding: '44px 52px',
            },
            children: [
              // Top bar: site title + language badge
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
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
                                width: '14px',
                                height: '14px',
                                borderRadius: '9999px',
                                backgroundColor: '#92400e',
                              },
                            },
                          },
                          {
                            type: 'div',
                            props: {
                              style: {
                                display: 'flex',
                                fontSize: '26px',
                                fontWeight: 700,
                                color: '#292524',
                              },
                              children: siteConfig.title,
                            },
                          },
                          {
                            type: 'div',
                            props: {
                              style: {
                                display: 'flex',
                                fontSize: '20px',
                                fontFamily: 'MinrockMono',
                                color: '#78716c',
                                marginLeft: '6px',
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
                          backgroundColor: '#f7f4ea',
                          border: '1px solid #e5dac1',
                          borderRadius: '9999px',
                          padding: '6px 18px',
                          fontSize: '18px',
                          fontFamily: 'MinrockMono',
                          color: '#92400e',
                        },
                        children: badgeLabel,
                      },
                    },
                  ],
                },
              },

              // Middle: article title & summary
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    marginTop: '12px',
                    marginBottom: '12px',
                  },
                  children: centerChildren,
                },
              },

              // Bottom: date / author + tags
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    borderTop: '2px solid #eee7d5',
                    paddingTop: '22px',
                  },
                  children: [
                    {
                      type: 'div',
                      props: {
                        style: {
                          display: 'flex',
                          fontSize: '21px',
                          color: '#57534e',
                        },
                        children: footerLeftItems,
                      },
                    },
                    {
                      type: 'div',
                      props: {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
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
