// T3.6 — AI onboarding: read a paper menu (photos / PDF) or a menu web page
// with Gemini (MENU_IMPORT_MODEL) and return a SAMPLE of it — at most
// 3 categories × 5 products — so a new owner sees their own dishes in the
// product within seconds. Plain REST via fetch, like lib/ai/combo-image.ts.

import { z } from 'zod';
import { SafeFetchError, fetchPublicHtml, htmlToText } from './safe-fetch';

/**
 * Extraction model. gemini-2.5-flash is deprecated (auto-routed to
 * 3.5-flash-lite since 2026-12-01), so we name the successor directly.
 */
export const MENU_IMPORT_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MENU_IMPORT_MODEL}:generateContent`;
/** Extraction, not reasoning: keep (billed) thinking tokens low. */
const THINKING_CONFIG = { thinkingLevel: 'low' } as const;
const GEMINI_TIMEOUT_MS = 50_000;

export const SAMPLE_MAX_CATEGORIES = 3;
export const SAMPLE_MAX_PRODUCTS = 5;

export const IMPORT_MAX_PHOTOS = 5;
export const IMPORT_MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const IMPORT_MAX_PDF_BYTES = 15 * 1024 * 1024;
/**
 * Gemini rejects requests over 20MB; inline data is base64 (+33%), so the raw
 * bytes of all files together must stay under ~14MB.
 */
export const IMPORT_MAX_INLINE_BYTES = 14 * 1024 * 1024;
export const IMPORT_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
];
export const IMPORT_PDF_TYPE = 'application/pdf';

export type MenuImportErrorCode =
  | 'NOT_CONFIGURED'
  | 'URL_BLOCKED'
  | 'PAGE_UNREADABLE'
  | 'NOTHING_FOUND'
  | 'UPSTREAM_FAILED';

export class MenuImportError extends Error {
  constructor(
    public readonly code: MenuImportErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'MenuImportError';
  }
}

export function isMenuImportConfigured(): boolean {
  return !!process.env.GEMINI_API_KEY;
}

// ── Sample shape ───────────────────────────────────────────────────────────

export interface MenuSampleProduct {
  nameKa: string;
  nameEn?: string;
  nameRu?: string;
  descriptionKa?: string;
  price: number | null;
}

export interface MenuSampleCategory {
  nameKa: string;
  nameEn?: string;
  nameRu?: string;
  products: MenuSampleProduct[];
}

export interface MenuSample {
  menuName?: string;
  currency?: string;
  categories: MenuSampleCategory[];
}

/** Lenient model-output schema: anything odd becomes undefined, never a throw. */
const optText = (max: number) =>
  z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : ''))
    .transform((v) => (v ? v : undefined));

const priceValue = z.unknown().transform((v): number | null => {
  const n =
    typeof v === 'number'
      ? v
      : typeof v === 'string' && /\d/.test(v)
        ? Number(v.replace(/[^\d.,]/g, '').replace(',', '.'))
        : NaN;
  if (!Number.isFinite(n) || n < 0 || n >= 100_000_000) return null;
  return Math.round(n * 100) / 100;
});

const rawProduct = z.object({
  nameKa: optText(100),
  nameEn: optText(100),
  nameRu: optText(100),
  descriptionKa: optText(500),
  price: priceValue,
});

const rawCategory = z.object({
  nameKa: optText(100),
  nameEn: optText(100),
  nameRu: optText(100),
  products: z.array(z.unknown()).catch([]).default([]),
});

const rawSample = z.object({
  menuName: optText(100),
  currency: optText(10),
  categories: z.array(z.unknown()).catch([]).default([]),
});

/**
 * Validate the model's JSON and cut it down to the sample size. Rows without
 * any name are dropped; a missing KA name falls back to EN/RU (KA is required
 * in the DB). Categories left without products are dropped. Throws
 * MenuImportError('NOTHING_FOUND') when nothing usable remains.
 */
export function parseMenuSample(raw: unknown): MenuSample {
  const parsed = rawSample.safeParse(raw);
  if (!parsed.success) {
    throw new MenuImportError('NOTHING_FOUND', 'The AI answer had no menu in it');
  }

  const categories: MenuSampleCategory[] = [];
  for (const rc of parsed.data.categories) {
    if (categories.length >= SAMPLE_MAX_CATEGORIES) break;
    const c = rawCategory.safeParse(rc);
    if (!c.success) continue;
    const products: MenuSampleProduct[] = [];
    for (const rp of c.data.products) {
      if (products.length >= SAMPLE_MAX_PRODUCTS) break;
      const p = rawProduct.safeParse(rp);
      if (!p.success) continue;
      const nameKa = p.data.nameKa ?? p.data.nameEn ?? p.data.nameRu;
      if (!nameKa) continue;
      products.push(
        stripUndefined({
          nameKa,
          nameEn: p.data.nameEn,
          nameRu: p.data.nameRu,
          descriptionKa: p.data.descriptionKa,
          price: p.data.price,
        })
      );
    }
    const nameKa = c.data.nameKa ?? c.data.nameEn ?? c.data.nameRu;
    if (!nameKa || products.length === 0) continue;
    categories.push(
      stripUndefined({ nameKa, nameEn: c.data.nameEn, nameRu: c.data.nameRu, products })
    );
  }

  if (categories.length === 0) {
    throw new MenuImportError('NOTHING_FOUND', 'No dishes were found');
  }
  return stripUndefined({
    menuName: parsed.data.menuName,
    currency: parsed.data.currency,
    categories,
  });
}

function stripUndefined<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

// ── Gemini call ────────────────────────────────────────────────────────────

const nameProps = {
  nameKa: { type: 'STRING' },
  nameEn: { type: 'STRING', nullable: true },
  nameRu: { type: 'STRING', nullable: true },
};

export const MENU_SAMPLE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    menuName: { type: 'STRING', nullable: true },
    currency: { type: 'STRING', nullable: true },
    categories: {
      type: 'ARRAY',
      maxItems: SAMPLE_MAX_CATEGORIES,
      items: {
        type: 'OBJECT',
        properties: {
          ...nameProps,
          products: {
            type: 'ARRAY',
            maxItems: SAMPLE_MAX_PRODUCTS,
            items: {
              type: 'OBJECT',
              properties: {
                ...nameProps,
                descriptionKa: { type: 'STRING', nullable: true },
                price: { type: 'NUMBER', nullable: true },
              },
              required: ['nameKa', 'price'],
            },
          },
        },
        required: ['nameKa', 'products'],
      },
    },
  },
  required: ['categories'],
} as const;

export function buildMenuImportPrompt(source: 'files' | 'page'): string {
  return [
    source === 'files'
      ? 'The attached photos or PDF show a restaurant or café menu.'
      : 'The text below was taken from a restaurant or café menu web page. Lines after "--- STRUCTURED DATA ---" were recovered from the page\'s embedded data (one item per line: name — description — price); use them when the visible text has no menu.',
    `Extract a SHORT SAMPLE of the menu, not the whole menu: choose the ${SAMPLE_MAX_CATEGORIES} most representative categories`,
    `and up to ${SAMPLE_MAX_PRODUCTS} products in each.`,
    'Keep the original dish and category names exactly as written. If the menu is in Georgian, put the names in nameKa.',
    'If the menu is not in Georgian, put a natural Georgian translation in nameKa and keep the original name',
    'in nameEn (English or any Latin-script language) or nameRu (Russian).',
    'descriptionKa is a short description in Georgian only when the menu shows one; otherwise null.',
    'price is the plain number of the main price (no currency sign); use null when no price is shown.',
    'currency is the currency symbol or code printed on the menu, if any. menuName is the venue or menu name, if shown.',
    'Never invent dishes that are not on the menu. If there is no menu at all, return an empty categories list.',
  ].join(' ');
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
}

export interface MenuImportFile {
  data: Buffer;
  mimeType: string;
}

/**
 * Extract a sample menu from uploaded files (images / one PDF) or a URL.
 * Throws MenuImportError: NOT_CONFIGURED, URL_BLOCKED, PAGE_UNREADABLE,
 * NOTHING_FOUND (no menu recognised), UPSTREAM_FAILED (Gemini error/timeout).
 */
export async function extractMenuSample({
  files,
  url,
  instruction = '',
}: {
  files?: MenuImportFile[];
  url?: string;
  instruction?: string;
}): Promise<MenuSample> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new MenuImportError('NOT_CONFIGURED', 'GEMINI_API_KEY is not set');

  let parts: unknown[];
  if (files && files.length > 0) {
    parts = [
      { text: buildMenuImportPrompt('files') },
      ...files.map((f) => ({
        inline_data: { mime_type: f.mimeType, data: f.data.toString('base64') },
      })),
    ];
  } else if (url) {
    let text: string;
    try {
      const page = await fetchPublicHtml(url);
      text = htmlToText(page.html);
    } catch (err) {
      if (err instanceof SafeFetchError) throw new MenuImportError(err.code, err.message);
      throw err;
    }
    // Visible text and structured data (appended only when ≥20 chars) are both empty-ish.
    if (text.length < 20) {
      throw new MenuImportError('PAGE_UNREADABLE', 'The page has no readable text');
    }
    parts = [{ text: buildMenuImportPrompt('page') }, { text: `--- PAGE TEXT ---\n${text}` }];
  } else {
    throw new MenuImportError('NOTHING_FOUND', 'Nothing to import');
  }

  if (instruction)
    parts.push({
      text: `Owner instructions for this extraction (keep the output schema, sample limits and source facts): ${instruction}`,
    });

  const signal = AbortSignal.timeout(GEMINI_TIMEOUT_MS);
  const call = (withThinking: boolean) =>
    fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: MENU_SAMPLE_RESPONSE_SCHEMA,
          temperature: 0.2,
          ...(withThinking ? { thinkingConfig: THINKING_CONFIG } : {}),
        },
      }),
      signal,
    });

  let res: Response;
  try {
    res = await call(true);
    if (res.status === 400) {
      // If the model rejects the thinking setting, retry once without it
      // rather than failing the owner's import.
      const detail = await res
        .clone()
        .text()
        .catch(() => '');
      if (/thinking/i.test(detail)) {
        console.warn('[menu-import] thinkingConfig rejected, retrying without it');
        res = await call(false);
      }
    }
  } catch (err) {
    throw new MenuImportError(
      'UPSTREAM_FAILED',
      `Gemini request failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new MenuImportError(
      'UPSTREAM_FAILED',
      `Gemini responded ${res.status}: ${detail.slice(0, 300)}`
    );
  }

  const json = (await res.json().catch(() => ({}))) as GeminiResponse;
  const text = (json.candidates ?? [])
    .flatMap((c) => c.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('')
    .trim()
    .replace(/^```(?:json)?\s*|\s*```$/g, '');
  if (!text) {
    throw new MenuImportError(
      'NOTHING_FOUND',
      `Gemini returned no answer${json.promptFeedback?.blockReason ? ` (${json.promptFeedback.blockReason})` : ''}`
    );
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new MenuImportError('UPSTREAM_FAILED', 'Gemini returned invalid JSON');
  }
  return parseMenuSample(data);
}
