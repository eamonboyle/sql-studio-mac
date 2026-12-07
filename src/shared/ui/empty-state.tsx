import type { ReactNode } from 'react';
import { cn } from './cn';

/** Plain, useful empty state: optional icon, one-line title, one sentence, optional action. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center px-6 text-center', className)}>
      {icon ? <div className="mb-3 text-tertiary [&_svg]:size-5">{icon}</div> : null}
      <p className="text-sm font-medium text-primary">{title}</p>
      {description ? <p className="mt-1 max-w-60 text-sm text-secondary">{description}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}
