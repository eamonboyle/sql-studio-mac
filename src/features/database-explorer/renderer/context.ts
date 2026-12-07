import { createContext } from 'react';

/** The explorer's scroll container; every profile tree virtualises against it. */
export const ExplorerScrollContext = createContext<HTMLElement | null>(null);
