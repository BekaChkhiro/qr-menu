'use client';

import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';
import { Loader2, Info, Clock } from 'lucide-react';
import { z } from 'zod';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { LangCode } from './product-drawer/lang-tabs-inline';
import { DayWindowsEditor, breakErrorLabelsFrom, defaultDayWindows } from './day-windows-editor';
import type { WorkingHoursDay } from '@/lib/menu/working-hours';
import { TagsInput } from './product-drawer/tags-input';
import { ComboItemsPicker, type ComboPickerProduct } from './combo-items-picker';
import { ProductImageField } from './product-drawer/product-image-field';
import { ComboAiImageButton } from './product-drawer/combo-ai-image-button';
import type { Product, Category } from '@/types/menu';

export interface LangStatuses {
  name: Record<LangCode, 'filled' | 'empty'>;
  description: Record<LangCode, 'filled' | 'empty'>;
}

// Form schema — descriptions max 500 per T14.2 spec
const productFormSchema = z.object({
  categoryId: z.string().min(1, 'Category is required'),
  nameKa: z
    .string()
    .min(1, 'Georgian name is required')
    .max(100, 'Name must be less than 100 characters'),
  nameEn: z.string().max(100).optional(),
  nameRu: z.string().max(100).optional(),
  descriptionKa: z.string().max(500).optional(),
  descriptionEn: z.string().max(500).optional(),
  descriptionRu: z.string().max(500).optional(),
  price: z.string().min(1, 'Price is required'),
  oldPrice: z.string().optional(),
  // T22.23 — how the discount was expressed (percent vs amount) for round-trip.
  discountType: z.string().optional(),
  discountValue: z.string().optional(),
  // T22.23 — optional per-day windows restricting when the discount applies.
  discountWindows: z
    .object({
      enabled: z.boolean(),
      windows: z.record(
        z.string(),
        z.object({
          start: z.string(),
          end: z.string(),
          breakStart: z.string().nullish(),
          breakEnd: z.string().nullish(),
        }),
      ),
    })
    .optional(),
  imageUrl: z.string().url('Invalid URL').optional().or(z.literal('')),
  allergens: z.array(z.string()).optional(),
  ribbons: z.array(z.string()).optional(),
  isVegan: z.boolean().optional(),
  isVegetarian: z.boolean().optional(),
  calories: z.string().optional(),
  protein: z.string().optional(),
  fats: z.string().optional(),
  carbs: z.string().optional(),
  fiber: z.string().optional(),
  isAvailable: z.boolean(),
  // T1.11 — "Recommended" rail pick. The order is only required while the switch is on.
  featured: z.boolean(),
  featuredRank: z.string().optional(),
  // T3.3 — public Offers rail pick, same UX as the featured pick.
  offer: z.boolean(),
  offerRank: z.string().optional(),
  // T1.9 — STANDARD dish or COMBO bundle; comboItems are the included dishes' ids, in order.
  kind: z.enum(['STANDARD', 'COMBO']),
  comboItems: z.array(z.string()),
}).superRefine((values, ctx) => {
  if (values.featured && !/^\d{1,4}$/.test((values.featuredRank ?? '').trim())) {
    ctx.addIssue({ code: 'custom', path: ['featuredRank'], message: 'featuredRankError' });
  }
  if (values.offer && !/^\d{1,4}$/.test((values.offerRank ?? '').trim())) {
    ctx.addIssue({ code: 'custom', path: ['offerRank'], message: 'featuredRankError' });
  }
  if (values.kind === 'COMBO' && new Set(values.comboItems).size < 2) {
    ctx.addIssue({ code: 'custom', path: ['comboItems'], message: 'comboMinError' });
  }
});

type ProductFormValues = z.infer<typeof productFormSchema>;

