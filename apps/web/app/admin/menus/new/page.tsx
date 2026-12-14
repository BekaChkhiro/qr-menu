'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowLeft, ArrowRight, FilePlus2, Sparkles, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { MenuForm } from '@/components/admin/menu-form';
import { useCreateMenu } from '@/hooks/use-menus';
import { MenuAiImport } from '@/components/admin/menu-ai-import';
import type { CreateMenuInput } from '@/lib/validations/menu';

// T3.6 — first step: a blank menu (the original form, unchanged) or an AI
// import of a short sample from photos / a PDF / a link.
type Mode = 'choose' | 'blank' | 'ai';

export default function NewMenuPage() {
  const router = useRouter();
  const createMenu = useCreateMenu();
  const t = useTranslations('admin.menus');
  const tImport = useTranslations('admin.menuImport');
  const [mode, setMode] = useState<Mode>('choose');

  const handleSubmit = async (data: CreateMenuInput) => {
    const menu = await createMenu.mutateAsync(data);
    router.push(`/admin/menus/${menu.id}`);
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-center gap-4">
        {mode === 'choose' ? (
          <Button variant="ghost" size="icon" asChild>
            <Link href="/admin/menus" aria-label={tImport('back')}>
              <ArrowLeft className="h-4 w-4" />
            </Link>
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            aria-label={tImport('back')}
            data-testid="new-menu-back"
            onClick={() => setMode('choose')}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
        )}
        <div>
          <h1 className="text-3xl font-bold tracking-tight">
            {mode === 'ai' ? tImport('ai.title') : t('create')}
          </h1>
        </div>
      </div>

      {mode === 'choose' && (
        <div data-testid="new-menu-choose" className="space-y-4">
          <p className="text-[14px] leading-[1.55] text-text-muted">{tImport('chooseSubtitle')}</p>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <ChoiceCard
              testId="new-menu-choice-blank"
              icon={FilePlus2}
              title={tImport('blank.title')}
              description={tImport('blank.description')}
              onClick={() => setMode('blank')}
            />
            <ChoiceCard
              testId="new-menu-choice-ai"
              icon={Sparkles}
              title={tImport('ai.title')}
              description={tImport('ai.description')}
              badge={tImport('ai.badge')}
              onClick={() => setMode('ai')}
            />
          </div>
        </div>
      )}

      {mode === 'ai' && <MenuAiImport />}

      {mode === 'blank' && (
        <Card>
          <CardHeader>
            <CardTitle>{t('form.name')}</CardTitle>
          </CardHeader>
          <CardContent>
            <MenuForm
              onSubmit={handleSubmit}
              isLoading={createMenu.isPending}
            />
            {createMenu.error && (
              <p className="mt-4 text-sm text-destructive">
                {createMenu.error.message}
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ChoiceCard({
  testId,
  icon: Icon,
  title,
  description,
  badge,
  onClick,
}: {
  testId: string;
  icon: LucideIcon;
  title: string;
  description: string;
  badge?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="group flex flex-col items-start gap-3 rounded-[12px] border border-border bg-card p-5 text-left transition-all duration-150 hover:-translate-y-[1px] hover:border-accent hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
    >
      <div className="flex w-full items-center justify-between">
        <span className="flex h-9 w-9 items-center justify-center rounded-[8px] bg-accent-soft text-accent">
          <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
        </span>
        {badge && (
          <span className="rounded-[6px] bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent">
            {badge}
          </span>
        )}
      </div>
      <div>
        <div className="text-[14px] font-semibold text-text-default">{title}</div>
        <p className="mt-1 text-[12.5px] leading-[1.5] text-text-muted">{description}</p>
      </div>
      <ArrowRight
        size={14}
        strokeWidth={1.5}
        aria-hidden="true"
        className="text-accent transition-transform group-hover:translate-x-0.5"
      />
    </button>
  );
}
