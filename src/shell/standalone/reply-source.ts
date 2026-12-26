/** The player only opens a validated Vault artifact or the app's one bundled MP4 example.
 * A refreshed view token still identifies the same movie. Never store it with a reply. */
export function replySource(uri: string): string {
  const url = new URL(uri);
  return url.protocol === 'file:' ? 'mp4-example' : url.origin + url.pathname;
}
