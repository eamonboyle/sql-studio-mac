import { ipc } from '@shared/ipc/renderer/client';
import { historyClear } from '../contracts';

/** Deletes every history entry (confirm with the user first). Used by Settings and the History panel. */
export function clearQueryHistory(): Promise<void> {
  return ipc.invoke(historyClear);
}
