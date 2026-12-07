import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from './cn';

export const inputClass =
  'h-6 w-full min-w-0 rounded-control border border-default bg-input px-2 text-sm text-primary ' +
  'placeholder:text-tertiary outline-none transition-colors duration-(--duration-fast) ' +
  'hover:border-strong focus-visible:border-accent focus-visible:outline-none ' +
  'disabled:text-disabled aria-invalid:border-error';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, type = 'text', spellCheck = false, autoComplete = 'off', ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      spellCheck={spellCheck}
      autoComplete={autoComplete}
      className={cn(inputClass, className)}
      {...props}
    />
  );
});
