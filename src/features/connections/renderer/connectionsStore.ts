import { useMemo } from 'react';
import { create } from 'zustand';
import { ipc, IpcClientError } from '@shared/ipc/renderer/client';
import type { AppError } from '@shared/types';
import {
  connectionsConnect,
  connectionsDelete,
  connectionsDisconnect,
  connectionsDuplicate,
  connectionsForgetAllPasswords,
  connectionsForgetPassword,
  connectionsList,
  connectionsSave,
  connectionsStatusChanged,
  connectionsStatuses,
  connectionsTest,
  type ConnectionProfileDraft,
  type ConnectionProfileView,
  type ConnectionStatus,
  type ConnectionTestResult,
} from '../contracts';

export function toAppError(err: unknown): AppError {
  if (err instanceof IpcClientError) return err.error;
  return { code: 'internal', kind: 'internal', message: 'Something went wrong. See the application log for details.' };
}

export interface ConnectionDialogState {
  open: boolean;
  /** Profile being edited; undefined for a new connection. */
  editingId?: string;
  /** Bumped on every open so the form resets. */
  session: number;
}

export interface PasswordPromptState {
  profileId: string;
  error?: AppError;
  busy: boolean;
}

interface ConnectionsState {
  profiles: ConnectionProfileView[];
  statuses: Record<string, ConnectionStatus>;
  loaded: boolean;
  selectedId?: string;
  expanded: Record<string, boolean>;
  dialog: ConnectionDialogState;
  passwordPrompt: PasswordPromptState | null;
  removeTargetId: string | null;
  /** Last action error/warning not tied to a dialog (e.g. duplicate failed, password not saved). */
  notice: AppError | null;

  /** Kept for the App shell: mirrors `dialog.open`. */
  dialogOpen: boolean;
  load(): Promise<void>;
  openNewConnection(): void;
  openEditConnection(id: string): void;
  setDialogOpen(open: boolean): void;
  /** Switches an open "new connection" dialog to editing the profile it just saved. */
  setEditingId(id: string): void;

  save(draft: ConnectionProfileDraft, password?: string): Promise<ConnectionProfileView>;
  test(draft: ConnectionProfileDraft, password?: string): Promise<ConnectionTestResult>;
  /**
   * Resolves with the resulting status. Opens the password prompt (and resolves undefined) when
   * no password is available; other failures resolve with the error status.
   */
  connect(id: string, options?: { password?: string; remember?: boolean }): Promise<ConnectionStatus | undefined>;
  disconnect(id: string): Promise<void>;
  duplicate(id: string): Promise<void>;
  forgetPassword(id: string): Promise<void>;
  /** Deletes every saved password; resolves true on success. */
  forgetAllPasswords(): Promise<boolean>;
  requestRemove(id: string): void;
  cancelRemove(): void;
  confirmRemove(): Promise<void>;
  submitPassword(password: string, remember: boolean): Promise<void>;
  closePasswordPrompt(): void;
  select(id: string | undefined): void;
  setExpanded(id: string, expanded: boolean): void;
  clearNotice(): void;
}

function upsertView(
  list: ConnectionProfileView[],
  view: ConnectionProfileView,
  afterId?: string,
): ConnectionProfileView[] {
  const index = list.findIndex((p) => p.id === view.id);
  if (index !== -1) return list.map((p) => (p.id === view.id ? view : p));
  const after = afterId ? list.findIndex((p) => p.id === afterId) : -1;
  if (after === -1) return [...list, view];
  return [...list.slice(0, after + 1), view, ...list.slice(after + 1)];
}

