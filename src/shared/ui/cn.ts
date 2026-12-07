import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      radius: ['control', 'menu'],
      shadow: ['menu', 'dialog'],
      text: ['2xs', 'xs', 'sm', 'md', 'lg'],
    },
  },
});

/** Merge class names; later Tailwind classes win. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
