import { z } from 'zod';

export const aiInstructionSchema = z.string().trim().max(2000).default('');
const editFields = {
  instruction: aiInstructionSchema,
  parentId: z.string().min(1).max(100).optional(),
};
const requireEditInstruction = (v: { parentId?: string; instruction: string }) =>
  !v.parentId || v.instruction.length > 0;

export const comboImageSchema = z
  .object({
    ...editFields,
    componentIds: z.array(z.string().min(1)).max(6).default([]),
  })
  .refine(requireEditInstruction, { message: 'Describe the change', path: ['instruction'] })
  .refine((v) => !!v.parentId || new Set(v.componentIds).size >= 2, {
    message: 'Choose at least two different dishes',
    path: ['componentIds'],
  });

export const bannerImageSchema = z
  .object({
    ...editFields,
    titleKa: z.string().trim().max(120).default(''),
    descriptionKa: z.string().max(1000).optional().nullable(),
    type: z.enum(['PERCENTAGE', 'BANNER', 'COMBO']).default('BANNER'),
    discountValue: z.coerce.number().min(0).max(100).optional().nullable(),
    productIds: z.array(z.string().min(1)).max(4).optional(),
  })
  .refine(requireEditInstruction, { message: 'Describe the change', path: ['instruction'] })
  .refine((v) => !!v.parentId || !!v.titleKa, { message: 'Enter a title', path: ['titleKa'] });

export const aiGallerySchema = z.object({
  kind: z.enum(['COMBO', 'BANNER']),
  cursor: z.string().min(1).max(100).optional(),
});
