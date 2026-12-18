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
  instruction?: string;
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
    `The promotion is ${kind}. Its title and description (they may be in Georgian — read them only to understand the offer, never write them): "${theme}".`,
    // T3.7 — the promotion's own product is the hero, not generic café food.
    'Step 1: work out what product or category the title and description are about — for example wine, cocktails, beer, coffee, desserts, breakfast or a specific dish. ' +
      'Step 2: make THAT product the clear, prominent hero of the photo (e.g. a wine promotion shows wine bottles and filled wine glasses; a cocktail promotion shows cocktails). ' +
      'Do not replace it with unrelated dishes.',
    referenceCount > 0
      ? 'Use the attached photos as the reference for how the dishes look and keep each dish recognisable.'
      : '',
    dishes.length === 0 && referenceCount === 0
      ? 'Only if the title and description name no product at all, show a tasteful spread that fits a Georgian café.'
      : '',
    // T3.7 — one continuous scene; production showed a hard seam between a food half and an empty wall half.
    'Compose ONE single continuous photograph taken with one camera: the same table surface and the same background run across the entire frame. ' +
      'Place the hero subject off-centre (towards the left or right third); the rest of the frame is a soft, out-of-focus continuation of the same scene (same table, same backdrop, gentle bokeh), leaving calm space for a title overlaid later.',
    'No split screen, no collage, no diptych, no panels, no second or different background, no hard vertical or horizontal edges or seams dividing the image.',
    input.brandColor
      ? `Use the brand colour ${input.brandColor} subtly in the props, tableware or background.`
      : '',
    input.instruction ? `User instructions: ${input.instruction}` : '',
    'Soft natural lighting, shallow depth of field, rich but realistic colours, high-end food and drink advertising style.',
    'ABSOLUTELY NO text, letters, words, numbers, prices, percent signs, logos, brand names, printed or etched writing on glasses, bottles or plates, signs, labels or watermarks anywhere in the image. ' +
      'Bottles and cans have completely blank, unprinted labels (or no label). NO people at all — not even blurred figures in the background; the room behind is empty.',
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
    content?: {
      parts?: Array<{
        text?: string;
        inlineData?: GeminiInlineData;
        inline_data?: GeminiInlineData;
      }>;
    };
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
    throw new PromoBannerError(
      'UPSTREAM_FAILED',
      `Gemini responded ${res.status}: ${detail.slice(0, 300)}`
    );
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
