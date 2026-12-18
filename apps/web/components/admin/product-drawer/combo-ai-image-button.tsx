'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Lock, Sparkles } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import { AiImageStudio } from '../ai-image-studio';
import type { ComboPickerProduct } from '../combo-items-picker';

// T3.4 — "AI ფოტოს შექმნა": PRO users compose the combo's photo with Gemini
// from the photos of the dishes picked as its components. The result only
// lands in the form's imageUrl; the normal product save persists it.

export const COMBO_AI_MAX_COMPONENTS = 6;

interface ComboAiImageButtonProps {
  menuId?: string;
  componentIds: string[];
  products: ComboPickerProduct[];
  unlocked: boolean;
  disabled?: boolean;
  onGenerated: (url: string) => void;
}

export function ComboAiImageButton({
  menuId,
  componentIds,
  products,
  unlocked,
  disabled,
  onGenerated,
}: ComboAiImageButtonProps) {
  const t = useTranslations('admin.products.form.comboAiImage');

  const selected = products.filter((p) => componentIds.includes(p.id));
  const missingPhotos = selected.filter((p) => !p.imageUrl).length;
  const noPhotos = selected.length > 0 && missingPhotos === selected.length;
  const enoughItems = componentIds.length >= 2;

  if (!unlocked) {
    return (
      <div
        data-testid="product-combo-ai-image-locked"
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
            data-testid="product-combo-ai-image-upgrade"
            className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
          >
            <Sparkles size={13} strokeWidth={1.5} aria-hidden="true" />
            {t('lockedCta')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <AiImageStudio
        key={menuId}
        menuId={menuId ?? ''}
        kind="COMBO"
        testId="product-combo-ai-image"
        payload={{ componentIds: componentIds.slice(0, COMBO_AI_MAX_COMPONENTS) }}
        disabled={disabled}
        canGenerate={enoughItems && !noPhotos}
        buttonLabel={t('button')}
        hint={!enoughItems ? t('needTwo') : noPhotos ? t('noPhotos') : t('hint')}
        onGenerated={onGenerated}
        onError={(err) => {
          const code = err instanceof ApiError ? err.code : null;
          return code === 'COMBO_NO_PHOTOS'
            ? t('noPhotos')
            : code === 'AI_NOT_CONFIGURED'
              ? t('notConfigured')
              : code === 'RATE_LIMITED'
                ? t('rateLimited')
                : t('error');
        }}
      />
      {enoughItems && missingPhotos > 0 && !noPhotos && (
        <p className="mt-1 text-[12px] text-warning" data-testid="product-combo-ai-image-missing">
          {t('missingPhotos', { count: missingPhotos })}
        </p>
      )}
    </>
  );
}
