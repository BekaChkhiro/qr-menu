import { z } from 'zod';
import { aiInstructionSchema } from './ai-image';

// T3.6 — what the AI import preview sends back to be created. The client may
// have edited the sample, so it is validated again here; sizes mirror the
// sample limits in lib/ai/menu-import.ts (3 categories × 5 products).

const name = z.string().trim().min(1).max(100);
const optName = z
  .string()
  .trim()
  .max(100)
  .optional()
  .nullable()
  .transform((v) => (v ? v : null));

export const importPreviewUrlSchema = z.object({
  instruction: aiInstructionSchema,
  url: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .transform((v) =>
      /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ||
      /^(javascript|data|file|blob|about|mailto|vbscript):/i.test(v)
        ? v
        : `https://${v}`
    )
    .pipe(
      z
        .string()
        .url()
        .refine((v) => /^https?:\/\//i.test(v), 'Only http and https links are supported')
    ),
});

export const importedProductSchema = z.object({
  nameKa: name,
  nameEn: optName,
  nameRu: optName,
  descriptionKa: z
    .string()
    .trim()
    .max(500)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null)),
  price: z.number().min(0).max(99_999_999).nullable(),
});

export const importedCategorySchema = z.object({
  nameKa: name,
  nameEn: optName,
  nameRu: optName,
  products: z.array(importedProductSchema).max(5),
});

export const createImportedMenuSchema = z.object({
  name,
  categories: z.array(importedCategorySchema).min(1).max(3),
});

export type CreateImportedMenuInput = z.input<typeof createImportedMenuSchema>;
