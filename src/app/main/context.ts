/**
 * The context object every feature's `register<Feature>Ipc(ctx)` receives.
 * Features get capabilities from here instead of importing app internals.
 */
import type { BrowserWindow } from 'electron';
import type { EmitFn, HandleFn } from '@shared/ipc/main/router';
import type { Logger } from './logger';
import type { JsonStorage } from './storage';
import type { AppEnvironment, AppPaths } from './paths';

export interface MainContext {
  /** Register an invoke handler (sender + input validated for you). */
  handle: HandleFn;
  /** Push an event to the renderer. */
  emit: EmitFn;
  log: Logger;
  /** JSON files under userData (versioned envelope, atomic writes). */
  storage: JsonStorage;
  paths: AppPaths;
  env: AppEnvironment;
  getMainWindow(): BrowserWindow | null;
  /** Register cleanup to run on app quit (close sessions, flush writes). */
  onShutdown(task: () => Promise<void> | void): void;
}

export type FeatureRegistrar = (ctx: MainContext) => void | Promise<void>;
