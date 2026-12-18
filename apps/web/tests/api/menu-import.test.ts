/**
 * T3.6 — AI menu import routes.
 *   POST /api/menus/import/preview — files (multipart) or { url } → sample JSON
 *   POST /api/menus/import/create  — sample → DRAFT menu in one transaction
 * Gemini, DNS and the page fetch are mocked (fetch stub); lib/ai/menu-import
 * and lib/ai/safe-fetch run for real. Prisma is mocked.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { createMockUser, createMockSession, createMockRequest, resetIdCounter } from './setup';

const { mockPrisma, mockTx, mockAuth, mockConsume, mockLookup, mockLog } = vi.hoisted(() => {
  const mockTx = {
    menu: { create: vi.fn() },
    category: { create: vi.fn() },
    product: { createMany: vi.fn() },
  };
  return {
    mockTx,
    mockPrisma: {
      user: { findUnique: vi.fn() },
      menu: { findUnique: vi.fn() },
      $transaction: vi.fn(async (fn: (tx: typeof mockTx) => unknown) => fn(mockTx)),
    },
    mockAuth: vi.fn(),
    mockConsume: vi.fn(),
    mockLookup: vi.fn(),
    mockLog: vi.fn(),
  };
});

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('@/lib/auth/auth', () => ({ auth: () => mockAuth() }));
vi.mock('@/lib/rate-limit', () => ({ aiMenuImportLimiter: { consume: mockConsume } }));
vi.mock('@/lib/activity/log', () => ({ logActivity: mockLog }));
vi.mock('node:dns/promises', () => ({ lookup: mockLookup, default: { lookup: mockLookup } }));

import { POST as preview } from '@/app/api/menus/import/preview/route';
import { POST as create } from '@/app/api/menus/import/create/route';

const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent';
const PREVIEW_URL = 'http://localhost/api/menus/import/preview';
const CREATE_URL = 'http://localhost/api/menus/import/create';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = { success: boolean; data?: any; error?: { code: string; message: string } };
const readJson = (res: Response) => res.json() as Promise<Body>;

function geminiAnswer(data: unknown) {
  return new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );
}

const bigSample = {
  menuName: 'კაფე ლინვილი',
  categories: Array.from({ length: 5 }, (_, c) => ({
    nameKa: `კატეგორია ${c}`,
    products: Array.from({ length: 8 }, (_, p) => ({ nameKa: `კერძი ${c}.${p}`, price: 10 + p })),
  })),
};

/** Duck-typed multipart request: the route only needs headers + formData(). */
function multipartRequest(
  files: Array<{ name: string; type: string; size?: number }>
): NextRequest {
  const entries = files.map((f) => ({
    name: f.name,
    type: f.type,
    size: f.size ?? 1024,
    arrayBuffer: async () => new TextEncoder().encode(`bytes-of-${f.name}`).buffer,
  }));
  return {
    headers: new Headers({ 'content-type': 'multipart/form-data; boundary=x' }),
    formData: async () => ({
      get: () => null,
      getAll: (key: string) => (key === 'files' ? entries : []),
    }),
  } as unknown as NextRequest;
}

