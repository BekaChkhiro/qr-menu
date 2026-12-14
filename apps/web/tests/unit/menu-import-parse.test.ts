/**
 * T3.6 — parseMenuSample: the Gemini answer is validated and cut down to the
 * sample size (3 categories × 5 products) whatever the model sends back.
 */

import { describe, it, expect } from 'vitest';
import {
  MenuImportError,
  SAMPLE_MAX_CATEGORIES,
  SAMPLE_MAX_PRODUCTS,
  parseMenuSample,
} from '@/lib/ai/menu-import';
import { htmlToText } from '@/lib/ai/safe-fetch';

const product = (i: number, extra: Record<string, unknown> = {}) => ({
  nameKa: `კერძი ${i}`,
  price: 10 + i,
  ...extra,
});

const category = (i: number, products = 7) => ({
  nameKa: `კატეგორია ${i}`,
  products: Array.from({ length: products }, (_, j) => product(j)),
});

describe('parseMenuSample', () => {
  it('truncates to 3 categories × 5 products', () => {
    const sample = parseMenuSample({
      menuName: 'კაფე ლინვილი',
      categories: Array.from({ length: 6 }, (_, i) => category(i)),
    });
    expect(sample.categories).toHaveLength(SAMPLE_MAX_CATEGORIES);
    for (const c of sample.categories) expect(c.products).toHaveLength(SAMPLE_MAX_PRODUCTS);
    expect(sample.menuName).toBe('კაფე ლინვილი');
    expect(sample.categories[0].products[0]).toEqual({ nameKa: 'კერძი 0', price: 10 });
  });

  it('keeps original EN/RU names and the Georgian description', () => {
    const sample = parseMenuSample({
      categories: [
        {
          nameKa: 'სალათები',
          nameEn: 'Salads',
          nameRu: null,
          products: [
            {
              nameKa: 'ბადრიჯანი ნიგვზით',
              nameEn: 'Eggplant with walnuts',
              nameRu: 'Баклажаны с орехами',
              descriptionKa: '  ნიგვზის   პასტით ',
              price: 14.5,
            },
          ],
        },
      ],
    });
    expect(sample.categories[0]).toEqual({
      nameKa: 'სალათები',
      nameEn: 'Salads',
      products: [
        {
          nameKa: 'ბადრიჯანი ნიგვზით',
          nameEn: 'Eggplant with walnuts',
          nameRu: 'Баклажаны с орехами',
          descriptionKa: 'ნიგვზის პასტით',
          price: 14.5,
        },
      ],
    });
  });

  it('coerces prices: strings parsed, missing/negative/garbage → null, rounded to 2 dp', () => {
    const sample = parseMenuSample({
      categories: [
        {
          nameKa: 'სასმელები',
          products: [
            product(1, { price: '12,50 ₾' }),
            product(2, { price: null }),
            product(3, { price: -4 }),
            product(4, { price: 'free' }),
            product(5, { price: 7.129 }),
          ],
        },
      ],
    });
    expect(sample.categories[0].products.map((p) => p.price)).toEqual([12.5, null, null, null, 7.13]);
  });

  it('falls back to EN/RU when KA is missing and drops nameless rows and empty categories', () => {
    const sample = parseMenuSample({
      categories: [
        { nameKa: 'ცარიელი', products: [] },
        {
          nameEn: 'Mains',
          products: [{ nameEn: 'Khinkali', price: 1.2 }, { price: 3 }, 'garbage', { nameRu: 'Хачапури', price: 20 }],
        },
      ],
    });
    expect(sample.categories).toHaveLength(1);
    expect(sample.categories[0].nameKa).toBe('Mains');
    expect(sample.categories[0].products.map((p) => p.nameKa)).toEqual(['Khinkali', 'Хачапури']);
  });

  it('caps long names at 100 chars', () => {
    const sample = parseMenuSample({
      categories: [{ nameKa: 'ა'.repeat(300), products: [product(1, { nameKa: 'ბ'.repeat(300) })] }],
    });
    expect(sample.categories[0].nameKa).toHaveLength(100);
    expect(sample.categories[0].products[0].nameKa).toHaveLength(100);
  });

  it.each([[null], ['text'], [{}], [{ categories: [] }], [{ categories: [{ nameKa: 'x', products: [] }] }]])(
    'throws NOTHING_FOUND for %j',
    (raw) => {
      try {
        parseMenuSample(raw);
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(MenuImportError);
        expect((err as MenuImportError).code).toBe('NOTHING_FOUND');
      }
    }
  );
});

describe('htmlToText', () => {
  it('drops scripts, styles and tags, decodes entities, keeps lines', () => {
    const text = htmlToText(
      '<html><head><title>Café Linville</title><style>p{}</style></head><body>' +
        '<script>alert(1)</script><h1>მენიუ</h1><ul><li>ხინკალი &mdash; 1.20&nbsp;₾</li><li>ჩაქაფული&#32;25</li></ul>' +
        '<!-- hidden --></body></html>'
    );
    expect(text).toBe('Café Linville\nმენიუ\nხინკალი — 1.20 ₾\nჩაქაფული 25');
  });

  it('caps the text length', () => {
    expect(htmlToText(`<p>${'a'.repeat(50_000)}</p>`, 1000)).toHaveLength(1000);
  });
});
