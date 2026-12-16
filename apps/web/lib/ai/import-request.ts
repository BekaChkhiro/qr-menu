// T3.8 — client side of the AI menu import: one request helper with a single
// automatic retry, and a pure mapping from any failure (server code, bare HTTP
// status from a proxy such as Vercel's 504/413 HTML pages, or a thrown fetch
// exception) to a `admin.menuImport.errors.*` key. Client-safe: no node imports.

/** Server error codes → errors.* keys. */
export const IMPORT_ERROR_KEYS: Record<string, string> = {
  INVALID_FILE_TYPE: 'unsupportedFile',
  FILE_TOO_LARGE: 'fileTooLarge',
  IMPORT_URL_BLOCKED: 'urlBlocked',
  IMPORT_PAGE_UNREADABLE: 'pageUnreadable',
  IMPORT_NOTHING_FOUND: 'nothingFound',
  RATE_LIMITED: 'rateLimited',
  AI_NOT_CONFIGURED: 'notConfigured',
  PLAN_LIMIT_REACHED: 'planLimit',
  AI_GENERATION_FAILED: 'aiBusy',
};

export interface ImportFailure {
  /** HTTP status, or null when no response arrived (network error). */
  status: number | null;
  /** `error.code` from a JSON error body, when there was one. */
  code: string | null;
  /** The thrown exception (fetch / JSON parse), if any. */
  error?: unknown;
}

export type ImportResult<T> = { ok: true; data: T } | { ok: false; failure: ImportFailure };

function errorName(error: unknown): string {
  return error && typeof error === 'object' && 'name' in error ? String((error as { name: unknown }).name) : '';
}

function isTimeoutError(error: unknown): boolean {
  const name = errorName(error);
  return name === 'TimeoutError' || name === 'AbortError';
}

/** fetch() rejects with a TypeError when the connection fails. */
function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError || errorName(error) === 'TypeError';
}

/** Which errors.* key explains this failure. `generic` is the last resort. */
export function importErrorKey(failure: ImportFailure): string {
  const { status, code, error } = failure;
  if (code && IMPORT_ERROR_KEYS[code]) return IMPORT_ERROR_KEYS[code];
  if (status === 413) return 'payloadTooLarge';
  if (status === 504 || status === 408 || isTimeoutError(error)) return 'timeout';
  if (status === 429) return 'rateLimited';
  if (status === 502 || status === 503) return 'aiBusy';
  if (status === null && isNetworkError(error)) return 'offline';
  return 'generic';
}

/** Retry once on a dropped connection or a 5xx; never on 4xx. */
export function isRetryable(failure: ImportFailure): boolean {
  if (failure.status === null) return isNetworkError(failure.error);
  return failure.status >= 500;
}

async function attempt<T>(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<ImportResult<T>> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch (error) {
    return { ok: false, failure: { status: null, code: null, error } };
  }
  let json: { success?: boolean; data?: T; error?: { code?: string } } | null = null;
  let parseError: unknown;
  try {
    json = await res.json();
  } catch (error) {
    parseError = error;
  }
  if (res.ok && json?.success) return { ok: true, data: json.data as T };
  return {
    ok: false,
    failure: { status: res.status, code: json?.error?.code ?? null, ...(parseError ? { error: parseError } : {}) },
  };
}

export interface RequestImportOptions {
  /** Automatic retries on a retryable failure (default 1). */
  retries?: number;
  /** Pause before a retry, ms (default 1000). */
  retryDelayMs?: number;
  /** Called right before a retry, e.g. to show "retrying…". */
  onRetry?: (failure: ImportFailure) => void;
  fetchImpl?: typeof fetch;
}

/** POST/GET an import endpoint; resolves (never throws) with data or a failure. */
export async function requestImport<T>(
  url: string,
  init: RequestInit,
  { retries = 1, retryDelayMs = 1000, onRetry, fetchImpl = fetch }: RequestImportOptions = {}
): Promise<ImportResult<T>> {
  for (let tries = 0; ; tries++) {
    const result = await attempt<T>(fetchImpl, url, init);
    if (result.ok || tries >= retries || !isRetryable(result.failure)) return result;
    onRetry?.(result.failure);
    if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
  }
}
