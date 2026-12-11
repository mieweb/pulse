export function quickCaptureTipProgress(
  saved: string | null | undefined,
  configured: boolean | null | undefined,
  now: number,
) {
  const completed = saved === 'complete' || configured === true;
  const snoozedUntil = Number(saved);
  // Keep an old visit or snooze quiet. Only Done or an observed shortcut earns a checkmark.
  const postponed = saved === 'viewed' || (Number.isFinite(snoozedUntil) && snoozedUntil > now);
  return { completed, expandByDefault: !completed && !postponed };
}
