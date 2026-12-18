/**
 * T3.5 — POST /api/menus/:id/promotions/banner-image: PRO-only AI promotion
 * banner. Gemini (fetch) and Cloudinary are mocked; the route and
 * lib/ai/promo-banner.ts run for real.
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
  aiPromoBannerLimiter: { consume: mockConsume },
}));

import { POST } from '@/app/api/menus/[id]/promotions/banner-image/route';
import { buildPromoBannerPrompt } from '@/lib/ai/promo-banner';

const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-image:generateContent';

describe('POST /api/menus/:id/promotions/banner-image', () => {
  const pro = createMockUser({ plan: 'PRO' });
  const menu = createMockMenu({ userId: pro.id });
  const url = `http://localhost/api/menus/${menu.id}/promotions/banner-image`;
  const ctx = () => createRouteContext({ id: menu.id });
  const post = (body: unknown) => POST(createMockRequest(url, { method: 'POST', body }), ctx());

  const valid = {
    titleKa: 'საღამოს ფასდაკლება',
    descriptionKa: 'ყველა ცხელ კერძზე',
    type: 'PERCENTAGE',
    discountValue: 20,
  };

  const dishes = [
    {
      id: 'p1',
      nameKa: 'ხაჭაპური აჭარული',
      nameEn: 'Adjarian khachapuri',
      imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/khachapuri.jpg',
    },
    { id: 'p2', nameKa: 'თარხუნის ლიმონათი', nameEn: null, imageUrl: null },
  ];

  const fetchMock = vi.fn();
  const originalKey = process.env.GEMINI_API_KEY;

  const geminiOk = () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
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

  const geminiBody = () => {
    const call = fetchMock.mock.calls.find(([u]) => u === GEMINI_URL)!;
    return { headers: call[1].headers, body: JSON.parse(call[1].body) };
  };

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
    mockPrisma.menu.findFirst.mockResolvedValue({
      id: menu.id,
      primaryColor: '#000000',
      accentColor: '#B8633D',
    });
    mockPrisma.user.findUnique.mockResolvedValue({ plan: 'PRO' });
    mockPrisma.product.findMany.mockResolvedValue(dishes);
    mockConsume.mockResolvedValue({ success: true, remaining: 19, reset: Date.now() + 1000 });
    mockUpload.mockResolvedValue({
      url: 'https://res.cloudinary.com/demo/image/upload/v2/banner.png',
      publicId: 'banner',
    });
    fetchMock.mockImplementation(async (input: string) =>
      input === GEMINI_URL
        ? geminiOk()
        : new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          })
    );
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
        kind: 'BANNER',
        menu: { userId: pro.id },
      },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockPrisma.aiImage.create).not.toHaveBeenCalled();
  });

  it('requires an instruction for edits and rejects overly long instructions', async () => {
    expect((await post({ parentId: 'old-image', instruction: '  ' })).status).toBe(400);
    expect((await post({ ...valid, instruction: 'x'.repeat(2001) })).status).toBe(400);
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
        kind: 'BANNER',
        parentId: 'old-image',
        prompt: 'Change only the plate to white',
      }),
    });
  });

  it('sends generation instructions and saves the result even before form save', async () => {
    const response = await post({ ...valid, instruction: 'Use a warm wooden table' });
    expect(response.status).toBe(200);
    const sent = JSON.parse(fetchMock.mock.calls.find(([u]) => u === GEMINI_URL)![1].body);
    expect(sent.contents[0].parts[0].text).toContain('Use a warm wooden table');
    expect(mockPrisma.aiImage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        menuId: menu.id,
        kind: 'BANNER',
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
    const res = await post(valid);
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('404 for a menu the user does not own (query filters by userId)', async () => {
    mockPrisma.menu.findFirst.mockResolvedValue(null);
    const res = await post(valid);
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
    const res = await post(valid);
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(403);
    expect(body).toMatchObject({ error: { code: 'FEATURE_NOT_AVAILABLE' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['empty title', { ...valid, titleKa: '   ' }],
    ['title over 120 chars', { ...valid, titleKa: 'ა'.repeat(121) }],
    ['unknown type', { ...valid, type: 'BOGO' }],
    ['more than 4 products', { ...valid, productIds: ['a', 'b', 'c', 'd', 'e'] }],
  ])('400 on %s', async (_label, body) => {
    const res = await post(body);
    const json = await parseJsonResponse(res);
    expect(res.status).toBe(400);
    expect(json).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('503 AI_NOT_CONFIGURED without GEMINI_API_KEY', async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await post(valid);
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(503);
    expect(body).toMatchObject({ error: { code: 'AI_NOT_CONFIGURED' } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockConsume).not.toHaveBeenCalled();
  });

  it('429 when the per-user limit is spent', async () => {
    mockConsume.mockResolvedValue({ success: false, remaining: 0, reset: Date.now() + 1000 });
    const res = await post(valid);
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(429);
    expect(body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(mockConsume).toHaveBeenCalledWith(pro.id);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('502 AI_GENERATION_FAILED when Gemini errors', async () => {
    fetchMock.mockImplementation(async () => new Response('quota', { status: 429 }));
    const res = await post(valid);
    const body = await parseJsonResponse(res);
    expect(res.status).toBe(502);
    expect(body).toMatchObject({ error: { code: 'AI_GENERATION_FAILED' } });
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('200 without products: text-only 16:9 prompt, no text in image, brand colour, promotion preset', async () => {
    const res = await post(valid);
    const body = await parseJsonResponse(res);

    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: { url: 'https://res.cloudinary.com/demo/image/upload/v2/banner.png' },
    });
    expect(mockPrisma.product.findMany).not.toHaveBeenCalled();

    const { headers, body: sent } = geminiBody();
    expect(headers['x-goog-api-key']).toBe('test-gemini-key');
    expect(sent.generationConfig.imageConfig).toEqual({ aspectRatio: '16:9' });
    const parts = sent.contents[0].parts;
    expect(parts).toHaveLength(1);
    expect(parts[0].text).toContain('საღამოს ფასდაკლება');
    expect(parts[0].text).toContain('20% off');
    expect(parts[0].text).toContain('ABSOLUTELY NO text');
    expect(parts[0].text).toContain('ONE single continuous photograph');
    expect(parts[0].text).toContain('No split screen');
    expect(parts[0].text).not.toContain('negative space on the other side');
    // Default black primary is ignored; the accent colour is used.
    expect(parts[0].text).toContain('#B8633D');

    expect(mockUpload).toHaveBeenCalledWith(Buffer.from('PNGDATA'), {
      folder: `digital-menu/${pro.id}`,
      preset: 'promotion',
      mimeType: 'image/png',
    });
  });

  it('200 with products: scoped to this menu + owner, their photos become references', async () => {
    const res = await post({
      titleKa: 'კომბო',
      type: 'COMBO',
      productIds: ['p1', 'p2', 'foreign'],
    });
    expect(res.status).toBe(200);

    expect(mockPrisma.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ['p1', 'p2', 'foreign'] },
          category: { menuId: menu.id, menu: { userId: pro.id } },
        },
      })
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://res.cloudinary.com/demo/image/upload/c_limit,w_768,h_768,q_auto:good,f_jpg/v1/khachapuri.jpg',
      expect.anything()
    );
    const parts = geminiBody().body.contents[0].parts;
    expect(parts[0].text).toContain('combo set');
    expect(parts[0].text).toContain('Adjarian khachapuri');
    expect(parts[0].text).toContain('თარხუნის ლიმონათი');
    // Only p1 has a photo.
    expect(parts.filter((p: { inline_data?: unknown }) => p.inline_data)).toHaveLength(1);
  });
});

describe('buildPromoBannerPrompt (T3.7)', () => {
  const wine = {
    title: 'შაბათ-კვირას ღვინო -15%',
    description: 'ქართული ღვინოები შაბათსა და კვირას',
    type: 'PERCENTAGE' as const,
    discountValue: 15,
  };

  it('makes the promotion subject the hero and asks the model to identify it', () => {
    const prompt = buildPromoBannerPrompt(wine, 0);
    expect(prompt).toContain('შაბათ-კვირას ღვინო -15% — ქართული ღვინოები შაბათსა და კვირას');
    expect(prompt).toContain(
      'work out what product or category the title and description are about'
    );
    expect(prompt).toContain('prominent hero');
    expect(prompt).toContain('wine promotion shows wine bottles');
    expect(prompt).not.toContain('Choose food and drinks that fit');
  });

  it('asks for one continuous scene with no split, collage or second background', () => {
    const prompt = buildPromoBannerPrompt(wine, 0);
    expect(prompt).toContain('ONE single continuous photograph');
    expect(prompt).toContain(
      'same table surface and the same background run across the entire frame'
    );
    expect(prompt).toContain('off-centre');
    expect(prompt).toMatch(/No split screen, no collage/);
    expect(prompt).toContain('no second or different background');
    expect(prompt).toContain('no hard vertical or horizontal edges');
    expect(prompt).not.toContain('on one side of the frame and leave');
  });

  it('keeps 16:9, the no-text/no-people rule and the brand colour hint', () => {
    const prompt = buildPromoBannerPrompt({ ...wine, brandColor: '#B8633D' }, 0);
    expect(prompt).toContain('16:9');
    expect(prompt).toContain('ABSOLUTELY NO text, letters, words, numbers');
    expect(prompt).toContain('logos');
    expect(prompt).toContain('people');
    expect(prompt).toContain('#B8633D');
  });

  it('uses the Georgian café spread only as a last resort when nothing is linked', () => {
    expect(buildPromoBannerPrompt(wine, 0)).toContain(
      'Only if the title and description name no product at all'
    );
    const withDishes = buildPromoBannerPrompt(
      { title: 'კომბო', type: 'COMBO', dishNames: ['Adjarian khachapuri'] },
      1
    );
    expect(withDishes).not.toContain('Georgian café');
    expect(withDishes).toContain('attached photos as the reference');
    expect(withDishes).toContain('Adjarian khachapuri');
  });
});
