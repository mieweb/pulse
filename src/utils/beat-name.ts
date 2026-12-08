/** The name shown in the editor and recorder. An untitled beat keeps its stable number. */
export function beatDisplayName(label: string, title?: string | null): string {
  return title?.trim() || `Beat ${label}`;
}
