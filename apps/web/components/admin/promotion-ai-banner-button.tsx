'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Lock, Sparkles } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import { useUserPlan } from '@/hooks/use-user-plan';
import { AiImageStudio } from './ai-image-studio';

// T3.5 — "AI ბანერის შექმნა": PRO users generate a text-free 16:9 promotion
// banner with Gemini from the drawer's CURRENT (unsaved) values, so it works
// for new promotions too. The result only lands in the form's imageUrl; the
// normal promotion save persists it.

export const PROMO_AI_MAX_PRODUCTS = 4;

export interface PromotionAiBannerValues {
  titleKa: string;
  descriptionKa?: string | null;
  type: 'PERCENTAGE' | 'BANNER' | 'COMBO';
  discountValue?: string | number | null;
  productIds?: string[];
}

interface PromotionAiBannerButtonProps {
  menuId: string;
  values: PromotionAiBannerValues;
  disabled?: boolean;
  onGenerated: (url: string) => void;
}

export function PromotionAiBannerButton({
  menuId,
  values,
  disabled,
  onGenerated,
}: PromotionAiBannerButtonProps) {
  const t = useTranslations('admin.promotions.drawer.aiBanner');
  const { hasFeature, isLoading: planLoading } = useUserPlan();

  if (planLoading) return null;

  if (!hasFeature('aiPromoBanner')) {
    return (
      <div
        data-testid="promotion-ai-banner-locked"
        className="mt-3 flex items-start gap-2.5 rounded-lg border border-border bg-accent-soft px-3 py-2.5"
      >
        <Lock
          className="mt-0.5 h-[14px] w-[14px] shrink-0 text-accent"
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-semibold text-text-default">{t('lockedTitle')}</div>
          <p className="mt-0.5 text-[12px] leading-[1.5] text-text-muted">{t('lockedBody')}</p>
          <Link
            href="/admin/settings/billing"
            data-testid="promotion-ai-banner-upgrade"
            className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
          >
            <Sparkles size={13} strokeWidth={1.5} aria-hidden="true" />
            {t('lockedCta')}
          </Link>
        </div>
      </div>
    );
  }

  const title = values.titleKa.trim();

  const discount =
    values.discountValue === '' || values.discountValue == null
      ? null
      : Number(values.discountValue);
  return (
    <AiImageStudio
      key={menuId}
      menuId={menuId}
      kind="BANNER"
      testId="promotion-ai-banner"
      payload={{
        titleKa: title.slice(0, 120),
        descriptionKa: values.descriptionKa?.trim() || null,
        type: values.type,
        discountValue: values.type === 'PERCENTAGE' && Number.isFinite(discount) ? discount : null,
        productIds: (values.productIds ?? []).slice(0, PROMO_AI_MAX_PRODUCTS),
      }}
      disabled={disabled}
      canGenerate={!!title}
      buttonLabel={t('button')}
      hint={!title ? t('needTitle') : t('hint')}
      onGenerated={onGenerated}
      onError={(err) => {
        const code = err instanceof ApiError ? err.code : null;
        return code === 'AI_NOT_CONFIGURED'
          ? t('notConfigured')
          : code === 'RATE_LIMITED'
            ? t('rateLimited')
            : t('error');
      }}
    />
  );
}
