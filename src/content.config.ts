import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { glob } from 'astro/loaders';

const safeTagSchema = z
  .string()
  .trim()
  .min(1)
  .refine((t) => !/[\/\\?#%]/.test(t), {
    message: 'Tags cannot contain URL-reserved characters (/, \\, ?, #, %)',
  });

const blog = defineCollection({
  loader: glob({ pattern: '**/[^_]*.{md,mdx}', base: './src/content/blog' }),
  schema: z.object({
    title: z.string(),
    seoTitle: z.string().trim().min(1).optional(),
    description: z.string(),
    pubDate: z.coerce.date(),
    updatedDate: z.coerce.date().optional(),
    lang: z.enum(['id', 'en']).optional(),
    slug: z
      .string()
      .trim()
      .min(1)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
        message: 'Slug must be lowercase kebab-case (a-z, 0-9, hyphens)',
      })
      .optional(),
    tags: z.array(safeTagSchema).default([]).transform((tags) => [...new Set(tags)]),
    draft: z.boolean().default(false),
    image: z.string().optional(),
    audio: z.boolean().default(true),
    series: z.string().trim().min(1).optional(),
    seriesGroup: z.string().trim().min(1).optional(),
    seriesOrder: z.number().int().positive().optional(),
  })
});

export const collections = { blog };
