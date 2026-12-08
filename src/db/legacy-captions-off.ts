/**
 * The setting that held a draft's captions-off choice before migration 0030 moved it onto the
 * draft row (`drafts.captions_off`): `captions.off:<id>`. Still written beside the row, never
 * read, so an older PulseKit that meets this library (a host downgraded its plugin, which then
 * still sends) keeps the person's choice. Every path that gives a draft captions off writes it:
 * the switch, Duplicate and a copy's import.
 */
export const LEGACY_CAPTIONS_OFF_KEY_PREFIX = 'captions.off:';

/** The legacy setting row for a draft whose captions are off. */
export function legacyCaptionsOffRow(draftId: string): { key: string; value: string } {
  return { key: LEGACY_CAPTIONS_OFF_KEY_PREFIX + draftId, value: 'true' };
}
