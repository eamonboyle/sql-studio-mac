/**
 * exports renderer entry. `startExports()` (called once from the app shell) adds the Export menu to the
 * results toolbar, follows export progress events and mounts the toast stack.
 * Renderer code must not import electron, node, tedious, exceljs or any main-process (`/main/`) module.
 */
import { createRoot } from 'react-dom/client';
import { registerResultsToolbarItem } from '@features/query-results/renderer';
import { subscribeExportProgress } from './actions';
import { ExportMenu } from './ExportMenu';
import { ToastHost } from './ToastHost';

export { ExportMenu } from './ExportMenu';
export { useExportsStore } from './exportsStore';

export function startExports(): () => void {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(<ToastHost />);
  const offs = [
    registerResultsToolbarItem({ id: 'exports', order: 10, render: (ctx) => <ExportMenu {...ctx} /> }),
    subscribeExportProgress(),
  ];
  return () => {
    offs.forEach((off) => off());
    // Called from an effect cleanup: unmounting a root synchronously during React's commit is unsafe.
    queueMicrotask(() => {
      root.unmount();
      host.remove();
    });
  };
}
