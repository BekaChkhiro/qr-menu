/**
 * T3.8 — AI menu import client: failure → errors.* key mapping and the single
 * automatic retry (network error / 5xx only). fetch is injected.
 */

import { describe, it, expect, vi } from 'vitest';
import { importErrorKey, isRetryable, requestImport } from '@/lib/ai/import-request';
import ka from '@/messages/ka/admin.json';
import en from '@/messages/en/admin.json';
import ru from '@/messages/ru/admin.json';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = (status: number) =>
  new Response('<html><body>An error occurred</body></html>', { status, headers: { 'content-type': 'text/html' } });
const fail = (status: number, code: string) => json(status, { success: false, error: { code, message: 'x' } });

describe('importErrorKey', () => {
  it.each([
    [{ status: 502, code: 'AI_GENERATION_FAILED' }, 'aiBusy'],
    [{ status: 422, code: 'IMPORT_PAGE_UNREADABLE' }, 'pageUnreadable'],
    [{ status: 429, code: 'RATE_LIMITED' }, 'rateLimited'],
    [{ status: 503, code: 'AI_NOT_CONFIGURED' }, 'notConfigured'],
    [{ status: 504, code: null }, 'timeout'],
    [{ status: 413, code: null }, 'payloadTooLarge'],
    [{ status: 502, code: null }, 'aiBusy'],
    [{ status: null, code: null, error: new TypeError('Failed to fetch') }, 'offline'],
    [{ status: null, code: null, error: new DOMException('timed out', 'TimeoutError') }, 'timeout'],
    [{ status: 500, code: 'INTERNAL_ERROR' }, 'generic'],
    [{ status: 200, code: null, error: new SyntaxError('bad json') }, 'generic'],
  ])('%j → %s', (failure, key) => {
    expect(importErrorKey(failure)).toBe(key);
  });

  it('every mapped key exists in ka/en/ru', () => {
    for (const messages of [ka, en, ru]) {
      const errors = (messages as { menuImport: { errors: Record<string, string> } }).menuImport.errors;
      for (const key of ['aiBusy', 'timeout', 'payloadTooLarge', 'offline', 'pageUnreadable', 'generic']) {
        expect(errors[key], key).toBeTruthy();
      }
      expect((messages as { menuImport: { progress: Record<string, string> } }).menuImport.progress.retrying).toBeTruthy();
    }
  });

  it('retries network errors and 5xx, never 4xx', () => {
    expect(isRetryable({ status: null, code: null, error: new TypeError('x') })).toBe(true);
    expect(isRetryable({ status: 502, code: 'AI_GENERATION_FAILED' })).toBe(true);
    expect(isRetryable({ status: 504, code: null })).toBe(true);
    expect(isRetryable({ status: 413, code: null })).toBe(false);
    expect(isRetryable({ status: 422, code: 'IMPORT_PAGE_UNREADABLE' })).toBe(false);
    expect(isRetryable({ status: 429, code: 'RATE_LIMITED' })).toBe(false);
  });
});

describe('requestImport', () => {
  const opts = (fetchImpl: typeof fetch, onRetry = vi.fn()) => ({ fetchImpl, onRetry, retryDelayMs: 0 });

  it('returns data on success without retrying', async () => {
    const f = vi.fn().mockResolvedValue(json(200, { success: true, data: { id: 'm1' } }));
    const onRetry = vi.fn();
    expect(await requestImport('/api/x', { method: 'POST' }, opts(f, onRetry))).toEqual({ ok: true, data: { id: 'm1' } });
    expect(f).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('retries once after a network error and succeeds', async () => {
    const f = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json(200, { success: true, data: 1 }));
    const onRetry = vi.fn();
    expect(await requestImport('/api/x', {}, opts(f, onRetry))).toEqual({ ok: true, data: 1 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('retries a 5xx only once, then reports the last failure', async () => {
    const f = vi.fn().mockResolvedValueOnce(fail(502, 'AI_GENERATION_FAILED')).mockResolvedValueOnce(html(504));
    const result = await requestImport('/api/x', {}, opts(f));
    expect(f).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure.status).toBe(504);
      expect(result.failure.code).toBeNull();
      expect(importErrorKey(result.failure)).toBe('timeout');
    }
  });

  it('does not retry a 4xx (Vercel 413 HTML page → payloadTooLarge)', async () => {
    const f = vi.fn().mockResolvedValue(html(413));
    const result = await requestImport('/api/x', {}, opts(f));
    expect(f).toHaveBeenCalledTimes(1);
    expect(!result.ok && importErrorKey(result.failure)).toBe('payloadTooLarge');
  });

  it('retries: 0 never retries (create step)', async () => {
    const f = vi.fn().mockResolvedValue(fail(500, 'INTERNAL_ERROR'));
    await requestImport('/api/x', {}, { fetchImpl: f, retries: 0 });
    expect(f).toHaveBeenCalledTimes(1);
  });
});
