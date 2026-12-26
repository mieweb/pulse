import { requireOptionalNativeModule } from 'expo';

type Writer = {
  hashFileSync?(uri: string): string;
  commit(
    directoryUri: string,
    expected: string | null,
    next: string,
    stagedFiles: readonly string[],
  ): number;
};

/** The document writer also serves personal drafts on builds without Nearby. */
export function hashPulseFileSync(uri: string): string {
  const writer = requireOptionalNativeModule<Writer>('PulseRevision');
  if (!writer?.hashFileSync)
    throw new Error('Rebuild Pulse to enable document recording verification.');
  const hash = writer.hashFileSync(uri);
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))
    throw new Error('The recording could not be verified.');
  return hash;
}

export class PulseCommitError extends Error {
  constructor(
    readonly code: 'stale' | 'uncertain' | 'failed',
    message: string,
  ) {
    super(message);
    this.name = 'PulseCommitError';
  }
}

/**
 * Publish exactly one already-validated revision. Pass the previous pulse.yaml text verbatim,
 * or null for a new document. Paths are relative to the document and name only newly staged,
 * immutable files. Never include unchanged media. An unchanged manifest still checks freshness
 * and syncs staged files without rotating the backup. Keep both revisions on an uncertain result
 * and reopen the document before retrying. Catalog updates happen after this function returns.
 */
export function commitPulseRevision(
  directoryUri: string,
  expected: string | null,
  next: string,
  stagedFiles: readonly string[],
): void {
  const writer = requireOptionalNativeModule<Writer>('PulseRevision');
  if (!writer) throw new PulseCommitError('failed', 'Rebuild Pulse to enable document saves.');
  if (
    !next ||
    next.includes('\0') ||
    expected?.includes('\0') ||
    stagedFiles.some((path) => !path || /[\r\n\\]/.test(path) || path.includes('\0'))
  ) {
    throw new PulseCommitError('failed', 'Invalid Pulse revision or staged file path.');
  }
  let status: number;
  try {
    status = writer.commit(directoryUri, expected, next, stagedFiles);
  } catch {
    // A bridge exception may also occur while returning the result of a successful rename.
    throw new PulseCommitError(
      'uncertain',
      'Reopen the Pulse to check whether the revision was saved.',
    );
  }
  if (status === 0) return;
  if (status === 1) throw new PulseCommitError('stale', 'The Pulse changed since it was opened.');
  // Only a negative errno confirms that publication failed before the rename.
  if (!Number.isInteger(status) || status > 0)
    throw new PulseCommitError('uncertain', 'Reopen the Pulse to verify the saved revision.');
  throw new PulseCommitError(
    'failed',
    `Could not save the Pulse revision (system error ${-status}).`,
  );
}
