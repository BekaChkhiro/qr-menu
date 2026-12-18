import { aiInstructionSchema } from '@/lib/validations/ai-image';
import { NextRequest } from 'next/server';
import { auth } from '@/lib/auth/auth';
import { handleApiError, createSuccessResponse, createErrorResponse, ERROR_CODES } from '@/lib/api';
import {
  IMPORT_IMAGE_TYPES,
  IMPORT_MAX_INLINE_BYTES,
  IMPORT_MAX_PDF_BYTES,
  IMPORT_MAX_PHOTOS,
  IMPORT_MAX_PHOTO_BYTES,
  IMPORT_PDF_TYPE,
  MenuImportError,
  extractMenuSample,
  isMenuImportConfigured,
  type MenuImportFile,
} from '@/lib/ai/menu-import';
import { importPreviewUrlSchema } from '@/lib/validations/menu-import';
import { aiMenuImportLimiter } from '@/lib/rate-limit';

// Gemini reads a multi-page menu in ~10–30s; give the function room.
export const maxDuration = 60;

const EXTENSION_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  pdf: IMPORT_PDF_TYPE,
};

/** Browsers often send HEIC with an empty type — fall back to the extension. */
function fileMimeType(file: File): string {
  const declared = (file.type || '').toLowerCase();
  if (declared === 'image/jpg') return 'image/jpeg';
  if (declared && declared !== 'application/octet-stream') return declared;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXTENSION_TYPES[ext] ?? declared;
}

type InputError = { code: keyof typeof ERROR_CODES; message: string };

async function readFiles(form: FormData): Promise<MenuImportFile[] | InputError> {
  const entries = form.getAll('files').filter((v): v is File => typeof v !== 'string');
  if (entries.length === 0) {
    return { code: 'VALIDATION_ERROR', message: 'Add at least one photo or a PDF' };
  }
  const typed = entries.map((file) => ({ file, mimeType: fileMimeType(file) }));
  const pdfs = typed.filter((f) => f.mimeType === IMPORT_PDF_TYPE);
  const images = typed.filter((f) => IMPORT_IMAGE_TYPES.includes(f.mimeType));

  if (pdfs.length + images.length !== typed.length) {
    return {
      code: 'INVALID_FILE_TYPE',
      message: 'Only JPG, PNG, WEBP, HEIC photos or one PDF are supported',
    };
  }
  if (pdfs.length > 0 && (pdfs.length > 1 || images.length > 0)) {
    return { code: 'INVALID_FILE_TYPE', message: 'Upload either photos or a single PDF' };
  }
  if (images.length > IMPORT_MAX_PHOTOS) {
    return { code: 'VALIDATION_ERROR', message: `Up to ${IMPORT_MAX_PHOTOS} photos` };
  }
  for (const { file, mimeType } of typed) {
    const max = mimeType === IMPORT_PDF_TYPE ? IMPORT_MAX_PDF_BYTES : IMPORT_MAX_PHOTO_BYTES;
    if (file.size === 0) return { code: 'INVALID_FILE_TYPE', message: `${file.name} is empty` };
    if (file.size > max) {
      return {
        code: 'FILE_TOO_LARGE',
        message: `${file.name} is larger than ${max / (1024 * 1024)}MB`,
      };
    }
  }
  const total = typed.reduce((sum, f) => sum + f.file.size, 0);
  if (total > IMPORT_MAX_INLINE_BYTES) {
    return {
      code: 'FILE_TOO_LARGE',
      message: `The files together must stay under ${IMPORT_MAX_INLINE_BYTES / (1024 * 1024)}MB`,
    };
  }
  return Promise.all(
    typed.map(async ({ file, mimeType }) => ({
      data: Buffer.from(await file.arrayBuffer()),
      mimeType,
    }))
  );
}

/**
 * POST /api/menus/import/preview — T3.6 (all plans).
 * multipart/form-data with `files` (≤5 photos or one PDF), or JSON `{ url }`.
 * Returns a sample of the menu (≤3 categories × ≤5 products). Writes nothing.
 */
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return createErrorResponse(ERROR_CODES.UNAUTHORIZED, 'You must be logged in', 401);
    }
    const userId = session.user.id;

    let files: MenuImportFile[] | undefined;
    let url: string | undefined;
    let instruction = '';
    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData().catch(() => null);
      if (!form) {
        return createErrorResponse(ERROR_CODES.VALIDATION_ERROR, 'Invalid upload', 400);
      }
      instruction = aiInstructionSchema.parse(form.get('instruction') ?? '');
      const result = await readFiles(form);
      if (!Array.isArray(result)) {
        return createErrorResponse(ERROR_CODES[result.code], result.message, 400);
      }
      files = result;
    } else {
      const body = await request.json().catch(() => null);
      const parsed = importPreviewUrlSchema.parse(body);
      url = parsed.url;
      instruction = parsed.instruction;
    }

    if (!isMenuImportConfigured()) {
      return createErrorResponse(
        ERROR_CODES.AI_NOT_CONFIGURED,
        'AI menu import is not configured on this server.',
        503
      );
    }

    const limit = await aiMenuImportLimiter.consume(userId);
    if (!limit.success) {
      return createErrorResponse(
        ERROR_CODES.RATE_LIMITED,
        'Too many AI import attempts. Try again later.',
        429,
        { reset: limit.reset }
      );
    }

    try {
      const sample = await extractMenuSample({ files, url, instruction });
      return createSuccessResponse(sample);
    } catch (err) {
      if (!(err instanceof MenuImportError)) throw err;
      console.error('[menu-import] preview failed:', err.code, err.message);
      switch (err.code) {
        case 'NOT_CONFIGURED':
          return createErrorResponse(ERROR_CODES.AI_NOT_CONFIGURED, err.message, 503);
        case 'URL_BLOCKED':
          return createErrorResponse(
            ERROR_CODES.IMPORT_URL_BLOCKED,
            'This link cannot be used.',
            400
          );
        case 'PAGE_UNREADABLE':
          return createErrorResponse(ERROR_CODES.IMPORT_PAGE_UNREADABLE, err.message, 422);
        case 'NOTHING_FOUND':
          return createErrorResponse(ERROR_CODES.IMPORT_NOTHING_FOUND, 'No menu was found.', 422);
        default:
          return createErrorResponse(
            ERROR_CODES.AI_GENERATION_FAILED,
            'The AI could not read the menu right now. Try again.',
            502
          );
      }
    }
  } catch (error) {
    return handleApiError(error);
  }
}
