export function aiEditingEnabled(platform: string, enabled?: boolean): boolean {
  return (platform === 'ios' || platform === 'android') && enabled !== false;
}