describe('POST /api/menus/import/preview', () => {
  const user = createMockUser({ plan: 'FREE' });
  const fetchMock = vi.fn();
  const originalKey = process.env.GEMINI_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    resetIdCounter();
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    vi.stubGlobal('fetch', fetchMock);
    mockAuth.mockResolvedValue(createMockSession(user));
    mockConsume.mockResolvedValue({ success: true, remaining: 9, reset: Date.now() + 1000 });
    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    process.env.GEMINI_API_KEY = originalKey;
  });

  it('401 without a session', async () => {
    mockAuth.mockResolvedValue(null);
    const res = await preview(
      createMockRequest(PREVIEW_URL, { method: 'POST', body: { url: 'https://x.ge' } })
    );
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes validated instructions for both file and link extraction', async () => {
    fetchMock.mockResolvedValue(geminiAnswer(bigSample));
    const request = multipartRequest([{ name: 'menu.jpg', type: 'image/jpeg' }]);
    const originalForm = await request.formData();
    request.formData = async () =>
      ({ ...originalForm, get: () => 'Focus on drinks' }) as unknown as FormData;
    expect((await preview(request)).status).toBe(200);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).contents[0].parts.at(-1).text).toContain(
      'Focus on drinks'
    );
    fetchMock.mockClear();
    const invalid = await preview(
      createMockRequest(PREVIEW_URL, {
        method: 'POST',
        body: { url: 'https://x.ge', instruction: 'x'.repeat(2001) },
      })
    );
    expect(invalid.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('photos: sends them inline to gemini-3.5-flash-lite with a JSON schema and returns a 3×5 sample', async () => {
    fetchMock.mockResolvedValue(geminiAnswer(bigSample));
    const res = await preview(
      multipartRequest([
        { name: 'page1.jpg', type: 'image/jpeg' },
        { name: 'page2.HEIC', type: '' },
      ])
    );
    const json = await readJson(res);
    expect(res.status).toBe(200);
    expect(json.data!.menuName).toBe('კაფე ლინვილი');
    expect(json.data!.categories).toHaveLength(3);
    expect(json.data!.categories.every((c) => c.products.length === 5)).toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(GEMINI_URL);
    expect(init.headers['x-goog-api-key']).toBe('test-gemini-key');
    const body = JSON.parse(init.body);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseSchema.properties.categories.maxItems).toBe(3);
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'low' });
    const parts = body.contents[0].parts;
    expect(parts[1].inline_data.mime_type).toBe('image/jpeg');
    expect(parts[2].inline_data.mime_type).toBe('image/heic');
    expect(Buffer.from(parts[1].inline_data.data, 'base64').toString()).toBe('bytes-of-page1.jpg');
    expect(mockConsume).toHaveBeenCalledWith(user.id);
  });

  it('PDF: one PDF is accepted', async () => {
    fetchMock.mockResolvedValue(geminiAnswer(bigSample));
    const res = await preview(multipartRequest([{ name: 'menu.pdf', type: 'application/pdf' }]));
    expect(res.status).toBe(200);
    const parts = JSON.parse(fetchMock.mock.calls[0][1].body).contents[0].parts;
    expect(parts[1].inline_data.mime_type).toBe('application/pdf');
  });

  it.each([
    [[{ name: 'menu.gif', type: 'image/gif' }], 'INVALID_FILE_TYPE'],
    [
      [
        { name: 'a.pdf', type: 'application/pdf' },
        { name: 'b.jpg', type: 'image/jpeg' },
      ],
      'INVALID_FILE_TYPE',
    ],
    [
      Array.from({ length: 6 }, (_, i) => ({ name: `${i}.jpg`, type: 'image/jpeg' })),
      'VALIDATION_ERROR',
    ],
    [[{ name: 'big.jpg', type: 'image/jpeg', size: 9 * 1024 * 1024 }], 'FILE_TOO_LARGE'],
    [[{ name: 'big.pdf', type: 'application/pdf', size: 16 * 1024 * 1024 }], 'FILE_TOO_LARGE'],
    [[], 'VALIDATION_ERROR'],
  ])('rejects bad uploads %#', async (files, code) => {
    const res = await preview(multipartRequest(files));
    const json = await readJson(res);
    expect(res.status).toBe(400);
    expect(json.error!.code).toBe(code);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockConsume).not.toHaveBeenCalled();
  });

  it('link: fetches the page safely and sends its text (no scripts) to Gemini', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          '<title>Café Linville</title><script>steal()</script><li>ხინკალი 1.20 ₾</li><li>ჩაქაფული 25 ₾</li>',
          {
            headers: { 'content-type': 'text/html' },
          }
        )
      )
      .mockResolvedValueOnce(geminiAnswer(bigSample));
    const res = await preview(
      createMockRequest(PREVIEW_URL, { method: 'POST', body: { url: 'cafelinville.ge/menu' } })
    );
    expect(res.status).toBe(200);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://cafelinville.ge/menu');
    const parts = JSON.parse(fetchMock.mock.calls[1][1].body).contents[0].parts;
    expect(parts[1].text).toContain('ხინკალი 1.20 ₾');
    expect(parts[1].text).not.toContain('steal');
  });

  it('link: a private address is refused before any fetch', async () => {
    const res = await preview(
      createMockRequest(PREVIEW_URL, {
        method: 'POST',
        body: { url: 'http://169.254.169.254/latest' },
      })
    );
    const json = await readJson(res);
    expect(res.status).toBe(400);
    expect(json.error!.code).toBe('IMPORT_URL_BLOCKED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('link: an unreadable page → 422 IMPORT_PAGE_UNREADABLE', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('%PDF', { headers: { 'content-type': 'application/pdf' } })
    );
    const res = await preview(
      createMockRequest(PREVIEW_URL, {
        method: 'POST',
        body: { url: 'https://cafelinville.ge/menu.pdf' },
      })
    );
    expect(res.status).toBe(422);
    expect((await readJson(res)).error!.code).toBe('IMPORT_PAGE_UNREADABLE');
  });

  it('nothing recognised → 422 IMPORT_NOTHING_FOUND', async () => {
    fetchMock.mockResolvedValue(geminiAnswer({ categories: [] }));
    const res = await preview(multipartRequest([{ name: 'cat.png', type: 'image/png' }]));
    expect(res.status).toBe(422);
    expect((await readJson(res)).error!.code).toBe('IMPORT_NOTHING_FOUND');
  });

  it('retries once without thinkingConfig when the model rejects it', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response('{"error":{"message":"Unknown field thinking_level"}}', { status: 400 })
      )
      .mockResolvedValueOnce(geminiAnswer(bigSample));
    const res = await preview(multipartRequest([{ name: 'a.png', type: 'image/png' }]));
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(fetchMock.mock.calls[1][1].body).generationConfig.thinkingConfig
    ).toBeUndefined();
  });

  it('Gemini error → 502 AI_GENERATION_FAILED', async () => {
    fetchMock.mockResolvedValue(new Response('boom', { status: 500 }));
    const res = await preview(multipartRequest([{ name: 'a.png', type: 'image/png' }]));
    expect(res.status).toBe(502);
    expect((await readJson(res)).error!.code).toBe('AI_GENERATION_FAILED');
  });

  it('503 AI_NOT_CONFIGURED without a key, before the rate limit', async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await preview(multipartRequest([{ name: 'a.png', type: 'image/png' }]));
    expect(res.status).toBe(503);
    expect((await readJson(res)).error!.code).toBe('AI_NOT_CONFIGURED');
    expect(mockConsume).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('429 when the hourly limit is used up', async () => {
    mockConsume.mockResolvedValue({ success: false, remaining: 0, reset: Date.now() + 1000 });
    const res = await preview(multipartRequest([{ name: 'a.png', type: 'image/png' }]));
    expect(res.status).toBe(429);
    expect((await readJson(res)).error!.code).toBe('RATE_LIMITED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('400 for a URL with a bad scheme', async () => {
    const res = await preview(
      createMockRequest(PREVIEW_URL, { method: 'POST', body: { url: 'file:///etc/passwd' } })
    );
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/menus/import/create', () => {
  const post = (body: unknown) => create(createMockRequest(CREATE_URL, { method: 'POST', body }));

  const sample = (cats: number, prods: number) => ({
    name: 'კაფე ლინვილი',
    categories: Array.from({ length: cats }, (_, c) => ({
      nameKa: `კატეგორია ${c}`,
      nameEn: c === 0 ? 'Salads' : null,
      products: Array.from({ length: prods }, (_, p) => ({
        nameKa: `კერძი ${c}.${p}`,
        price: p === 0 ? null : 12.5,
      })),
    })),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetIdCounter();
    const user = createMockUser({ plan: 'FREE' });
    mockAuth.mockResolvedValue(createMockSession(user));
    mockPrisma.user.findUnique.mockResolvedValue({ ...user, _count: { menus: 0 } });
    mockPrisma.menu.findUnique.mockResolvedValue(null);
    mockTx.menu.create.mockResolvedValue({ id: 'menu-new', name: 'კაფე ლინვილი' });
    let n = 0;
    mockTx.category.create.mockImplementation(async () => ({ id: `cat-${++n}` }));
    mockTx.product.createMany.mockResolvedValue({ count: 5 });
  });

  it('FREE: a full 3×5 sample fits and creates a DRAFT menu with sorted rows in one transaction', async () => {
    const res = await post(sample(3, 5));
    const json = await readJson(res);
    expect(res.status).toBe(201);
    expect(json.data).toEqual({ id: 'menu-new' });
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);

    const menuData = mockTx.menu.create.mock.calls[0][0].data;
    expect(menuData).toMatchObject({
      name: 'კაფე ლინვილი',
      nameKa: 'კაფე ლინვილი',
      status: 'DRAFT',
    });
    // Georgian name transliterated for the slug.
    expect(menuData.slug).toBe('kafe-linvili');

    expect(mockTx.category.create).toHaveBeenCalledTimes(3);
    expect(mockTx.category.create.mock.calls[1][0].data).toMatchObject({
      menuId: 'menu-new',
      nameKa: 'კატეგორია 1',
      sortOrder: 1,
    });
    expect(mockTx.category.create.mock.calls[0][0].data.nameEn).toBe('Salads');

    const rows = mockTx.product.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ categoryId: 'cat-1', nameKa: 'კერძი 0.0', sortOrder: 0 });
    expect(String(rows[0].price)).toBe('0'); // null price → 0
    expect(String(rows[1].price)).toBe('12.5');
    expect(rows[4].sortOrder).toBe(4);
    expect(mockLog).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'MENU_CREATED', menuId: 'menu-new' })
    );
  });

  it('picks the next free slug when the base is taken', async () => {
    mockPrisma.menu.findUnique.mockResolvedValueOnce({ id: 'other' }).mockResolvedValueOnce(null);
    await post(sample(1, 1));
    expect(mockTx.menu.create.mock.calls[0][0].data.slug).toBe('kafe-linvili-2');
  });

  it('FREE: 403 when the menu limit is reached', async () => {
    const user = createMockUser({ plan: 'FREE' });
    mockPrisma.user.findUnique.mockResolvedValue({ ...user, _count: { menus: 1 } });
    const res = await post(sample(1, 1));
    expect(res.status).toBe(403);
    expect((await readJson(res)).error!.code).toBe('PLAN_LIMIT_REACHED');
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects more than the sample size (3 categories × 5 products)', async () => {
    expect((await post(sample(4, 1))).status).toBe(400);
    expect((await post(sample(1, 6))).status).toBe(400);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('400 for an empty name or no categories', async () => {
    expect((await post({ ...sample(1, 1), name: '  ' })).status).toBe(400);
    expect((await post({ name: 'x', categories: [] })).status).toBe(400);
  });

  it('401 without a session', async () => {
    mockAuth.mockResolvedValue(null);
    expect((await post(sample(1, 1))).status).toBe(401);
  });
});
