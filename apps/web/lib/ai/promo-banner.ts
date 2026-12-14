// T3.5 — AI promotion banner: one wide, text-free promo photo generated with
// Gemini `gemini-3.1-flash-lite-image` (same model + REST pattern as T3.4's combo
// photo). The banner never contains text — Georgian lettering renders badly and
// the public menu shows the promotion's title over/next to the image itself.

import { GEMINI_IMAGE_MODEL, fetchSourceImage } from './combo-image';

const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_IMAGE_MODEL}:generateContent`;
const GEMINI_TIMEOUT_MS = 55_000;

/** Linked dishes' photos used as visual references. */
export const MAX_PROMO_BANNER_REFERENCES = 4;

export type PromoBannerType = 'PERCENTAGE' | 'BANNER' | 'COMBO';

export type PromoBannerErrorCode = 'NOT_CONFIGURED' | 'UPSTREAM_FAILED' | 'NO_IMAGE_RETURNED';

export class PromoBannerError extends Error {
  constructor(
    public readonly code: PromoBannerErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'PromoBannerError';
  }
}

export interface PromoBannerInput {
  title: string;
  description?: string | null;
  type: PromoBannerType;
  discountValue?: number | null;
  /** Dish names linked to the promotion (combo items etc.). */
  dishNames?: string[];
  /** Photos of those dishes, used as references (max 4 are sent). */
  imageUrls?: string[];
  /** Menu brand colour as #rrggbb, used for props/background accents. */
  brandColor?: string | null;
}

export interface GeneratedPromoBanner {
  data: Buffer;
  mimeType: string;
}

export function isPromoBannerConfigured(): boolean {
  return !!process.env.GEMINI_API_KEY;
}

export function buildPromoBannerPrompt(input: PromoBannerInput, referenceCount: number): string {
  const theme = [input.title, input.description].filter(Boolean).join(' — ');
  const dishes = (input.dishNames ?? []).filter(Boolean);
  const kind =
    input.type === 'COMBO'
      ? `a combo set offer${dishes.length ? ` of these dishes served together: ${dishes.join(', ')}` : ''}`
      : input.type === 'PERCENTAGE'
        ? `a limited-time discount${input.discountValue ? ` (${input.discountValue}% off)` : ''}${
            dishes.length ? ` on ${dishes.join(', ')}` : ''
          }`
        : `a special announcement${dishes.length ? ` featuring ${dishes.join(', ')}` : ''}`;

  return [
    'Create one appetizing, professional restaurant promotion banner photograph, wide 16:9 landscape composition.',
    `The promotion is ${kind}. Its theme (the title may be in Georgian — use it only to understand the mood and food, never write it): "${theme}".`,
    referenceCount > 0
      ? 'Use the attached photos as the reference for how the dishes look and keep each dish recognisable.'
      : 'Choose food and drinks that fit the theme of a Georgian café.',
    'Place the food on one side of the frame and leave calm, uncluttered negative space on the other side so a title can be overlaid later.',
    input.brandColor
      ? `Use the brand colour ${input.brandColor} subtly in the props, tableware or background.`
      : '',
    'Soft natural lighting, shallow depth of field, rich but realistic colours, high-end food advertising style.',
    'ABSOLUTELY NO text, letters, words, numbers, prices, percent signs, logos, signs, labels, watermarks or people anywhere in the image.',
  ]
    .filter(Boolean)
    .join(' ');
}

interface GeminiInlineData {
  mimeType?: string;
  mime_type?: string;
  data?: string;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; inlineData?: GeminiInlineData; inline_data?: GeminiInlineData }> };
  }>;
  promptFeedback?: { blockReason?: string };
}

/**
 * Generate a promotion banner. Reference photos that fail to download are
 * skipped (the banner is then generated from the text alone).
 * Throws PromoBannerError: NOT_CONFIGURED, UPSTREAM_FAILED, NO_IMAGE_RETURNED.
 */
export async function generatePromoBanner(input: PromoBannerInput): Promise<GeneratedPromoBanner> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new PromoBannerError('NOT_CONFIGURED', 'GEMINI_API_KEY is not set');
  }

  const sources = (
    await Promise.all(
      (input.imageUrls ?? []).slice(0, MAX_PROMO_BANNER_REFERENCES).map(fetchSourceImage)
    )
  ).filter((s): s is { data: string; mimeType: string } => s !== null);

  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          { text: buildPromoBannerPrompt(input, sources.length) },
          ...sources.map((s) => ({ inline_data: { mime_type: s.mimeType, data: s.data } })),
        ],
      },
    ],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: '16:9' },
    },
  };

  let res: Response;
  try {
    res = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    });
  } catch (err) {
    throw new PromoBannerError(
      'UPSTREAM_FAILED',
      `Gemini request failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new PromoBannerError('UPSTREAM_FAILED', `Gemini responded ${res.status}: ${detail.slice(0, 300)}`);
  }

  const json = (await res.json().catch(() => ({}))) as GeminiResponse;
  for (const candidate of json.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      const inline = part.inlineData ?? part.inline_data;
      if (inline?.data) {
        return {
          data: Buffer.from(inline.data, 'base64'),
          mimeType: inline.mimeType ?? inline.mime_type ?? 'image/png',
        };
      }
    }
  }

  throw new PromoBannerError(
    'NO_IMAGE_RETURNED',
    `Gemini returned no image${json.promptFeedback?.blockReason ? ` (${json.promptFeedback.blockReason})` : ''}`
  );
}
