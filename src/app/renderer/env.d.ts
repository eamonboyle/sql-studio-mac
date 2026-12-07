/// <reference types="vite/client" />
import type { SqlStudioBridge } from '@shared/ipc/bridge';

declare global {
  interface Window {
    readonly sqlStudio: SqlStudioBridge;
  }
}
