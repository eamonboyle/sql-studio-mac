/**
 * Clipboard writes from the renderer. Uses the async Clipboard API, which the app's permission
 * handler allows ('clipboard-sanitized-write' in src/app/main/security.ts). Text only.
 */
export async function writeClipboardText(text: string): Promise<void> {
  await navigator.clipboard.writeText(text);
}
