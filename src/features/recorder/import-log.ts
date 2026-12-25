import { describeError } from '@/features/upload/core/upload-log';

/**
 * Import lines for the debug log (About → Share logs), tagged `[import]` so a failed import can
 * be diagnosed from a shared log: what was picked, what the policy decided and why, which engine
 * converted it (and any fallback), how long it took, and the real error when it fails.
 * One line per step or outcome.
 */
export const importLog = {
  info: (message: string) => console.info(`[import] ${message}`),
  warn: (message: string) => console.warn(`[import] ${message}`),
};

/** Preserve native codes that aren't in the message or stack, without dumping the picker result. */
export function describeImportError(error: unknown): string {
  const why = describeError(error);
  if (!error || typeof error !== 'object') return why;
  const { code, domain } = error as { code?: unknown; domain?: unknown };
  if (typeof code === 'number' || (typeof code === 'string' && /^-?\d{1,10}$/.test(code))) {
    const native =
      domain === 'PHPhotosErrorDomain' ||
      domain === 'NSCocoaErrorDomain' ||
      domain === 'NSURLErrorDomain'
        ? `${domain} `
        : '';
    return `${native}code=${code}: ${why}`;
  }
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)
    ? `code=${code}: ${why}`
    : why;
}
