import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './cn';

/**
 * Compact desktop button. 24px tall by default, 4px radius, no shadows.
 * Variants: default (quiet raised), ghost (toolbar), primary (accent; one per surface), danger.
 */
export const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-control',
    'text-sm font-medium select-none outline-none',
    'transition-colors duration-(--duration-fast) ease-out',
    'focus-visible:outline-1 focus-visible:outline-focus focus-visible:-outline-offset-1',
    'disabled:pointer-events-none disabled:text-disabled',
    '[&_svg]:pointer-events-none [&_svg]:shrink-0',
  ],
  {
    variants: {
      variant: {
        default: 'bg-raised text-primary border border-default hover:bg-hover active:bg-pressed',
        ghost: 'text-secondary hover:bg-hover hover:text-primary active:bg-pressed',
        primary: 'bg-accent text-accent-fg hover:bg-accent-hover disabled:bg-hover',
        danger: 'bg-error text-accent-fg hover:opacity-90 disabled:bg-hover',
      },
      size: {
        sm: 'h-5 px-1.5 text-xs',
        md: 'h-6 px-2',
        lg: 'h-7 px-3',
        icon: 'size-6',
        'icon-sm': 'size-5',
      },
    },
    defaultVariants: { variant: 'default', size: 'md' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, type = 'button', ...props },
  ref,
) {
  return <button ref={ref} type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
});
