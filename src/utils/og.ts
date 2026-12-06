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
  if (title.length <= 40) return 54;
  if (title.length <= 68) return 46;
  return 40;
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
  const safeTitle = truncateText(input.title || siteConfig.title, 105);
  const safeDescription = input.description
    ? truncateText(input.description, 145)
    : '';
  const visibleTags = (input.tags ?? []).slice(0, 3).map((t) => truncateText(t, 16));
  const badgeLabel = input.lang ? LANGUAGE_META[input.lang].shortLabel : 'BLOG';
  const authorName = truncateText(input.author || siteConfig.author, 32);
  const authorInitials = getInitials(authorName) || 'FN';
  const domainLabel = siteConfig.siteUrl.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const titleFontSize = computeTitleFontSize(safeTitle);

  const tagNodes: SatoriVNode[] = visibleTags.map((tag) => ({
    type: 'div',
    props: {
      style: {
        display: 'flex',
        alignItems: 'center',
        flexShrink: 0,
        backgroundColor: '#131c2e',
        color: '#38bdf8',
        border: '1px solid #23324d',
        borderRadius: '8px',
        padding: '7px 14px',
        fontSize: '19px',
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
          flexWrap: 'wrap',
          width: '100%',
          fontSize: `${titleFontSize}px`,
          fontWeight: 700,
          color: '#f8fafc',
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
          flexWrap: 'wrap',
          width: '100%',
          marginTop: '22px',
          fontSize: '24px',
          fontWeight: 400,
          color: '#94a3b8',
          lineHeight: 1.48,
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
          width: '38px',
          height: '38px',
          borderRadius: '9999px',
          backgroundColor: '#1e293b',
          border: '1.5px solid #f59e0b',
          color: '#fbbf24',
          fontSize: '15px',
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
          fontSize: '21px',
          fontWeight: 700,
          color: '#e2e8f0',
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
          fontSize: '20px',
          color: '#64748b',
        },
        children: `·  ${input.date}`,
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
        justifyContent: 'space-between',
        backgroundColor: '#0b0f19',
        fontFamily: 'MinrockSans',
      },
      children: [
        // Top accent bar (multi-segment)
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              width: '100%',
              height: '8px',
            },
            children: [
              { type: 'div', props: { style: { flex: 2, backgroundColor: '#f59e0b' } } },
              { type: 'div', props: { style: { flex: 1, backgroundColor: '#38bdf8' } } },
              { type: 'div', props: { style: { flex: 1, backgroundColor: '#1e293b' } } },
            ],
          },
        },

        // Main padded body
        {
          type: 'div',
          props: {
            style: {
              flex: 1,
              width: '100%',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              padding: '48px 64px 52px 64px',
            },
            children: [
              // Header: Brand mark + domain + language pill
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
                          gap: '16px',
                        },
                        children: [
                          {
                            type: 'div',
                            props: {
                              style: {
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: '40px',
                                height: '40px',
                                borderRadius: '10px',
                                backgroundColor: '#f59e0b',
                                color: '#0b0f19',
                                fontSize: '26px',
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
                                fontSize: '26px',
                                fontWeight: 700,
                                color: '#f8fafc',
                                letterSpacing: '-0.01em',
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
                                backgroundColor: '#131c2e',
                                border: '1px solid #1e293b',
                                borderRadius: '9999px',
                                padding: '5px 14px',
                                fontSize: '18px',
                                fontFamily: 'MinrockMono',
                                color: '#94a3b8',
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
                          backgroundColor: '#1c1917',
                          border: '1px solid #92400e',
                          borderRadius: '9999px',
                          padding: '6px 18px',
                          fontSize: '18px',
                          fontWeight: 700,
                          fontFamily: 'MinrockMono',
                          color: '#fbbf24',
                        },
                        children: badgeLabel,
                      },
                    },
                  ],
                },
              },

              // Center: Title & Description
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    width: '100%',
                    paddingTop: '12px',
                    paddingBottom: '12px',
                  },
                  children: centerChildren,
                },
              },

              // Footer: Author + Date & Tags
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    borderTop: '1px solid #1e293b',
                    paddingTop: '24px',
                    gap: '20px',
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
                          gap: '10px',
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
