import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '@shared/ui';

/**
 * Hairline splitter with a wider invisible hit area. Reports absolute pointer positions
 * (clientX for vertical, clientY for horizontal) while dragging.
 */
export function Resizer({
  orientation,
  onResize,
  onResizeEnd,
  onDoubleClick,
  onKeyboardStep,
  label,
  className,
}: {
  /** 'vertical' = a vertical bar resizing columns; 'horizontal' = a horizontal bar resizing rows. */
  orientation: 'vertical' | 'horizontal';
  onResize: (position: number) => void;
  onResizeEnd?: () => void;
  onDoubleClick?: () => void;
  onKeyboardStep?: (delta: number) => void;
  label: string;
  className?: string;
}) {
  const dragging = useRef(false);
  const vertical = orientation === 'vertical';

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.style.cursor = vertical ? 'col-resize' : 'row-resize';
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragging.current) onResize(vertical ? e.clientX : e.clientY);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
    document.body.style.cursor = '';
    onResizeEnd?.();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!onKeyboardStep) return;
    const step = e.shiftKey ? 40 : 10;
    const back = vertical ? 'ArrowLeft' : 'ArrowUp';
    const fwd = vertical ? 'ArrowRight' : 'ArrowDown';
    if (e.key === back) onKeyboardStep(-step);
    else if (e.key === fwd) onKeyboardStep(step);
    else return;
    e.preventDefault();
  };

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      className={cn(
        'group relative z-10 shrink-0 bg-default outline-none',
        vertical ? 'w-px cursor-col-resize' : 'h-px cursor-row-resize',
        className,
      )}
    >
      <div
        className={cn(
          'absolute transition-colors duration-(--duration-base) group-hover:bg-accent/60 group-focus-visible:bg-accent group-active:bg-accent',
          vertical ? 'inset-y-0 -left-[2px] w-[5px]' : 'inset-x-0 -top-[2px] h-[5px]',
        )}
      />
    </div>
  );
}
