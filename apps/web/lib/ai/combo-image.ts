// T3.4 — compose one "combo set" photo from the photos of a combo's component
// dishes with Google's Gemini image model (owner decision 2026-11-25: Gemini
// `gemini-2.5-flash-image`, PRO only; moved to gemini-3.1-flash-lite-image on 2026-12-14 because 2.5 shuts down 2027-03-15). Plain REST via fetch — no SDK dependency.

export const GEMINI_IMAGE_MODEL = 'gemini-3.1-flash-lite-image';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_IMAGE_MODEL}:generateContent`;

/** Gemini handles a handful of reference images well; more only adds latency. */
export const MAX_COMBO_IMAGE_INPUTS = 6;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const SOURCE_FETCH_TIMEOUT_MS = 15_000;
const GEMINI_TIMEOUT_MS = 55_000;

export type ComboImageErrorCode =
  | 'NOT_CONFIGURED'
  | 'NO_SOURCE_IMAGES'
  | 'UPSTREAM_FAILED'
  | 'NO_IMAGE_RETURNED';

export class ComboImageError extends Error {
  constructor(
    public readonly code: ComboImageErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'ComboImageError';
  }
}

export interface GeneratedComboImage {
  data: Buffer;
  mimeType: string;
}

export function isComboImageConfigured(): boolean {
  return !!process.env.GEMINI_API_KEY;
}

/**
 * Cloudinary delivery URLs accept an inline transformation: shrink the source
 * to at most 768px and re-encode as JPEG so the request to Gemini stays small
 * and has a MIME type it accepts. Other hosts are fetched as-is.
 */
export function toModelInputUrl(url: string): string {
  const marker = '/image/upload/';
  if (!url.includes('res.cloudinary.com') || !url.includes(marker)) return url;
  return url.replace(marker, `${marker}c_limit,w_768,h_768,q_auto:good,f_jpg/`);
}

export function buildComboPrompt(
  names: string[],
  photoCount = names.length,
  missingNames: string[] = []
): string {
  const list = names.filter(Boolean).join(', ');
  const extra = missingNames.filter(Boolean);
  return [
    'Create one professional, appetizing food photograph of a restaurant combo set.',
    photoCount > 0
      ? `You get ${photoCount} reference photo(s), one per item of the set. The photos are the ground truth: ` +
        'reproduce every item EXACTLY as it appears in its photo — the same food, the same plate, glass or bowl, the same colours and garnish. ' +
        'Do not replace, reinterpret or "improve" any item, and do not add items that are not in the photos.'
      : '',
    // T3.4 follow-up (2026-12-16): with gemini-3.1-flash-lite-image the names won over the photos
    // when they disagreed (wine names on food photos → clay jugs). Names are now only a weak hint.
    list
      ? `Item names, for context only (if a name and a photo disagree, ALWAYS follow the photo): ${list}.`
      : '',
    extra.length
      ? `These items have no photo; add each one simply and realistically next to the others: ${extra.join(', ')}.`
      : '',
    'Arrange all items together on one table, served as a single set, with the same consistent soft natural lighting,',
    'shot from a slight top-down angle, square composition, shallow depth of field.',
    'Do not add any text, labels, logos, watermarks, prices or people.',
  ]
    .filter(Boolean)
    .join(' ');
}

export async function fetchSourceImage(
  url: string
): Promise<{ data: string; mimeType: string } | null> {
  if (!/^https:\/\//i.test(url)) return null;
  try {
    const res = await fetch(toModelInputUrl(url), {
      signal: AbortSignal.timeout(SOURCE_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const mimeType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(mimeType)) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_SOURCE_BYTES) return null;
    return { data: bytes.toString('base64'), mimeType };
  } catch {
    return null;
  }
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
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
}

/**
 * Generate a combo photo from the component dishes' photos.
 * Throws ComboImageError: NOT_CONFIGURED (no GEMINI_API_KEY), NO_SOURCE_IMAGES
 * (none of the photos could be downloaded), UPSTREAM_FAILED (Gemini error /
 * timeout), NO_IMAGE_RETURNED (Gemini answered without an image, e.g. safety).
 */
export async function generateComboImage({
  imageUrls,
  names,
  missingNames = [],
  instruction = '',
}: {
  imageUrls: string[];
  names: string[];
  /** Dishes of the set that have no photo — described by name only. */
  missingNames?: string[];
  instruction?: string;
}): Promise<GeneratedComboImage> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new ComboImageError('NOT_CONFIGURED', 'GEMINI_API_KEY is not set');
  }

  const sources = (
    await Promise.all(imageUrls.slice(0, MAX_COMBO_IMAGE_INPUTS).map(fetchSourceImage))
  ).filter((s): s is { data: string; mimeType: string } => s !== null);

  if (sources.length === 0) {
    throw new ComboImageError('NO_SOURCE_IMAGES', 'None of the component photos could be loaded');
  }

  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text:
              buildComboPrompt(names, sources.length, missingNames) +
              (instruction ? ` User instructions: ${instruction}` : ''),
          },
          ...sources.flatMap((s, i) => [
            { text: `Reference photo ${i + 1}:` },
            { inline_data: { mime_type: s.mimeType, data: s.data } },
          ]),
        ],
      },
    ],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: '1:1' },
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
    throw new ComboImageError(
      'UPSTREAM_FAILED',
      `Gemini request failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ComboImageError(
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

  throw new ComboImageError(
    'NO_IMAGE_RETURNED',
    `Gemini returned no image${json.promptFeedback?.blockReason ? ` (${json.promptFeedback.blockReason})` : ''}`
  );
}
