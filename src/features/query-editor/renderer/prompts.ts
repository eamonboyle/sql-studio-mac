/**
 * Promise-based confirmation prompts rendered by EditorDialogs.tsx. One prompt at a time; asking
 * while another is open cancels the older one.
 */
import { create } from 'zustand';
import type { EnvironmentKind } from '@shared/environment';

export type UnsavedChoice = 'save' | 'discard' | 'cancel';

export type PromptRequest =
  | { kind: 'unsaved'; tabTitle: string }
  | { kind: 'openTransaction'; tabTitle: string; count: number | null; reason: 'close' | 'changeConnection' }
  | {
      kind: 'production';
      connectionName: string;
      server: string;
      database?: string;
      environment: EnvironmentKind;
      environmentColor?: string;
      /** First lines of the SQL that will run. */
      preview: string[];
      /** Lines not shown in the preview. */
      more: number;
    };

type AnswerOf<R extends PromptRequest> = R['kind'] extends 'unsaved' ? UnsavedChoice : boolean;

type ActivePrompt = PromptRequest & { resolve(answer: UnsavedChoice | boolean): void };

interface PromptState {
  current: ActivePrompt | null;
}

export const usePromptStore = create<PromptState>(() => ({ current: null }));

const cancelAnswer = (p: PromptRequest): UnsavedChoice | boolean => (p.kind === 'unsaved' ? 'cancel' : false);

export function ask<R extends PromptRequest>(request: R): Promise<AnswerOf<R>> {
  const previous = usePromptStore.getState().current;
  if (previous) previous.resolve(cancelAnswer(previous));
  return new Promise((resolve) => {
    const prompt: ActivePrompt = {
      ...request,
      resolve: (answer) => {
        if (usePromptStore.getState().current === prompt) usePromptStore.setState({ current: null });
        resolve(answer as AnswerOf<R>);
      },
    };
    usePromptStore.setState({ current: prompt });
  });
}

/** Resolves the open prompt as cancelled (Esc / overlay click / close button). */
export function dismissPrompt(): void {
  const current = usePromptStore.getState().current;
  current?.resolve(cancelAnswer(current));
}

/** First `max` non-empty-trimmed lines of SQL for previews. */
export function sqlPreview(sql: string, max = 3): { preview: string[]; more: number } {
  const lines = sql
    .replace(/^\s*\n/, '')
    .trimEnd()
    .split(/\r?\n/);
  return { preview: lines.slice(0, max), more: Math.max(0, lines.length - max) };
}