interface ProductFormProps {
  product?: Product;
  categories: Category[];
  defaultCategoryId?: string;
  onSubmit: (data: ProductFormValues) => Promise<void>;
  onCancel: () => void;
  isLoading?: boolean;
  showAllergens?: boolean;
  /** When the form is submitted from a button outside its DOM (e.g. a sticky drawer footer). */
  formId?: string;
  /** Hide the in-form Cancel/Save row. The drawer renders its own footer actions. */
  hideActions?: boolean;
  /** Drawer-wide active language. Both name and description fields read this. */
  activeLang?: LangCode;
  /** Fires with live filled/empty status for the drawer header indicator dots. */
  onLangStatusesChange?: (statuses: LangStatuses) => void;
  /** Fires when a KA validation error forces the drawer to swap back to KA on submit. */
  onForceLang?: (lang: LangCode) => void;
  /** T24.4 — venue hours, used to pre-fill the discount day/hour windows. */
  workingHours?: WorkingHoursDay[] | null;
  /**
   * T24.20 — the KA/EN/RU strip, rendered directly above the Name field rather
   * than in the drawer header. The drawer still owns the language state; the
   * form only decides where the control sits, next to the fields it governs.
   */
  langTabs?: React.ReactNode;
  /** T1.9 — the menu's dishes offered in the combo picker (the product itself is excluded). */
  comboProducts?: ComboPickerProduct[];
  /** T3.4 — the menu the product belongs to; the AI combo photo endpoint is per menu. */
  menuId?: string;
  /** T3.4 — PRO: generate the combo photo with AI from the component dishes' photos. */
  aiComboImageUnlocked?: boolean;
}

