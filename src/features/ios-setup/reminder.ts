/** A completed guide or a legacy visit retires the tip. A snooze lasts until its timestamp. */
export function shouldShowIOSSetupTip(saved: string | null | undefined, now: number): boolean {
  if (saved === 'complete' || saved === 'viewed') return false;
  const snoozedUntil = Number(saved);
  return !Number.isFinite(snoozedUntil) || snoozedUntil <= now;
}
