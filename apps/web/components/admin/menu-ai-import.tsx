'use client';

// T3.6 — "AI-ით იმპორტი": the owner gives a paper menu (≤5 photos or one
// PDF) or a link; Gemini returns a SAMPLE (≤3 categories × ≤5 dishes) that is
// editable here, then "მენიუს შექმნა" creates a DRAFT menu and opens the editor.

import { useEffect, useRef, useState } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import {
  Camera,
  FileText,
  ImagePlus,
  Link2,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Segmented, SegmentedItem } from '@/components/ui/segmented';
import { importErrorKey, requestImport, type ImportFailure } from '@/lib/ai/import-request';
import { queryKeys } from '@/lib/query/query-keys';
import { cn } from '@/lib/utils';

type Source = 'photos' | 'file' | 'link';

const MAX_PHOTOS = 5;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const IMAGE_EXT = /\.(jpe?g|png|webp|heic|heif)$/i;
const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif';
/** Photos are shrunk in the browser so 5 of them fit one request comfortably. */
const SHRINK_MAX_EDGE = 2000;

interface SampleProduct {
  nameKa: string;
  nameEn?: string;
  nameRu?: string;
  descriptionKa?: string;
  price: number | null;
}
interface SampleCategory {
  nameKa: string;
  nameEn?: string;
  nameRu?: string;
  products: SampleProduct[];
}
interface MenuSample {
  menuName?: string;
  currency?: string;
  categories: SampleCategory[];
}

interface DraftProduct extends Omit<SampleProduct, 'price'> {
  key: string;
  price: string;
}
interface DraftCategory extends Omit<SampleCategory, 'products'> {
  key: string;
  products: DraftProduct[];
}

let keySeq = 0;
const nextKey = () => `k${++keySeq}`;