export const useConnectionsStore = create<ConnectionsState>((set, get) => {
  const setStatus = (status: ConnectionStatus) =>
    set((s) => ({ statuses: { ...s.statuses, [status.profileId]: status } }));

  const refreshProfiles = async () => {
    const profiles = await ipc.invoke(connectionsList);
    set({ profiles });
  };

  return {
    profiles: [],
    statuses: {},
    loaded: false,
    expanded: {},
    dialog: { open: false, session: 0 },
    dialogOpen: false,
    passwordPrompt: null,
    removeTargetId: null,
    notice: null,

    async load() {
      const [profiles, statuses] = await Promise.all([ipc.invoke(connectionsList), ipc.invoke(connectionsStatuses)]);
      set({ profiles, statuses: Object.fromEntries(statuses.map((s) => [s.profileId, s])), loaded: true });
    },

    openNewConnection() {
      set((s) => ({ dialog: { open: true, session: s.dialog.session + 1 }, dialogOpen: true }));
    },
    openEditConnection(id) {
      set((s) => ({ dialog: { open: true, editingId: id, session: s.dialog.session + 1 }, dialogOpen: true }));
    },
    setDialogOpen(open) {
      if (open) get().openNewConnection();
      else set((s) => ({ dialog: { ...s.dialog, open: false }, dialogOpen: false }));
    },
    setEditingId(id) {
      set((s) => ({ dialog: { ...s.dialog, editingId: id } }));
    },

    async save(draft, password) {
      const view = await ipc.invoke(connectionsSave, { profile: draft, password: password || undefined });
      set((s) => ({ profiles: upsertView(s.profiles, view), selectedId: view.id }));
      return view;
    },

    test(draft, password) {
      return ipc.invoke(connectionsTest, {
        profile: draft,
        password: password || undefined,
        useSavedPassword: Boolean(draft.id),
      });
    },

    async connect(id, options = {}) {
      if (get().statuses[id]?.state === 'connecting') return get().statuses[id];
      try {
        const status = await ipc.invoke(connectionsConnect, {
          id,
          password: options.password || undefined,
          remember: options.remember,
        });
        setStatus(status);
        if (status.warning) set({ notice: status.warning });
        if (options.remember) await refreshProfiles();
        return status;
      } catch (err) {
        const error = toAppError(err);
        if (error.code === 'password_required') {
          set({ passwordPrompt: { profileId: id, busy: false } });
          return undefined;
        }
        const status: ConnectionStatus = { profileId: id, state: 'error', error };
        setStatus(status);
        return status;
      }
    },

    async disconnect(id) {
      try {
        setStatus(await ipc.invoke(connectionsDisconnect, { id }));
      } catch (err) {
        set({ notice: toAppError(err) });
      }
    },

    async duplicate(id) {
      try {
        const view = await ipc.invoke(connectionsDuplicate, { id });
        set((s) => ({ profiles: upsertView(s.profiles, view, id), selectedId: view.id }));
      } catch (err) {
        set({ notice: toAppError(err) });
      }
    },

    async forgetPassword(id) {
      try {
        const view = await ipc.invoke(connectionsForgetPassword, { id });
        set((s) => ({ profiles: upsertView(s.profiles, view) }));
      } catch (err) {
        set({ notice: toAppError(err) });
      }
    },

    async forgetAllPasswords() {
      try {
        const views = await ipc.invoke(connectionsForgetAllPasswords);
        set({ profiles: views });
        return true;
      } catch (err) {
        set({ notice: toAppError(err) });
        return false;
      }
    },

    requestRemove(id) {
      set({ removeTargetId: id });
    },
    cancelRemove() {
      set({ removeTargetId: null });
    },
    async confirmRemove() {
      const id = get().removeTargetId;
      if (!id) return;
      try {
        await ipc.invoke(connectionsDelete, { id });
        set((s) => {
          const { [id]: _status, ...statuses } = s.statuses;
          return {
            profiles: s.profiles.filter((p) => p.id !== id),
            statuses,
            removeTargetId: null,
            selectedId: s.selectedId === id ? undefined : s.selectedId,
          };
        });
      } catch (err) {
        set({ notice: toAppError(err), removeTargetId: null });
      }
    },

    async submitPassword(password, remember) {
      const prompt = get().passwordPrompt;
      if (!prompt) return;
      set({ passwordPrompt: { ...prompt, busy: true, error: undefined } });
      // The prompt may have been cancelled meanwhile, or reopened for another profile: only touch our own.
      const ours = (p: PasswordPromptState | null) => p?.profileId === prompt.profileId;
      try {
        const status = await ipc.invoke(connectionsConnect, { id: prompt.profileId, password, remember });
        setStatus(status);
        set((s) => ({ notice: status.warning ?? null, ...(ours(s.passwordPrompt) ? { passwordPrompt: null } : {}) }));
        if (remember) await refreshProfiles();
      } catch (err) {
        const error = toAppError(err);
        set((s) => (ours(s.passwordPrompt) ? { passwordPrompt: { ...s.passwordPrompt!, busy: false, error } } : {}));
      }
    },
    closePasswordPrompt() {
      set({ passwordPrompt: null });
    },

    select(id) {
      set({ selectedId: id });
    },
    setExpanded(id, expanded) {
      set((s) => ({ expanded: { ...s.expanded, [id]: expanded } }));
    },
    clearNotice() {
      set({ notice: null });
    },
  };
});

const disconnected = (profileId: string): ConnectionStatus => ({ profileId, state: 'disconnected' });

export interface ConnectionEntry {
  profile: ConnectionProfileView;
  status: ConnectionStatus;
}

/** Profiles joined with their live status, in display order. */
export function useConnections(): ConnectionEntry[] {
  const profiles = useConnectionsStore((s) => s.profiles);
  const statuses = useConnectionsStore((s) => s.statuses);
  return useMemo(
    () => profiles.map((profile) => ({ profile, status: statuses[profile.id] ?? disconnected(profile.id) })),
    [profiles, statuses],
  );
}

export function useConnectionProfile(id: string | undefined): ConnectionProfileView | undefined {
  return useConnectionsStore((s) => (id ? s.profiles.find((p) => p.id === id) : undefined));
}

export function useConnectionStatus(id: string): ConnectionStatus {
  const status = useConnectionsStore((s) => s.statuses[id]);
  return useMemo(() => status ?? disconnected(id), [status, id]);
}

export function subscribeConnectionStatus(): () => void {
  return ipc.on(connectionsStatusChanged, (status) =>
    useConnectionsStore.setState((s) => ({ statuses: { ...s.statuses, [status.profileId]: status } })),
  );
}
