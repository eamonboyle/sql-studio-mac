/**
 * FROZEN IPC CHANNEL ALLOWLIST.
 *
 * The preload script only forwards channels listed here, and `defineInvoke` / `defineEvent`
 * only accept these names at compile time. To add a channel:
 *   1. add the string to your feature's block below (keep blocks per feature to avoid conflicts),
 *   2. declare it in your feature's contracts.ts with defineInvoke/defineEvent,
 *   3. register a handler in your feature's main/index.ts with ctx.handle(...).
 * `src/shared/ipc/channels.test.ts` fails if a listed channel has no contract (or vice versa).
 *
 * This file must stay dependency-free: it is bundled into the sandboxed preload.
 */

export const INVOKE_CHANNELS = [
  // app
  'app:info',
  'app:quitDecision',
  // connections
  'connections:list',
  'connections:save',
  'connections:delete',
  'connections:duplicate',
  'connections:test',
  'connections:connect',
  'connections:disconnect',
  'connections:forgetPassword',
  'connections:forgetAllPasswords',
  'connections:statuses',
  // database-explorer
  'explorer:databases',
  'explorer:objects',
  'explorer:children',
  'explorer:search',
  'explorer:refresh',
  'explorer:completionItems',
  'explorer:columns',
  // schema-inspector
  'inspector:table',
  'inspector:routine',
  // query-editor
  'query-editor:openFile',
  'query-editor:readFile',
  'query-editor:saveFile',
  'query-editor:saveFileAs',
  // query-execution
  'query:execute',
  'query:cancel',
  'query:closeSession',
  'query:setContext',
  'query:ack',
  // query-results
  // query-history
  'history:list',
  'history:delete',
  'history:clear',
  // exports
  'exports:csv',
  'exports:xlsx',
  'exports:cancel',
  'exports:reveal',
  // workspace
  'workspace:getLayout',
  'workspace:setLayout',
  'workspace:getTabs',
  'workspace:setTabs',
  // settings
  'settings:get',
  'settings:update',
] as const;

export const EVENT_CHANNELS = [
  // app
  'menu:command',
  'app:quitRequested',
  // connections
  'connections:status',
  // query-execution
  'query:event',
  // exports
  'exports:progress',
  // query-history
  'history:changed',
  // settings
  'settings:changed',
] as const;

export type InvokeChannel = (typeof INVOKE_CHANNELS)[number];
export type EventChannel = (typeof EVENT_CHANNELS)[number];

Object.freeze(INVOKE_CHANNELS);
Object.freeze(EVENT_CHANNELS);
