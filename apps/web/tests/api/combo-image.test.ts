/**
 * T3.4 — POST /api/menus/:id/products/combo-image: PRO-only AI combo photo
 * from the component dishes' photos. Gemini (fetch) and Cloudinary are mocked;
 * the route and lib/ai/combo-image.ts run for real.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createMockUser,
  createMockSession,
  createMockMenu,
  createMockRequest,
  createRouteContext,
  parseJsonResponse,
  resetIdCounter,
} from './setup';

const { mockPrisma, mockAuth, mockUpload, mockConsume } = vi.hoisted(() => ({
  mockPrisma: {
    menu: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    product: { findMany: vi.fn() },
    aiImage: { findFirst: vi.fn(), create: vi.fn() },
  },
  mockAuth: vi.fn(),
  mockUpload: vi.fn(),
  mockConsume: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ prisma: mockPrisma }));
vi.mock('@/lib/auth/auth', () => ({ auth: () => mockAuth() }));
vi.mock('@/lib/cloudinary', () => ({
  uploadImage: mockUpload,
  isCloudinaryConfigured: () => true,
}));
vi.mock('@/lib/rate-limit', () => ({
  aiComboImageLimiter: { consume: mockConsume },
}));

import { POST } from '@/app/api/menus/[id]/products/combo-image/route';

const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-image:generateContent';

describe('POST /api/menus/:id/products/combo-image', () => {
  const pro = createMockUser({ plan: 'PRO' });
  const menu = createMockMenu({ userId: pro.id });
  const url = `http://localhost/api/menus/${menu.id}/products/combo-image`;
  const ctx = () => createRouteContext({ id: menu.id });
  const post = (body: unknown) => POST(createMockRequest(url, { method: 'POST', body }), ctx());

  const dishes = [
    {
      id: 'p1',
      nameKa: 'ხაჭაპური აჭარული',
      nameEn: 'Adjarian khachapuri',
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/khachapuri.jpg',
    },
    {
      id: 'p2',
      nameKa: 'თარხუნის ლიმონათი',
      nameEn: null,
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/tarkhun.jpg',
    },
  ];

  const fetchMock = vi.fn();
  const originalKey = process.env.GEMINI_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    resetIdCounter();
    mockPrisma.aiImage.findFirst.mockResolvedValue(null);
    mockPrisma.aiImage.create.mockImplementation(async ({ data }) => ({
      id: 'new-image',
      ...data,
    }));
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    vi.stubGlobal('fetch', fetchMock);
    mockAuth.mockResolvedValue(createMockSession(pro));
    mockPrisma.menu.findFirst.mockResolvedValue({ id: menu.id });
    mockPrisma.user.findUnique.mockResolvedValue({ plan: 'PRO' });
    mockPrisma.product.findMany.mockResolvedValue(dishes);
    mockConsume.mockResolvedValue({ success: true, remaining: 19, reset: Date.now() + 1000 });
    mockUpload.mockResolvedValue({
      url: 'https://res.cloudinary.com/demo/image/upload/v2/combo.png',
      publicId: 'combo',
    });
    fetchMock.mockImplementation(async (input: string) => {
      if (input === GEMINI_URL) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: 'Here is your combo' },
                    {
                      inlineData: {
                        mimeType: 'image/png',
                        data: Buffer.from('PNGDATA').toString('base64'),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalKey;
  });

  it('rejects missing/foreign images before any paid request', async () => {
    const response = await post({ parentId: 'foreign-image', instruction: 'White plate only' });
    expect(response.status).toBe(404);
    expect(mockPrisma.aiImage.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'foreign-image',
        menuId: menu.id,
        kind: 'COMBO',
        menu: { userId: pro.id },
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockPrisma.aiImage.create).not.toHaveBeenCalled();
  });

  it('requires an instruction for edits and rejects overly long instructions', async () => {
    expect((await post({ parentId: 'old-image', instruction: '  ' })).status).toBe(400);
    expect(
      (await post({ ...{ componentIds: ['p1', 'p2'] }, instruction: 'x'.repeat(2001) })).status
    ).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('edits only the stored source and retains the parent/version/instruction', async () => {
    const parentUrl = 'https://res.cloudinary.com/demo/image/upload/v2/old.png';
    mockPrisma.aiImage.findFirst.mockResolvedValue({ id: 'old-image', url: parentUrl });
    const response = await post({
      parentId: 'old-image',
      instruction: 'Change only the plate to white',
    });
    expect(response.status).toBe(200);
    const sent = JSON.parse(fetchMock.mock.calls.find(([u]) => u === GEMINI_URL)![1].body);
    expect(sent.contents[0].parts[0].text).toContain('Change ONLY');
    expect(sent.contents[0].parts[0].text).toContain('Change only the plate to white');
    expect(
      sent.contents[0].parts.filter((p: { inline_data?: unknown }) => p.inline_data)
    ).toHaveLength(1);
    expect(fetchMock.mock.calls.filter(([u]) => u !== GEMINI_URL)).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/old.png');
    expect(mockPrisma.aiImage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        menuId: menu.id,
        kind: 'COMBO',
        parentId: 'old-image',
        prompt: 'Change only the plate to white',
      }),
    });
  });

  it('sends generation instructions and saves the result even before form save', async () => {
    const response = await post({
      ...{ componentIds: ['p1', 'p2'] },
      instruction: 'Use a warm wooden table',
    });
    expect(response.status).toBe(200);
    const sent = JSON.parse(fetchMock.mock.calls.find(([u]) => u === GEMINI_URL)![1].body);
    expect(sent.contents[0].parts[0].text).toContain('Use a warm wooden table');
    expect(mockPrisma.aiImage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        menuId: menu.id,
        kind: 'COMBO',
        prompt: 'Use a warm wooden table',
        parentId: undefined,
      }),
    });
  });

  it('never falls back to generating a new scene if the edit source fails', async () => {
    mockPrisma.aiImage.findFirst.mockResolvedValue({
      id: 'old-image',
      url: 'https://res.cloudinary.com/demo/image/upload/v2/old.png',
    });
    fetchMock.mockResolvedValue(new Response('missing', { status: 404 }));
    const response = await post({ parentId: 'old-image', instruction: 'Change the plate' });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(fetchMock.mock.calls.some(([u]) => u === GEMINI_URL)).toBe(false);
    expect(mockPrisma.aiImage.create).not.toHaveBeenCalled();
  });

  it('401 without a session', async () => {
    mockAuth.mockResolvedValue(null);
    const res = await post({ componentIds: ['p1', 'p2'] });
    expect(res.status).toBe(401);
  });

  it('404 for a menu the user does not own (query filters by userId)', async () => {
    mockPrisma.menu.findFirst.mockResolvedValue(null);
    const res = await post({ componentIds: ['p1', 'p2'] });
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(404);
    expect(body).toMatchObject({ success: false, error: { code: 'MENU_NOT_FOUND' } });
    expect(mockPrisma.menu.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: menu.id, userId: pro.id } })
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['FREE', 'STARTER'] as const)('403 on %s', async (plan) => {
    mockPrisma.user.findUnique.mockResolvedValue({ plan });
    const res = await post({ componentIds: ['p1', 'p2'] });
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(403);
    expect(body).toMatchObject({ error: { code: 'FEATURE_NOT_AVAILABLE' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('400 when fewer than 2 components are sent', async () => {
    const res = await post({ componentIds: ['p1'] });
    expect(res.status).toBe(400);
  });

  it('400 COMBO_NO_PHOTOS when none of the dishes has a photo', async () => {
    mockPrisma.product.findMany.mockResolvedValue(dishes.map((d) => ({ ...d, imageUrl: null })));
    const res = await post({ componentIds: ['p1', 'p2'] });
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(400);
    expect(body).toMatchObject({ error: { code: 'COMBO_NO_PHOTOS' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('503 AI_NOT_CONFIGURED without GEMINI_API_KEY', async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await post({ componentIds: ['p1', 'p2'] });
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(503);
    expect(body).toMatchObject({ error: { code: 'AI_NOT_CONFIGURED' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('502 AI_GENERATION_FAILED when Gemini errors', async () => {
    fetchMock.mockImplementation(async (input: string) =>
      input === GEMINI_URL
        ? new Response('quota', { status: 429 })
        : new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/jpeg' } })
    );
    const res = await post({ componentIds: ['p1', 'p2'] });
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(502);
    expect(body).toMatchObject({ error: { code: 'AI_GENERATION_FAILED' } });
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('429 when the per-user limit is spent', async () => {
    mockConsume.mockResolvedValue({ success: false, remaining: 0, reset: Date.now() + 1000 });
    const res = await post({ componentIds: ['p1', 'p2'] });
    expect(res.status).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('200: sends every photo + prompt to Gemini, uploads the result, returns the url', async () => {
    const res = await post({ componentIds: ['p1', 'p2'] });
    const body = await parseJsonResponse(res);

    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        url: 'https://res.cloudinary.com/demo/image/upload/v2/combo.png',
        usedPhotos: 2,
        missingPhotos: 0,
      },
    });

    // Products are scoped to this menu and its owner.
    expect(mockPrisma.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ['p1', 'p2'] },
          category: { menuId: menu.id, menu: { userId: pro.id } },
        },
      })
    );

    // Source photos fetched through a Cloudinary resize transform.
    expect(fetchMock).toHaveBeenCalledWith(
      'https://res.cloudinary.com/demo/image/upload/c_limit,w_768,h_768,q_auto:good,f_jpg/v1/khachapuri.jpg',
      expect.anything()
    );

    const geminiCall = fetchMock.mock.calls.find(([u]) => u === GEMINI_URL)!;
    expect(geminiCall[1].headers['x-goog-api-key']).toBe('test-gemini-key');
    const sent = JSON.parse(geminiCall[1].body);
    const parts = sent.contents[0].parts;
    expect(parts[0].text).toContain('Adjarian khachapuri');
    expect(parts[0].text).toContain('თარხუნის ლიმონათი');
    expect(parts.filter((p: { inline_data?: unknown }) => p.inline_data)).toHaveLength(2);

    expect(mockUpload).toHaveBeenCalledWith(Buffer.from('PNGDATA'), {
      folder: `digital-menu/${pro.id}`,
      preset: 'product',
      mimeType: 'image/png',
    });
  });

  it('reports dishes without a photo but still generates from the rest', async () => {
    mockPrisma.product.findMany.mockResolvedValue([dishes[0], { ...dishes[1], imageUrl: null }]);
    const res = await post({ componentIds: ['p1', 'p2'] });
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ data: { usedPhotos: 1, missingPhotos: 1 } });
  });
});
