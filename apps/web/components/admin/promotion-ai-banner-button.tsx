'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Loader2, Lock, Sparkles } from 'lucide-react';
import { api, ApiError } from '@/lib/api/client';
import { toast } from '@/components/ui/toast';
import { useUserPlan } from '@/hooks/use-user-plan';
import { cn } from '@/lib/utils';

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
  const [loading, setLoading] = useState(false);

  if (planLoading) return null;

  if (!hasFeature('aiPromoBanner')) {
    return (
      <div
        data-testid="promotion-ai-banner-locked"
        className="mt-3 flex items-start gap-2.5 rounded-lg border border-border bg-accent-soft px-3 py-2.5"
      >
        <Lock className="mt-0.5 h-[14px] w-[14px] shrink-0 text-accent" strokeWidth={1.5} aria-hidden="true" />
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

  const generate = async () => {
    if (!title || loading) return;
    setLoading(true);
    try {
      const discount =
        values.discountValue === '' || values.discountValue == null ? null : Number(values.discountValue);
      const data = await api.post<{ url: string }>(`/menus/${menuId}/promotions/banner-image`, {
        titleKa: title.slice(0, 120),
        descriptionKa: values.descriptionKa?.trim() || null,
        type: values.type,
        discountValue: values.type === 'PERCENTAGE' && Number.isFinite(discount) ? discount : null,
        productIds: (values.productIds ?? []).slice(0, PROMO_AI_MAX_PRODUCTS),
      });
      onGenerated(data.url);
      toast.success(t('success'));
    } catch (err) {
      const code = err instanceof ApiError ? err.code : null;
      toast.error(
        code === 'AI_NOT_CONFIGURED'
          ? t('notConfigured')
          : code === 'RATE_LIMITED'
            ? t('rateLimited')
            : t('error')
      );
    } finally {
      setLoading(false);
    }
  };

  const isDisabled = disabled || loading || !title;

  return (
    <div className="mt-3" data-testid="promotion-ai-banner">
      <button
        type="button"
        onClick={generate}
        disabled={isDisabled}
        aria-busy={loading}
        data-testid="promotion-ai-banner-button"
        className={cn(
          'inline-flex h-[32px] items-center gap-[6px] rounded-[7px] border border-accent px-[13px] text-[12.5px] font-medium transition-colors',
          'bg-accent-soft text-accent hover:bg-accent hover:text-white',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2',
          'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-accent-soft disabled:hover:text-accent'
        )}
      >
        {loading ? (
          <Loader2 className="h-[14px] w-[14px] animate-spin" strokeWidth={1.5} aria-hidden="true" />
        ) : (
          <Sparkles className="h-[14px] w-[14px]" strokeWidth={1.5} aria-hidden="true" />
        )}
        {loading ? t('generating') : t('button')}
      </button>
      <p className="mt-1.5 text-[12px] text-text-muted" data-testid="promotion-ai-banner-hint">
        {!title ? t('needTitle') : t('hint')}
      </p>
    </div>
  );
}
