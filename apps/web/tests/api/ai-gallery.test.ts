import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const { db, session } = vi.hoisted(() => ({
  db: { menu: { findFirst: vi.fn() }, aiImage: { findFirst: vi.fn(), findMany: vi.fn() } },
  session: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/auth/auth', () => ({ auth: session }));
import { GET } from '@/app/api/menus/[id]/ai-images/route';

describe('AI gallery authorization and pagination', () => {
  const get = (query = 'kind=COMBO') =>
    GET(new NextRequest(`http://localhost/api/menus/menu/ai-images?${query}`), {
      params: Promise.resolve({ id: 'menu' }),
    });
  beforeEach(() => {
    vi.clearAllMocks();
    session.mockResolvedValue({ user: { id: 'owner' } });
    db.menu.findFirst.mockResolvedValue({ id: 'menu' });
    db.aiImage.findFirst.mockResolvedValue(null);
    db.aiImage.findMany.mockResolvedValue([]);
  });
  it('requires authentication', async () => {
    session.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
    expect(db.aiImage.findMany).not.toHaveBeenCalled();
  });
  it('never exposes another owner’s gallery', async () => {
    db.menu.findFirst.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
    expect(db.menu.findFirst).toHaveBeenCalledWith({
      where: { id: 'menu', userId: 'owner' },
      select: { id: true },
    });
    expect(db.aiImage.findMany).not.toHaveBeenCalled();
  });
  it('validates kind and cursor', async () => {
    expect((await get('kind=UNKNOWN')).status).toBe(400);
    expect((await get('kind=COMBO&cursor=foreign')).status).toBe(404);
    expect(db.aiImage.findFirst).toHaveBeenCalledWith({
      where: { id: 'foreign', menuId: 'menu', kind: 'COMBO' },
    });
    expect(db.aiImage.findMany).not.toHaveBeenCalled();
  });
  it('returns 24 images with a cursor and scopes the next page stably', async () => {
    const images = Array.from({ length: 25 }, (_, i) => ({ id: `image-${i}` }));
    db.aiImage.findMany.mockResolvedValue(images);
    const response = await get();
    expect((await response.json()).data).toEqual({
      images: images.slice(0, 24),
      nextCursor: 'image-23',
    });
    const createdAt = new Date();
    db.aiImage.findFirst.mockResolvedValue({ id: 'image-23', createdAt });
    await get('kind=COMBO&cursor=image-23');
    expect(db.aiImage.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          menuId: 'menu',
          kind: 'COMBO',
          OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: 'image-23' } }],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 25,
      })
    );
  });
});
