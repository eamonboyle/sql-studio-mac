import { useEffect } from 'react';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { Button, cn } from '@shared/ui';
import { useExportsStore, type Toast } from './exportsStore';

const LIFETIME_MS = { success: 10_000, info: 5_000, error: 14_000 } as const;

const ICONS = {
  success: <CheckCircle2 size={15} strokeWidth={1.75} className="mt-px shrink-0 text-success" />,
  info: <Info size={15} strokeWidth={1.75} className="mt-px shrink-0 text-secondary" />,
  error: <XCircle size={15} strokeWidth={1.75} className="mt-px shrink-0 text-error" />,
};

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useExportsStore((s) => s.dismissToast);
  useEffect(() => {
    const timer = setTimeout(() => dismiss(toast.id), LIFETIME_MS[toast.tone]);
    return () => clearTimeout(timer);
  }, [toast.id, toast.tone, dismiss]);
  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      data-testid="export-toast"
      data-tone={toast.tone}
      className={cn(
        'pointer-events-auto flex w-96 items-start gap-2 rounded-menu border border-default bg-raised p-3 text-primary shadow-menu',
        toast.tone === 'error' && 'border-error',
      )}
    >
      {ICONS[toast.tone]}
      <div className="min-w-0 flex-1">
        <div className="text-sm leading-snug break-words">{toast.title}</div>
        {toast.detail ? (
          <div className="mt-0.5 text-xs leading-snug break-words text-secondary">{toast.detail}</div>
        ) : null}
        {toast.action ? (
          <Button
            variant="default"
            size="sm"
            className="mt-2"
            onClick={() => {
              toast.action!.run();
              dismiss(toast.id);
            }}
          >
            {toast.action.label}
          </Button>
        ) : null}
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => dismiss(toast.id)}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-control text-secondary hover:bg-hover hover:text-primary"
      >
        <X size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** Bottom-right stack, above the status bar. Mounted once by startExports(). */
export function ToastHost() {
  const toasts = useExportsStore((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed right-4 bottom-9 z-[60] flex flex-col items-end gap-2">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>
  );
}
