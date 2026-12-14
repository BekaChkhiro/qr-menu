import { prisma } from '@/lib/db';

// Shared by POST /api/menus (template branch) and the AI import (T3.6).

// Georgian national romanisation, so "კაფე ლინვილი" becomes "kafe-linvili".
const KA_TO_LATIN: Record<string, string> = {
  ა: 'a', ბ: 'b', გ: 'g', დ: 'd', ე: 'e', ვ: 'v', ზ: 'z', თ: 't', ი: 'i', კ: 'k',
  ლ: 'l', მ: 'm', ნ: 'n', ო: 'o', პ: 'p', ჟ: 'zh', რ: 'r', ს: 's', ტ: 't', უ: 'u',
  ფ: 'f', ქ: 'k', ღ: 'gh', ყ: 'q', შ: 'sh', ჩ: 'ch', ც: 'ts', ძ: 'dz', წ: 'ts',
  ჭ: 'ch', ხ: 'kh', ჯ: 'j', ჰ: 'h',
};

/** Turn a menu name into a slug base (3–40 chars of a-z, 0-9 and hyphens). */
export function menuSlugBase(name: string): string {
  const slug = name
    .toLowerCase()
    .split('')
    .map((ch) => KA_TO_LATIN[ch] ?? ch)
    .join('')
    .normalize('NFKD')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/[\s-]+/g, '-')
    .slice(0, 40)
    .replace(/^-|-$/g, '');
  return slug.length >= 3 ? slug : `menu-${Math.random().toString(36).slice(2, 8)}`;
}

export async function generateUniqueMenuSlug(base: string): Promise<string> {
  // Probe base, then base-2, base-3, … The race window here is small and
  // `menu.slug` has a DB unique constraint, so Prisma will still reject a
  // collision and the caller's catch block will return SLUG_EXISTS.
  let candidate = base;
  for (let i = 2; i < 50; i++) {
    const taken = await prisma.menu.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    if (!taken) return candidate;
    candidate = `${base}-${i}`;
  }
  // Extremely unlikely fallback: append a random suffix.
  return `${base}-${Math.random().toString(36).slice(2, 6)}`;
}