function isImage(file: File): boolean {
  return IMAGE_TYPES.includes(file.type.toLowerCase()) || IMAGE_EXT.test(file.name);
}
function isPdf(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

/** Re-encode large JPG/PNG/WEBP photos as ≤2000px JPEG. HEIC passes through. */
async function shrinkImage(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/i.test(file.type) || file.size < 1.5 * 1024 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, SHRINK_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85)
    );
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, '.jpg'), { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

function toDraft(sample: MenuSample): DraftCategory[] {
  return sample.categories.map((c) => ({
    ...c,
    key: nextKey(),
    products: c.products.map((p) => ({
      ...p,
      key: nextKey(),
      price: p.price == null ? '' : String(p.price),
    })),
  }));
}

function parsePrice(value: string): number | null {
  const n = Number(value.replace(',', '.').trim());
  return value.trim() === '' || !Number.isFinite(n) || n < 0 ? null : Math.round(n * 100) / 100;
}

/** Log the real cause; the UI shows only the mapped message. */
function logFailure(step: 'preview' | 'create', failure: ImportFailure) {
  console.error(`[menu-import] ${step} failed`, {
    status: failure.status,
    code: failure.code,
    error: failure.error,
  });
}

export function MenuAiImport() {
  const t = useTranslations('admin.menuImport');
  const studio = useTranslations('admin.aiStudio');
  const [instruction, setInstruction] = useState('');
  const [lastInstruction, setLastInstruction] = useState('');
  const router = useRouter();
  const queryClient = useQueryClient();

  const [source, setSource] = useState<Source>('photos');
  const [photos, setPhotos] = useState<File[]>([]);
  const [pdf, setPdf] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [creating, setCreating] = useState(false);

  const [menuName, setMenuName] = useState('');
  const [draft, setDraft] = useState<DraftCategory[] | null>(null);

  useEffect(() => {
    if (!analyzing) return;
    const started = Date.now();
    setElapsed(0);
    const id = window.setInterval(() => setElapsed((Date.now() - started) / 1000), 500);
    return () => window.clearInterval(id);
  }, [analyzing]);

  const failureText = (failure: ImportFailure) => t(`errors.${importErrorKey(failure)}`);

  const addFiles = (list: FileList | File[]) => {
    const files = Array.from(list);
    if (files.length === 0) return;
    setError(null);
    if (source === 'file') {
      const file = files[0];
      if (files.length > 1 || !isPdf(file)) return setError(t('errors.unsupportedFile'));
      if (file.size > MAX_PDF_BYTES) return setError(t('errors.fileTooLarge'));
      setPdf(file);
      return;
    }
    if (files.some(isPdf)) return setError(t('errors.mixed'));
    if (!files.every(isImage)) return setError(t('errors.unsupportedFile'));
    if (files.some((f) => f.size > MAX_PHOTO_BYTES)) return setError(t('errors.fileTooLarge'));
    if (photos.length + files.length > MAX_PHOTOS) return setError(t('errors.tooManyPhotos'));
    setPhotos((prev) => [...prev, ...files]);
  };

  const canAnalyze =
    !analyzing &&
    ((source === 'photos' && photos.length > 0) ||
      (source === 'file' && !!pdf) ||
      (source === 'link' && url.trim().length > 3));

  const analyze = async () => {
    if (!canAnalyze) return;
    setError(null);
    setRetrying(false);
    setAnalyzing(true);
    try {
      let init: RequestInit;
      if (source === 'link') {
        init = {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: url.trim(), instruction }),
        };
      } else {
        const form = new FormData();
        form.append('instruction', instruction);
        const files = source === 'file' && pdf ? [pdf] : await Promise.all(photos.map(shrinkImage));
        files.forEach((f) => form.append('files', f, f.name));
        init = { method: 'POST', body: form };
      }
      // One automatic retry on a dropped connection or a 5xx (T3.8).
      const result = await requestImport<MenuSample>('/api/menus/import/preview', init, {
        onRetry: (failure) => {
          logFailure('preview', failure);
          setRetrying(true);
        },
      });
      if (!result.ok) {
        logFailure('preview', result.failure);
        setError(
          result.failure.code === 'VALIDATION_ERROR' && source === 'link'
            ? t('errors.invalidUrl')
            : failureText(result.failure)
        );
        return;
      }
      const sample = result.data;
      setMenuName(sample.menuName ?? '');
      setDraft(toDraft(sample));
      setLastInstruction(instruction);
    } catch (error) {
      // shrinkImage or FormData failed before any request was made.
      logFailure('preview', { status: null, code: null, error });
      setError(t('errors.generic'));
    } finally {
      setAnalyzing(false);
      setRetrying(false);
    }
  };

  const updateCategory = (key: string, patch: Partial<DraftCategory>) =>
    setDraft((d) => d && d.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  const updateProduct = (catKey: string, key: string, patch: Partial<DraftProduct>) =>
    setDraft(
      (d) =>
        d &&
        d.map((c) =>
          c.key === catKey
            ? { ...c, products: c.products.map((p) => (p.key === key ? { ...p, ...patch } : p)) }
            : c
        )
    );

  const create = async () => {
    if (!draft || creating) return;
    const categories = draft
      .map((c) => ({
        nameKa: c.nameKa.trim(),
        nameEn: c.nameEn ?? null,
        nameRu: c.nameRu ?? null,
        products: c.products
          .filter((p) => p.nameKa.trim())
          .map((p) => ({
            nameKa: p.nameKa.trim(),
            nameEn: p.nameEn ?? null,
            nameRu: p.nameRu ?? null,
            descriptionKa: p.descriptionKa ?? null,
            price: parsePrice(p.price),
          })),
      }))
      .filter((c) => c.nameKa);
    if (categories.length === 0) return setError(t('errors.emptyPreview'));
    setError(null);
    setCreating(true);
    const name = menuName.trim() || categories[0].nameKa;
    // No automatic retry here: creating is not idempotent (a retry after a
    // lost response could create the menu twice).
    const result = await requestImport<{ id: string }>(
      '/api/menus/import/create',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, categories }),
      },
      { retries: 0 }
    );
    if (!result.ok) {
      logFailure('create', result.failure);
      setError(failureText(result.failure));
      setCreating(false);
      return;
    }
    queryClient.invalidateQueries({ queryKey: queryKeys.menus.all });
    router.push(`/admin/menus/${result.data.id}`);
  };

  const resetSource = () => {
    setDraft(null);
    setError(null);
  };

  const instructionInput = (
    <div className="mt-4 space-y-2 rounded-lg border border-border p-3">
      <label htmlFor="menu-ai-instruction" className="block text-[12px] font-medium">
        {studio('instructionLabel')}
      </label>
      <Textarea
        id="menu-ai-instruction"
        data-testid="menu-ai-import-instruction"
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        maxLength={2000}
        showCount
        disabled={analyzing || creating}
        placeholder={studio('importPlaceholder')}
      />
    </div>
  );

  // ── Preview ──────────────────────────────────────────────────────────────
  if (draft) {
    return (
      <div data-testid="menu-ai-import-preview" className="space-y-4">
        <div className="rounded-[12px] border border-border bg-card p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[15px] font-semibold text-text-default">{t('previewTitle')}</h2>
              <p className="mt-1 text-[12.5px] leading-[1.5] text-text-muted">{t('previewHint')}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={RotateCcw}
              onClick={resetSource}
              disabled={analyzing || creating}
            >
              {t('startOver')}
            </Button>
          </div>
          <label className="mt-4 block">
            <span className="mb-1.5 block text-[12px] font-medium text-text-default">
              {t('menuName')}
            </span>
            <Input
              data-testid="menu-ai-import-name"
              value={menuName}
              maxLength={100}
              placeholder={t('menuNamePlaceholder')}
              onChange={(e) => setMenuName(e.target.value)}
            />
          </label>
        </div>

        {lastInstruction && (
          <p className="ml-6 whitespace-pre-wrap rounded-lg bg-accent-soft p-3 text-[12px]">
            {lastInstruction}
          </p>
        )}
        {instructionInput}
        <Button
          type="button"
          variant="secondary"
          leadingIcon={Sparkles}
          loading={analyzing}
          disabled={!canAnalyze || creating}
          onClick={analyze}
        >
          {studio('refineImport')}
        </Button>

        {draft.map((cat) => (
          <section
            key={cat.key}
            data-testid="menu-ai-import-category"
            className="rounded-[12px] border border-border bg-card"
          >
            <div className="flex items-center gap-2 border-b border-border-soft px-4 py-3">
              <Input
                aria-label={t('categoryName')}
                data-testid="menu-ai-import-category-name"
                value={cat.nameKa}
                maxLength={100}
                className="font-semibold"
                onChange={(e) => updateCategory(cat.key, { nameKa: e.target.value })}
              />
              <span className="shrink-0 text-[11.5px] tabular-nums text-text-subtle">
                {t('productsCount', { count: cat.products.length })}
              </span>
              <Button
                variant="ghost"
                size="md"
                iconOnly
                leadingIcon={Trash2}
                aria-label={t('deleteCategory')}
                data-testid="menu-ai-import-category-delete"
                onClick={() => setDraft((d) => d && d.filter((c) => c.key !== cat.key))}
              />
            </div>
            <ul className="divide-y divide-border-soft">
              {cat.products.map((p) => (
                <li
                  key={p.key}
                  data-testid="menu-ai-import-product"
                  className="flex items-center gap-2 px-4 py-2.5"
                >
                  <Input
                    size="sm"
                    aria-label={t('productName')}
                    data-testid="menu-ai-import-product-name"
                    value={p.nameKa}
                    maxLength={100}
                    onChange={(e) => updateProduct(cat.key, p.key, { nameKa: e.target.value })}
                  />
                  <Input
                    size="sm"
                    numeric
                    inputMode="decimal"
                    aria-label={t('price')}
                    data-testid="menu-ai-import-product-price"
                    value={p.price}
                    placeholder="0"
                    suffix="₾"
                    className="w-[104px] shrink-0"
                    onChange={(e) =>
                      updateProduct(cat.key, p.key, {
                        price: e.target.value.replace(/[^\d.,]/g, ''),
                      })
                    }
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    leadingIcon={X}
                    aria-label={t('deleteProduct')}
                    data-testid="menu-ai-import-product-delete"
                    onClick={() =>
                      updateCategory(cat.key, {
                        products: cat.products.filter((x) => x.key !== p.key),
                      })
                    }
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}

        {error && <ErrorNote text={error} />}

        <div className="flex justify-end">
          <Button
            size="lg"
            data-testid="menu-ai-import-create"
            loading={creating}
            disabled={creating || analyzing || draft.length === 0}
            onClick={create}
          >
            {creating ? t('creating') : t('create')}
          </Button>
        </div>
      </div>
    );
  }

  // ── Source picker ────────────────────────────────────────────────────────
  const stage =
    elapsed < 2 ? 'uploading' : elapsed < 12 ? 'reading' : elapsed < 25 ? 'extracting' : 'almost';
  // Eases toward 95% over ~30s; the answer jumps it to the preview anyway.
  const progress = Math.min(95, Math.round(100 * (1 - Math.exp(-elapsed / 12))));

  return (
    <div data-testid="menu-ai-import" className="rounded-[12px] border border-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={source}
          ariaLabel={t('sourceLabel')}
          onValueChange={(v) => {
            if (analyzing) return;
            setSource(v as Source);
            setError(null);
          }}
        >
          <SegmentedItem value="photos" data-testid="menu-ai-import-tab-photos">
            <span className="inline-flex items-center gap-1.5">
              <Camera size={14} strokeWidth={1.5} aria-hidden="true" />
              {t('tabs.photos')}
            </span>
          </SegmentedItem>
          <SegmentedItem value="file" data-testid="menu-ai-import-tab-file">
            <span className="inline-flex items-center gap-1.5">
              <FileText size={14} strokeWidth={1.5} aria-hidden="true" />
              {t('tabs.file')}
            </span>
          </SegmentedItem>
          <SegmentedItem value="link" data-testid="menu-ai-import-tab-link">
            <span className="inline-flex items-center gap-1.5">
              <Link2 size={14} strokeWidth={1.5} aria-hidden="true" />
              {t('tabs.link')}
            </span>
          </SegmentedItem>
        </Segmented>
      </div>

      <div className="mt-4">
        {source === 'link' ? (
          <label className="block">
            <span className="mb-1.5 block text-[12px] font-medium text-text-default">
              {t('link.label')}
            </span>
            <Input
              data-testid="menu-ai-import-url"
              type="url"
              inputMode="url"
              icon={Link2}
              value={url}
              disabled={analyzing}
              placeholder={t('link.placeholder')}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') analyze();
              }}
            />
            <span className="mt-1.5 block text-[11.5px] text-text-subtle">{t('link.hint')}</span>
          </label>
        ) : (
          <FileDrop
            key={source}
            source={source}
            disabled={analyzing}
            label={source === 'photos' ? t('photos.drop') : t('file.drop')}
            hint={source === 'photos' ? t('photos.hint') : t('file.hint')}
            onFiles={addFiles}
          />
        )}

        {source === 'photos' && photos.length > 0 && (
          <ul data-testid="menu-ai-import-files" className="mt-3 flex flex-wrap gap-2">
            {photos.map((f, i) => (
              <FileChip
                key={`${f.name}-${i}`}
                name={f.name}
                removeLabel={t('photos.remove', { name: f.name })}
                disabled={analyzing}
                onRemove={() => setPhotos((prev) => prev.filter((_, j) => j !== i))}
              />
            ))}
          </ul>
        )}
        {source === 'file' && pdf && (
          <ul data-testid="menu-ai-import-files" className="mt-3 flex flex-wrap gap-2">
            <FileChip
              name={pdf.name}
              removeLabel={t('photos.remove', { name: pdf.name })}
              disabled={analyzing}
              onRemove={() => setPdf(null)}
            />
          </ul>
        )}
      </div>

      {instructionInput}
      <p className="mt-4 flex items-start gap-2 rounded-[8px] bg-accent-soft px-3 py-2.5 text-[12px] leading-[1.5] text-text-muted">
        <Sparkles
          size={14}
          strokeWidth={1.5}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-accent"
        />
        {t('sampleNote')}
      </p>

      {error && <ErrorNote text={error} />}

      {analyzing ? (
        <div
          data-testid="menu-ai-import-progress"
          className="mt-4"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center gap-2 text-[13px] font-medium text-text-default">
            <Loader2
              size={14}
              strokeWidth={1.5}
              aria-hidden="true"
              className="animate-spin text-accent"
            />
            {retrying ? t('progress.retrying') : t(`progress.${stage}`)}
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-chip">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-500"
              style={{ width: `${progress}%` }}
            />
          </div>
          <p className="mt-1.5 text-[11.5px] text-text-subtle">{t('progress.note')}</p>
        </div>
      ) : (
        <div className="mt-4 flex justify-end">
          <Button
            data-testid="menu-ai-import-analyze"
            leadingIcon={Sparkles}
            disabled={!canAnalyze}
            onClick={analyze}
          >
            {t('analyze')}
          </Button>
        </div>
      )}
    </div>
  );
}

function ErrorNote({ text }: { text: string }) {
  return (
    <p
      role="alert"
      data-testid="menu-ai-import-error"
      className="mt-3 rounded-[8px] border border-danger bg-danger-soft px-3 py-2 text-[12.5px] text-danger"
    >
      {text}
    </p>
  );
}

function FileChip({
  name,
  removeLabel,
  disabled,
  onRemove,
}: {
  name: string;
  removeLabel: string;
  disabled?: boolean;
  onRemove: () => void;
}) {
  return (
    <li className="inline-flex max-w-[220px] items-center gap-1.5 rounded-[6px] border border-border bg-chip py-1 pl-2.5 pr-1 text-[12px] text-text-default">
      <span className="truncate">{name}</span>
      <button
        type="button"
        aria-label={removeLabel}
        disabled={disabled}
        onClick={onRemove}
        className="rounded-[4px] p-0.5 text-text-muted hover:text-text-default disabled:opacity-50"
      >
        <X size={12} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </li>
  );
}

function FileDrop({
  source,
  label,
  hint,
  disabled,
  onFiles,
}: {
  source: 'photos' | 'file';
  label: string;
  hint: string;
  disabled?: boolean;
  onFiles: (files: FileList) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const Icon = source === 'photos' ? ImagePlus : FileText;

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      data-testid="menu-ai-import-drop"
      aria-disabled={disabled || undefined}
      onClick={() => !disabled && inputRef.current?.click()}
      onKeyDown={(e) => {
        if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled) onFiles(e.dataTransfer.files);
      }}
      className={cn(
        'flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[8px] border-[1.5px] border-dashed px-4 py-8 text-center transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        over ? 'border-accent bg-accent-soft text-accent' : 'border-border bg-bg text-text-muted',
        disabled && 'cursor-not-allowed opacity-60'
      )}
    >
      <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
      <span className="text-[13px] font-medium text-text-default">{label}</span>
      <span className="text-[11.5px] text-text-subtle">{hint}</span>
      <input
        ref={inputRef}
        type="file"
        hidden
        data-testid="menu-ai-import-input"
        multiple={source === 'photos'}
        accept={source === 'photos' ? PHOTO_ACCEPT : 'application/pdf,.pdf'}
        onChange={(e) => {
          if (e.target.files) onFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}
