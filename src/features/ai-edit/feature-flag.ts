export function aiEditingEnabled(platform: string, enabled?: boolean): boolean {
  return platform === 'ios' && enabled !== false;
}
