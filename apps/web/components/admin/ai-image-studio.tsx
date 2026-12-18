'use client';

import { useId, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Sparkles } from 'lucide-react';
import { api } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';

interface GeneratedImage {
  id: string;
  url: string;
  prompt: string;
  parentId: string | null;
  createdAt: string;
}
interface GalleryPage {
  images: GeneratedImage[];
  nextCursor: string | null;
}

/** Shared by both drawers; history belongs to the menu, including unsaved drafts. */
export function AiImageStudio({
  menuId,
  kind,
  payload,
  disabled,
  canGenerate,
  buttonLabel,
  hint,
  testId,
  onGenerated,
  onError,
}: {
  menuId: string;
  kind: 'COMBO' | 'BANNER';
  payload: Record<string, unknown>;
  disabled?: boolean;
  canGenerate: boolean;
  buttonLabel: string;
  hint: string;
  testId: string;
  onGenerated: (url: string) => void;
  onError: (error: unknown) => string;
}) {
  const t = useTranslations('admin.aiStudio');
  const inputId = useId();
  const queryClient = useQueryClient();
  const [instruction, setInstruction] = useState('');
  const [selected, setSelected] = useState<GeneratedImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const queryKey = ['menus', menuId, 'ai-images', kind];
  const gallery = useInfiniteQuery({
    queryKey,
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api.get<GalleryPage>(
        `/menus/${menuId}/ai-images?kind=${kind}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!menuId,
  });
  const mutation = useMutation({
    retry: false,
    mutationFn: (body: Record<string, unknown>) =>
      api.post<{ url: string; image: GeneratedImage }>(
        `/menus/${menuId}/${kind === 'COMBO' ? 'products/combo-image' : 'promotions/banner-image'}`,
        body
      ),
    onSuccess: (data) => {
      // Update the cache even if the drawer closed while generation was running.
      queryClient.setQueryData<{ pages: GalleryPage[]; pageParams: string[] }>(queryKey, (old) => ({
        pages: [
          {
            images: [
              data.image,
              ...(old?.pages[0]?.images ?? []).filter((i) => i.id !== data.image.id),
            ],
            nextCursor: old?.pages[0]?.nextCursor ?? null,
          },
          ...(old?.pages.slice(1) ?? []),
        ],
        pageParams: old?.pageParams ?? [''],
      }));
      void queryClient.invalidateQueries({ queryKey });
      setSelected(data.image);
      setInstruction('');
      onGenerated(data.url);
      toast.success(t('saved'));
    },
    onError: (err) => setError(onError(err)),
    onSettled: () => {
      sending.current = false;
    },
  });
  const images = gallery.data?.pages.flatMap((p) => p.images) ?? [];
  const busy = mutation.isPending;
  const send = () => {
    if (sending.current || disabled || !menuId || (selected ? !instruction.trim() : !canGenerate))
      return;
    sending.current = true;
    setError(null);
    mutation.mutate(
      selected
        ? { parentId: selected.id, instruction: instruction.trim() }
        : { ...payload, instruction: instruction.trim() }
    );
  };

  return (
    <section
      data-testid={testId}
      className="mt-3 space-y-3 rounded-card border border-border bg-card p-3"
      aria-label={t('title')}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold">
          <Sparkles size={14} strokeWidth={1.5} aria-hidden="true" />
          {t('title')}
        </h3>
        {selected && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy || disabled}
            onClick={() => {
              setSelected(null);
              setError(null);
            }}
          >
            {t('newImage')}
          </Button>
        )}
      </div>
      {selected && (
        <div className="space-y-2" data-testid="ai-image-selected">
          {selected.prompt && (
            <p className="ml-6 whitespace-pre-wrap break-words rounded-lg bg-accent-soft p-3 text-[12px]">
              {selected.prompt}
            </p>
          )}
          {/* Cloudinary serves the stored version; no regeneration on selection. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={selected.url}
            alt={t('selected')}
            className={cn(
              'max-h-64 w-full rounded-lg bg-bg object-contain',
              kind === 'BANNER' ? 'aspect-video' : 'aspect-square'
            )}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] text-text-muted">{t('editHint')}</p>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy || disabled}
              data-testid="ai-image-use"
              onClick={() => {
                onGenerated(selected.url);
                toast.success(t('applied'));
              }}
            >
              {t('useImage')}
            </Button>
          </div>
        </div>
      )}
      <label htmlFor={inputId} className="block text-[12px] font-medium">
        {selected ? t('editLabel') : t('instructionLabel')}
      </label>
      <Textarea
        id={inputId}
        data-testid="ai-image-instruction"
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        disabled={busy || disabled}
        maxLength={2000}
        showCount
        placeholder={selected ? t('editPlaceholder') : t('placeholder')}
      />
      <Button
        type="button"
        size="sm"
        variant="secondary"
        leadingIcon={Sparkles}
        loading={busy}
        aria-busy={busy}
        data-testid={`${testId}-button`}
        onClick={send}
        disabled={disabled || busy || !menuId || (selected ? !instruction.trim() : !canGenerate)}
      >
        {busy ? t('working') : selected ? t('edit') : buttonLabel}
      </Button>
      <p className="text-[12px] text-text-muted" data-testid={`${testId}-hint`}>
        {selected ? t('versionsHint') : hint}
      </p>
      {busy && (
        <p role="status" className="text-[12px] text-text-muted">
          {t('working')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-[12px] text-danger">
          {error}
        </p>
      )}
      <div className="border-t border-border pt-3">
        <h4 className="text-[12px] font-semibold">{t('gallery')}</h4>
        <p className="mt-1 text-[12px] text-text-muted">{t('galleryHint')}</p>
        {gallery.isPending && (
          <p role="status" className="mt-2 text-[12px] text-text-muted">
            {t('loading')}
          </p>
        )}
        {gallery.isError && (
          <div role="alert" className="mt-2 text-[12px] text-danger">
            {t('loadError')}{' '}
            <Button type="button" variant="ghost" size="sm" onClick={() => gallery.refetch()}>
              {t('retry')}
            </Button>
          </div>
        )}
        {!gallery.isPending && !gallery.isError && !images.length && (
          <p className="mt-2 text-[12px] text-text-muted">{t('empty')}</p>
        )}
        <div
          className="mt-2 grid max-h-64 grid-cols-3 gap-2 overflow-y-auto"
          data-testid="ai-image-gallery"
        >
          {images.map((image, index) => (
            <button
              key={image.id}
              type="button"
              data-testid="ai-image-version"
              aria-label={t('version', { number: images.length - index })}
              aria-pressed={selected?.id === image.id}
              title={image.prompt || t('generated')}
              disabled={busy || disabled}
              onClick={() => {
                setSelected(image);
                setError(null);
              }}
              className={cn(
                'overflow-hidden rounded-lg border p-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50',
                selected?.id === image.id ? 'border-accent bg-accent-soft' : 'border-border'
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={image.url}
                alt={image.prompt || t('generated')}
                loading="lazy"
                className="aspect-square w-full rounded-sm object-cover"
              />
              <span className="mt-1 block truncate text-[12px] text-text-muted">
                {image.parentId ? t('edited') : t('generated')}
              </span>
              {image.prompt && (
                <span className="mt-1 line-clamp-2 block text-[12px]">{image.prompt}</span>
              )}
            </button>
          ))}
        </div>
        {gallery.hasNextPage && (
          <Button
            type="button"
            className="mt-2"
            variant="ghost"
            size="sm"
            loading={gallery.isFetchingNextPage}
            onClick={() => gallery.fetchNextPage()}
          >
            {t('more')}
          </Button>
        )}
      </div>
    </section>
  );
}
