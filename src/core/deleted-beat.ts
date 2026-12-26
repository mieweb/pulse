import type { SplitReceipt } from '@/db/drafts';
import type { AddedStep, Step } from './types/editor-history';

/** Only a standalone whole-beat removal can be reversed without replaying other changes. */
export function deletedBeat(step: Step): SplitReceipt | undefined {
  if (step.kind !== 'added' || step.ids.length || step.legacyAnchors || step.splits?.length !== 1)
    return;
  const [split] = step.splits;
  if (split.fullyRemoved && split.before.rows.length === 1 && !split.before.replaced?.length)
    return split;
}

/** Restore reuses the beat ID and records an ordinary addition. Walk in chronological order
 * so an older deletion can never be offered again after a restore, recut or second deletion. */
export function beatRestorations(steps: readonly Step[]) {
  const deleted = new Map<string, SplitReceipt>();
  const restores = new Set<AddedStep>();
  for (const step of steps) {
    if (step.kind !== 'added') continue;
    if (!step.splits?.length && step.ids.length === 1 && deleted.has(step.ids[0]))
      restores.add(step);
    for (const id of step.ids) deleted.delete(id);
    for (const split of step.splits ?? []) {
      for (const row of split.before.rows) deleted.delete(row.id);
    }
    const removal = deletedBeat(step);
    if (removal) deleted.set(removal.before.rows[0].id, removal);
  }
  return { deleted, restores };
}

/** Resolve the exact history entry again at commit time, even if the list has moved. */
export function findRestorableDeletion(past: readonly Step[], receiptId: string) {
  for (const receipt of beatRestorations(past).deleted.values()) {
    if (receipt.rightId === receiptId) return receipt;
  }
}