export function ProductForm({
  product,
  categories,
  defaultCategoryId,
  onSubmit,
  onCancel,
  isLoading,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  showAllergens = false, // reserved for Allergens tab (T14.3)
  formId,
  hideActions = false,
  activeLang = 'KA',
  onLangStatusesChange,
  onForceLang,
  workingHours,
  langTabs,
  comboProducts = [],
  menuId,
  aiComboImageUnlocked = false,
}: ProductFormProps) {
  const t = useTranslations('admin.products.form');
  const tActions = useTranslations('actions');

  const form = useForm<ProductFormValues>({
    resolver: zodResolver(productFormSchema),
    defaultValues: {
      categoryId: product?.categoryId || defaultCategoryId || '',
      nameKa: product?.nameKa || '',
      nameEn: product?.nameEn || '',
      nameRu: product?.nameRu || '',
      descriptionKa: product?.descriptionKa || '',
      descriptionEn: product?.descriptionEn || '',
      descriptionRu: product?.descriptionRu || '',
      price: product?.price ? String(product.price) : '',
      oldPrice: product?.oldPrice ? String(product.oldPrice) : '',
      discountType: product?.discountType || '',
      discountValue:
        product?.discountValue !== null && product?.discountValue !== undefined
          ? String(product.discountValue)
          : '',
      discountWindows: {
        enabled: product?.discountWindows?.enabled ?? false,
        windows: product?.discountWindows?.windows ?? {},
      },
      imageUrl: product?.imageUrl || '',
      allergens: product?.allergens || [],
      ribbons: product?.ribbons || [],
      isVegan: product?.isVegan ?? false,
      isVegetarian: product?.isVegetarian ?? false,
      calories:
        product?.calories !== null && product?.calories !== undefined
          ? String(product.calories)
          : '',
      protein:
        product?.protein !== null && product?.protein !== undefined
          ? String(product.protein)
          : '',
      fats:
        product?.fats !== null && product?.fats !== undefined
          ? String(product.fats)
          : '',
      carbs:
        product?.carbs !== null && product?.carbs !== undefined
          ? String(product.carbs)
          : '',
      fiber:
        product?.fiber !== null && product?.fiber !== undefined
          ? String(product.fiber)
          : '',
      isAvailable: product?.isAvailable ?? true,
      featured: product?.featuredRank != null,
      featuredRank:
        product?.featuredRank != null ? String(product.featuredRank) : '',
      offer: product?.offerRank != null,
      offerRank: product?.offerRank != null ? String(product.offerRank) : '',
      kind: product?.kind ?? 'STANDARD',
      comboItems: product?.comboItems?.map((item) => item.componentId) ?? [],
    },
  });

  const { watch, setValue, formState: { errors } } = form;

  // Watched values for reactive UI
  const nameKa = watch('nameKa');
  const nameEn = watch('nameEn');
  const nameRu = watch('nameRu');
  const descriptionKa = watch('descriptionKa');
  const descriptionEn = watch('descriptionEn');
  const descriptionRu = watch('descriptionRu');
  const price = watch('price');
  const oldPrice = watch('oldPrice');
  const discountWindowsValue = watch('discountWindows');
  const discountWindowsEnabled = discountWindowsValue?.enabled ?? false;
  const isAvailable = watch('isAvailable');
  const featured = watch('featured') || false;
  const offer = watch('offer') || false;
  const kind = watch('kind');
  const comboItems = watch('comboItems') ?? [];
  const ribbons = watch('ribbons') || [];
  const isVegan = watch('isVegan') || false;
  const isVegetarian = watch('isVegetarian') || false;

  // Discount toggle is derived from oldPrice having a value
  const [hasDiscount, setHasDiscount] = useState(() => !!(product?.oldPrice));
  // T22.23 — express the discount by amount (enter sale price) or by percent
  // (enter %, price auto-computes from the original).
  const [discountMode, setDiscountMode] = useState<'amount' | 'percent'>(
    product?.discountType === 'PERCENTAGE' ? 'percent' : 'amount',
  );
  const [percentInput, setPercentInput] = useState<string>(() =>
    product?.discountType === 'PERCENTAGE' && product?.discountValue != null
      ? String(product.discountValue)
      : '',
  );

  // Recompute the sale price whenever original × percent changes (percent mode).
  const recomputeFromPercent = (originalStr: string, pctStr: string) => {
    const original = parseFloat(originalStr);
    const pct = parseFloat(pctStr);
    if (Number.isFinite(original) && original > 0 && Number.isFinite(pct) && pct >= 0) {
      const sale = Math.round(original * (1 - Math.min(100, pct) / 100) * 100) / 100;
      setValue('price', String(sale), { shouldValidate: true });
    }
  };

  // Report live filled/empty statuses up to the drawer so the header switcher
  // dots reflect "this language has some content" without a second source of truth.
  useEffect(() => {
    onLangStatusesChange?.({
      name: {
        KA: (nameKa || '') !== '' ? 'filled' : 'empty',
        EN: (nameEn || '') !== '' ? 'filled' : 'empty',
        RU: (nameRu || '') !== '' ? 'filled' : 'empty',
      },
      description: {
        KA: (descriptionKa || '') !== '' ? 'filled' : 'empty',
        EN: (descriptionEn || '') !== '' ? 'filled' : 'empty',
        RU: (descriptionRu || '') !== '' ? 'filled' : 'empty',
      },
    });
  }, [
    nameKa,
    nameEn,
    nameRu,
    descriptionKa,
    descriptionEn,
    descriptionRu,
    onLangStatusesChange,
  ]);

  // Active field keys derived from the drawer's single language scope.
  const nameFieldKey =
    activeLang === 'KA' ? 'nameKa' : activeLang === 'EN' ? 'nameEn' : 'nameRu';
  const descFieldKey =
    activeLang === 'KA'
      ? 'descriptionKa'
      : activeLang === 'EN'
        ? 'descriptionEn'
        : 'descriptionRu';
  // T24.20 — read through `watch` with the ACTIVE key so the rendered value
  // follows the language switcher instead of whatever was bound at mount.
  const activeNameValue = watch(nameFieldKey) || '';
  const activeDescValue = watch(descFieldKey) || '';

  // Discount percentage pill
  const priceNum = parseFloat(price);
  const oldPriceNum = parseFloat(oldPrice || '');
  const discountPct =
    Number.isFinite(priceNum) && Number.isFinite(oldPriceNum) && oldPriceNum > 0
      ? Math.round((1 - priceNum / oldPriceNum) * 100)
      : null;

  const handleSubmit = async (data: ProductFormValues) => {
    // T22.23 — derive the discount audit fields from the final numbers.
    const orig = parseFloat(data.oldPrice || '');
    const sale = parseFloat(data.price);
    let discountType = '';
    let discountValue = '';
    if (
      hasDiscount &&
      Number.isFinite(orig) &&
      orig > 0 &&
      Number.isFinite(sale) &&
      sale < orig
    ) {
      if (discountMode === 'percent') {
        discountType = 'PERCENTAGE';
        discountValue = String(Math.round((1 - sale / orig) * 100));
      } else {
        discountType = 'FIXED_AMOUNT';
        discountValue = (orig - sale).toFixed(2);
      }
    }
    await onSubmit({ ...data, discountType, discountValue });
  };

  const handleInvalid = (formErrors: typeof errors) => {
    // KA is the only required translation; if it's missing, snap the drawer
    // language back to KA so the user sees the error message in context.
    if (formErrors.nameKa && activeLang !== 'KA') {
      onForceLang?.('KA');
    }
  };

  // T24.11 — switching the discount on moves the price the operator already
  // typed into "Original" and clears the sale field, because that is the
  // direction the numbers actually flow: the existing price BECOMES the old
  // price, and the new one is what still needs entering. Previously "Original"
  // opened blank and the existing price sat in the sale field, so every
  // discount started by retyping a number that was already on screen — and in
  // percent mode the untouched sale field made the discount read as 0%.
  const handleDiscountToggle = (checked: boolean) => {
    setHasDiscount(checked);

    if (checked) {
      const currentPrice = (price || '').trim();
      const currentOld = (oldPrice || '').trim();
      if (currentPrice !== '' && currentOld === '') {
        setValue('oldPrice', currentPrice, { shouldValidate: true });
        setValue('price', '', { shouldValidate: false });
      }
      return;
    }

    // Switching off: hand the original back to the price field rather than
    // dropping it, so turning the toggle off twice never loses the number.
    const original = (oldPrice || '').trim();
    if (original !== '' && (price || '').trim() === '') {
      setValue('price', original, { shouldValidate: true });
    }
    setValue('oldPrice', '');
    setPercentInput('');
  };

  return (
    <div
      data-testid="product-drawer-basics"
    >
      <form id={formId} onSubmit={form.handleSubmit(handleSubmit, handleInvalid)}>

        {/* ── 1. Product image ──────────────────────────────────────────── */}
        <Controller
          control={form.control}
          name="imageUrl"
          render={({ field }) => (
            <ProductImageField
              value={field.value || null}
              onChange={(url) => field.onChange(url || '')}
              disabled={isLoading}
              replaceLabel={t('imageActions.replace')}
              cropLabel={t('imageActions.crop')}
              removeLabel={t('imageActions.remove')}
              recommendedText={t('imageRecommended')}
              imageLabel={t('image')}
            />
          )}
        />

        {/* ── 2. Name ───────────────────────────────────────────────────── */}
        {/* T24.20 — the language scope sits right here, above the field it
            governs. The parent drawer still owns the state; this form only
            renders the control and the field for the active language. */}
        {langTabs}
        <div className="mb-[22px]">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[12px] font-semibold uppercase tracking-[0.1px] text-text-default">
              {t('nameLabel')}
            </span>
            <span className="text-[11px] text-text-subtle">{t('basicsHintName')}</span>
          </div>
          {/* T24.20 — bound by watch/setValue rather than Controller or register.
              Both of those bind a field name at MOUNT and do not re-read when
              the name changes underneath them, so switching language left the
              previous language's text in the box — and saved it there. Reading
              through `watch(nameFieldKey)` re-subscribes on every render, so the
              box always shows the language currently selected. */}
          <Input
            value={activeNameValue}
            onChange={(e) =>
              setValue(nameFieldKey, e.target.value, {
                shouldValidate: true,
                shouldDirty: true,
              })
            }
            data-testid="product-basics-name-input"
            data-active-lang={activeLang}
            placeholder={
              activeLang === 'KA'
                ? t('nameKaPlaceholder')
                : activeLang === 'EN'
                ? t('nameEnPlaceholder')
                : t('nameRuPlaceholder')
            }
            className={cn(errors.nameKa && activeLang === 'KA' && 'border-danger ring-[3px] ring-danger-soft')}
          />
          {errors.nameKa && activeLang === 'KA' && (
            <p className="mt-1.5 flex items-center gap-1 text-[11.5px] text-danger">
              <Info className="h-[11px] w-[11px]" strokeWidth={1.8} aria-hidden="true" />
              {errors.nameKa.message}
            </p>
          )}
        </div>

        {/* ── 3. Description ────────────────────────────────────────────── */}
        <div className="mb-[22px]">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[12px] font-semibold uppercase tracking-[0.1px] text-text-default">
              {t('descriptionLabel')}
            </span>
          </div>
          <div className="relative">
            {/* T24.20 — see the name field above: bound by watch/setValue. */}
            <textarea
              value={activeDescValue}
              onChange={(e) =>
                setValue(descFieldKey, e.target.value, { shouldDirty: true })
              }
              data-testid="product-basics-description-textarea"
              data-active-lang={activeLang}
              maxLength={500}
              placeholder={
                activeLang === 'KA'
                  ? t('descriptionKaPlaceholder')
                  : activeLang === 'EN'
                  ? t('descriptionEnPlaceholder')
                  : t('descriptionRuPlaceholder')
              }
              className={cn(
                'w-full resize-none rounded-md border border-border bg-card px-3 pb-6 pt-2.5 text-[13px] text-text-default placeholder:text-text-subtle',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1',
                'min-h-[72px]',
              )}
              rows={3}
            />
            <span
              data-testid="product-basics-description-counter"
              className={cn(
                'pointer-events-none absolute bottom-2 right-3 text-[10.5px] tabular-nums',
                activeDescValue.length > 500 ? 'text-danger' : 'text-text-subtle',
              )}
            >
              {activeDescValue.length} / 500
            </span>
          </div>
        </div>

        {/* ── 3b. Type: dish or combo (T1.9) ───────────────────────────── */}
        <div className="mb-[22px]" data-testid="product-basics-kind">
          <div className="mb-2 text-[12px] font-semibold uppercase tracking-[0.1px] text-text-default">
            {t('kindLabel')}
          </div>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('kindLabel')}>
            {(['STANDARD', 'COMBO'] as const).map((value) => {
              const active = kind === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`product-kind-${value.toLowerCase()}`}
                  data-active={active ? 'true' : 'false'}
                  onClick={() => setValue('kind', value)}
                  className={cn(
                    'rounded-lg border px-3 py-2.5 text-left text-[13.5px] transition-colors',
                    active
                      ? 'border-accent bg-accent-soft font-semibold text-text-default'
                      : 'border-border text-text-muted hover:bg-chip',
                  )}
                >
                  {value === 'STANDARD' ? t('kindStandard') : t('kindCombo')}
                </button>
              );
            })}
          </div>
        </div>

        {/* ── 3c. Combo: the dishes it includes (T1.9) ─────────────────── */}
        {kind === 'COMBO' && (
          <div className="mb-[22px]" data-testid="product-basics-combo">
            <div className="mb-2 text-[12px] font-semibold uppercase tracking-[0.1px] text-text-default">
              {t('comboItemsLabel')}
            </div>
            <ComboItemsPicker
              products={comboProducts}
              value={comboItems}
              onChange={(ids) => setValue('comboItems', ids, { shouldValidate: true })}
              excludeId={product?.id}
              emptyText={t('comboEmpty')}
              testIdPrefix="product-combo-component"
              comboPrice={price}
            />
            <p className="mt-1.5 text-[12px] text-text-muted">{t('comboItemsHint')}</p>
            {/* T3.4 — AI combo photo from the selected dishes' photos (PRO). */}
            <ComboAiImageButton
              menuId={menuId}
              componentIds={comboItems}
              products={comboProducts}
              unlocked={aiComboImageUnlocked}
              disabled={isLoading}
              onGenerated={(url) => setValue('imageUrl', url, { shouldDirty: true })}
            />
            {errors.comboItems && (
              <p
                data-testid="product-combo-min-error"
                className="mt-1.5 flex items-center gap-1 text-[11.5px] text-danger"
              >
                <Info className="h-[11px] w-[11px]" strokeWidth={1.8} aria-hidden="true" />
                {t('comboMinError')}
              </p>
            )}
          </div>
        )}

        {/* ── 4. Category + Price grid ──────────────────────────────────── */}
        <div className="mb-[22px] grid grid-cols-2 gap-3.5">
          {/* Category */}
          <div>
            <div className="mb-2 text-[12px] font-semibold uppercase tracking-[0.1px] text-text-default">
              {t('category')}
            </div>
            <Controller
              control={form.control}
              name="categoryId"
              render={({ field }) => (
                <Select onValueChange={field.onChange} value={field.value}>
                  <SelectTrigger
                    data-testid="product-basics-category-select"
                    aria-label={t('category')}
                    className="border border-border text-[13.5px]"
                  >
                    <SelectValue placeholder={t('selectCategory')} />
                  </SelectTrigger>
                  <SelectContent>
                    {categories.map((cat) => (
                      <SelectItem key={cat.id} value={cat.id}>
                        {cat.iconUrl && /^\p{Emoji}/u.test(cat.iconUrl)
                          ? `${cat.iconUrl} ${cat.nameKa}`
                          : cat.nameKa}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
            {errors.categoryId && (
              <p className="mt-1 text-[11.5px] text-danger">{errors.categoryId.message}</p>
            )}
          </div>

          {/* Price */}
          <div>
            <div className="mb-2 text-[12px] font-semibold uppercase tracking-[0.1px] text-text-default">
              {t('priceLabel')}
            </div>
            <div className="relative flex items-center">
              <span className="pointer-events-none absolute left-3 text-[13.5px] font-semibold text-text-muted">
                ₾
              </span>
              <Controller
                control={form.control}
                name="price"
                render={({ field }) => (
                  <Input
                    {...field}
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0.00"
                    data-testid="product-basics-price-input"
                    className={cn(
                      'pl-7 tabular-nums',
                      errors.price && 'border-danger ring-[3px] ring-danger-soft',
                    )}
                  />
                )}
              />
            </div>
            {errors.price && (
              <p
                data-testid="product-basics-price-error"
                className="mt-1.5 flex items-center gap-1 text-[11.5px] text-danger"
              >
                <Info className="h-[11px] w-[11px]" strokeWidth={1.8} aria-hidden="true" />
                {t('priceError')}
              </p>
            )}
          </div>
        </div>

        {/* ── 5. Discount card ─────────────────────────────────────────── */}
        <div className="mb-[22px] rounded-[10px] border border-border-soft bg-[#FCFBF8] p-3.5">
          {/* Toggle row */}
          <div className="flex items-center gap-2.5">
            <Switch
              checked={hasDiscount}
              onCheckedChange={handleDiscountToggle}
              data-testid="product-basics-discount-toggle"
              aria-label={t('discount.toggle')}
            />
            <div className="flex-1">
              <div className="text-[13px] font-[550] text-text-default">
                {t('discount.toggle')}
              </div>
              <div className="text-[11.5px] text-text-muted">
                {t('discount.toggleHelp')}
              </div>
            </div>
          </div>

          {/* Expanded */}
          {hasDiscount && (
            <div className="mt-3 space-y-2.5">
              {/* T22.23 — express discount by amount or by percent */}
              <div
                className="inline-flex rounded-md border border-border-soft p-0.5"
                data-testid="product-discount-mode"
              >
                {(['amount', 'percent'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setDiscountMode(mode);
                      if (mode === 'percent') recomputeFromPercent(oldPrice || '', percentInput);
                    }}
                    data-testid={`product-discount-mode-${mode}`}
                    data-active={discountMode === mode ? 'true' : 'false'}
                    className={cn(
                      'rounded px-2.5 py-1 text-[11.5px] font-semibold transition-colors',
                      discountMode === mode
                        ? 'bg-text-default text-white'
                        : 'text-text-muted hover:bg-chip',
                    )}
                  >
                    {mode === 'amount' ? t('discount.byAmount') : t('discount.byPercent')}
                  </button>
                ))}
              </div>

              <div
                className="grid grid-cols-[1fr_1fr_80px] gap-2"
                data-testid="product-basics-discount-row"
              >
                {/* Original price (always editable) */}
                <div>
                  <div className="mb-1 text-[10.5px] font-bold uppercase tracking-[0.4px] text-text-subtle">
                    {t('discount.original')}
                  </div>
                  <div className="relative flex items-center">
                    <span className="pointer-events-none absolute left-2.5 text-[12px] text-text-subtle line-through">
                      ₾
                    </span>
                    <Controller
                      control={form.control}
                      name="oldPrice"
                      render={({ field }) => (
                        <Input
                          {...field}
                          type="number"
                          step="0.01"
                          min="0"
                          value={field.value || ''}
                          onChange={(e) => {
                            field.onChange(e);
                            if (discountMode === 'percent')
                              recomputeFromPercent(e.target.value, percentInput);
                          }}
                          placeholder="0.00"
                          data-testid="product-basics-discount-original"
                          className="pl-6 text-[12.5px] tabular-nums"
                        />
                      )}
                    />
                  </div>
                </div>

                {/* Middle: amount → editable sale price; percent → percent input */}
                {discountMode === 'amount' ? (
                  <div>
                    <div className="mb-1 text-[10.5px] font-bold uppercase tracking-[0.4px] text-text-subtle">
                      {t('discount.sale')}
                    </div>
                    <div className="relative flex items-center">
                      <span className="pointer-events-none absolute left-2.5 text-[12px] font-semibold text-accent">
                        ₾
                      </span>
                      <Controller
                        control={form.control}
                        name="price"
                        render={({ field }) => (
                          <Input
                            {...field}
                            type="number"
                            step="0.01"
                            min="0"
                            placeholder="0.00"
                            data-testid="product-basics-discount-sale"
                            className="pl-6 text-[12.5px] tabular-nums"
                          />
                        )}
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="mb-1 text-[10.5px] font-bold uppercase tracking-[0.4px] text-text-subtle">
                      {t('discount.byPercent')}
                    </div>
                    <div className="relative flex items-center">
                      <span className="pointer-events-none absolute left-2.5 text-[12px] font-semibold text-accent">
                        %
                      </span>
                      <Input
                        type="number"
                        step="1"
                        min="0"
                        max="100"
                        value={percentInput}
                        onChange={(e) => {
                          setPercentInput(e.target.value);
                          recomputeFromPercent(oldPrice || '', e.target.value);
                        }}
                        placeholder="0"
                        data-testid="product-basics-discount-percent"
                        className="pl-6 text-[12.5px] tabular-nums"
                      />
                    </div>
                  </div>
                )}

                {/* Discount % pill */}
                <div>
                  <div className="mb-1 text-[10.5px] font-bold uppercase tracking-[0.4px] text-text-subtle">
                    &nbsp;
                  </div>
                  {discountPct !== null && discountPct !== 0 ? (
                    <div
                      data-testid="product-basics-discount-pill"
                      className={cn(
                        'flex h-[30px] items-center justify-center rounded-md text-[12.5px] font-bold tabular-nums',
                        discountPct > 0
                          ? 'bg-danger-soft text-danger'
                          : 'bg-success-soft text-success',
                      )}
                    >
                      {discountPct > 0 ? `−${discountPct}%` : `+${Math.abs(discountPct)}%`}
                    </div>
                  ) : (
                    <div className="h-[30px]" />
                  )}
                </div>
              </div>

              {/* Percent mode: computed sale price readout */}
              {discountMode === 'percent' && (
                <div
                  className="text-[12px] text-text-muted"
                  data-testid="product-discount-computed-sale"
                >
                  {t('discount.sale')}:{' '}
                  <span className="font-semibold text-text-default tabular-nums">
                    {price || '—'} ₾
                  </span>
                </div>
              )}

              {/* T22.23 — restrict the dish discount to certain days & hours */}
              <div className="border-t border-border-soft pt-2.5">
                <div className="flex items-center gap-2.5">
                  <Switch
                    checked={discountWindowsEnabled}
                    onCheckedChange={(next) => {
                      const current = discountWindowsValue?.windows ?? {};
                      setValue('discountWindows', {
                        enabled: next,
                        // T24.3 — limits start with EVERY day on (venue hours
                        // when known); the operator switches off what's excluded.
                        windows:
                          next && Object.keys(current).length === 0
                            ? defaultDayWindows(workingHours)
                            : current,
                      });
                    }}
                    data-testid="product-discount-windows-toggle"
                    aria-label={t('discount.windowsToggle')}
                  />
                  <div className="flex-1">
                    <div className="text-[13px] font-[550] text-text-default">
                      {t('discount.windowsToggle')}
                    </div>
                    <div className="text-[11.5px] text-text-muted">
                      {t('discount.windowsHelp')}
                    </div>
                  </div>
                </div>

                {discountWindowsEnabled && (
                  <div className="mt-2.5">
                    <DayWindowsEditor
                      value={discountWindowsValue?.windows ?? {}}
                      onChange={(next) =>
                        setValue('discountWindows', { enabled: true, windows: next })
                      }
                      testIdPrefix="product-discount"
                      inactiveLabel={t('discount.dayInactive')}
                      toLabel={t('discount.timeTo')}
                      workingHours={workingHours}
                      addBreakLabel={t('discount.addBreak')}
                      breakLabel={t('discount.breakLabel')}
                      useVenueHoursLabel={t('discount.useVenueHours')}
                      breakErrorLabels={breakErrorLabelsFrom((key) => t(`discount.${key}`))}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ── 6. Tags ───────────────────────────────────────────────────── */}
        <TagsInput
          ribbons={ribbons as import('@/types/menu').Ribbon[]}
          isVegan={isVegan}
          isVegetarian={isVegetarian}
          onRibbonsChange={(r) => setValue('ribbons', r)}
          onIsVeganChange={(v) => setValue('isVegan', v)}
          onIsVegetarianChange={(v) => setValue('isVegetarian', v)}
          tagsLabel={t('tagsLabel')}
          suggestedLabel={t('tagsSuggested')}
          placeholder={t('tagsPlaceholder')}
          tagLabels={{
            vegetarian: t('tagNames.vegetarian'),
            vegan: t('tagNames.vegan'),
            popular: t('tagNames.popular'),
            chefChoice: t('tagNames.chefChoice'),
            dailyDish: t('tagNames.dailyDish'),
            spicy: t('tagNames.spicy'),
            new: t('tagNames.new'),
          }}
        />

        {/* ── 7. Recommended rail (T1.11) ───────────────────────────────── */}
        <div>
          <div className="mb-2 text-[12px] font-semibold uppercase tracking-[0.1px] text-text-default">
            {t('featuredLabel')}
          </div>
          <div className="rounded-[10px] border border-border bg-card p-3.5">
            <div className="flex items-center gap-3">
              <Switch
                checked={featured}
                onCheckedChange={(v) => setValue('featured', v)}
                data-testid="product-basics-featured-toggle"
                aria-label={t('featuredLabel')}
              />
              <div className="flex-1 text-[13px] font-[550] text-text-default">
                {t('featuredHelp')}
              </div>
            </div>
            {featured && (
              <div className="mt-3 flex items-center gap-3">
                <div className="flex-1">
                  <div className="text-[13px] font-[550] text-text-default">
                    {t('featuredRankLabel')}
                  </div>
                  <div className="text-[11.5px] text-text-muted">{t('featuredRankHelp')}</div>
                </div>
                <div className="w-24">
                  <Controller
                    control={form.control}
                    name="featuredRank"
                    render={({ field }) => (
                      <Input
                        {...field}
                        type="number"
                        inputMode="numeric"
                        step="1"
                        min="0"
                        max="9999"
                        placeholder="1"
                        data-testid="product-basics-featured-rank-input"
                        className={cn(
                          'tabular-nums',
                          errors.featuredRank && 'border-danger ring-[3px] ring-danger-soft',
                        )}
                      />
                    )}
                  />
                </div>
              </div>
            )}
          </div>
          {errors.featuredRank && (
            <p
              data-testid="product-basics-featured-rank-error"
              className="mt-1.5 flex items-center gap-1 text-[11.5px] text-danger"
            >
              <Info className="h-[11px] w-[11px]" strokeWidth={1.8} aria-hidden="true" />
              {t('featuredRankError')}
            </p>
          )}
        </div>

        {/* ── 7b. Offers rail pick (T3.3) ───────────────────────────────── */}
        <div>
          <div className="mb-2 text-[12px] font-semibold uppercase tracking-[0.1px] text-text-default">
            {t('offerLabel')}
          </div>
          <div className="rounded-[10px] border border-border bg-card p-3.5">
            <div className="flex items-center gap-3">
              <Switch
                checked={offer}
                onCheckedChange={(v) => setValue('offer', v)}
                data-testid="product-basics-offer-toggle"
                aria-label={t('offerLabel')}
              />
              <div className="flex-1 text-[13px] font-[550] text-text-default">
                {t('offerHelp')}
              </div>
            </div>
            {offer && (
              <div className="mt-3 flex items-center gap-3">
                <div className="flex-1">
                  <div className="text-[13px] font-[550] text-text-default">
                    {t('featuredRankLabel')}
                  </div>
                  <div className="text-[11.5px] text-text-muted">{t('featuredRankHelp')}</div>
                </div>
                <div className="w-24">
                  <Controller
                    control={form.control}
                    name="offerRank"
                    render={({ field }) => (
                      <Input
                        {...field}
                        type="number"
                        inputMode="numeric"
                        step="1"
                        min="0"
                        max="9999"
                        placeholder="1"
                        data-testid="product-basics-offer-rank-input"
                        className={cn(
                          'tabular-nums',
                          errors.offerRank && 'border-danger ring-[3px] ring-danger-soft',
                        )}
                      />
                    )}
                  />
                </div>
              </div>
            )}
          </div>
          {errors.offerRank && (
            <p
              data-testid="product-basics-offer-rank-error"
              className="mt-1.5 flex items-center gap-1 text-[11.5px] text-danger"
            >
              <Info className="h-[11px] w-[11px]" strokeWidth={1.8} aria-hidden="true" />
              {t('featuredRankError')}
            </p>
          )}
        </div>

        {/* ── 8. Availability ───────────────────────────────────────────── */}
        <div>
          <div className="mb-2 text-[12px] font-semibold uppercase tracking-[0.1px] text-text-default">
            {t('availabilityLabel')}
          </div>
          <div className="flex items-center gap-3 rounded-[10px] border border-border bg-card p-3.5">
            <Switch
              checked={isAvailable}
              onCheckedChange={(v) => setValue('isAvailable', v)}
              data-testid="product-basics-availability-toggle"
              aria-label={t('availabilityLabel')}
            />
            <div className="flex-1">
              <div className="text-[13px] font-[550] text-text-default">{t('inStock')}</div>
              <div className="text-[11.5px] text-text-muted">{t('inStockHelp')}</div>
            </div>
            <button
              type="button"
              data-testid="product-basics-schedule"
              title="Coming soon"
              disabled
              className={cn(
                'inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-[5px] text-[12px] font-medium text-text-muted',
                'opacity-50 cursor-not-allowed',
              )}
            >
              <Clock className="h-[13px] w-[13px]" strokeWidth={1.5} aria-hidden="true" />
              {t('scheduleAvailability')}
            </button>
          </div>
        </div>

        {!hideActions && (
          <div className="mt-6 flex items-center justify-end gap-3 pt-4">
            <Button type="button" variant="outline" onClick={onCancel} disabled={isLoading}>
              {tActions('cancel')}
            </Button>
            <Button type="submit" disabled={isLoading}>
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {product ? tActions('save') : tActions('create')}
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}

export type { ProductFormValues };
