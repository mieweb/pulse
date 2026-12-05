import * as Crypto from 'expo-crypto';

import { installationId } from '@/db/local-settings';

// The two keys an embedded upload is known by (AD32, pulse-schema.md §3.1):
//   draftKey  = `${installationId}:${draftId}`          one video, the same across edits and Moves
//   clientKey = `${installationId}:${draftId}:${sig16}` one attempt at sending exactly this cut
// sig16 is the first 16 hex digits of SHA-256 over the Send's identity (`sendIdentity`): the
// draft's merged signature and its captions. Any edit to the video or its captions changes it, so
// it changes the clientKey; sending again with no edit gives the same one, and the server answers
// with the same upload. A rename or a move keeps it.

/** The captions a Send carries: each clip's caption edit in clip order, their place and switch. */
export type SendCaptions = { edits: readonly (string | null)[]; y: number | null; off: boolean };

/**
 * What a Send's clientKey stands for: the cut (`mergedSignature`) and its captions. A caption edit
 * takes a waiting Send back to a draft; the next Send has a new clientKey, so the host can't answer
 * with the released upload, or with one that landed with the old captions. Captions never touched
 * add nothing: such a draft keeps the key its cut alone gives.
 */
export function sendIdentity(mergedSignature: string, captions: SendCaptions): string {
  const { edits, y, off } = captions;
  if (!off && y === null && edits.every((edit) => edit === null)) return mergedSignature;
  return `${mergedSignature}|captions ${JSON.stringify([off, y, edits])}`;
}

/** The first 16 lower-case hex digits of SHA-256 over `identity` (UTF-8). */
export async function sig16(identity: string): Promise<string> {
  const hex = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, identity, {
    encoding: Crypto.CryptoEncoding.HEX,
  });
  return hex.toLowerCase().slice(0, 16);
}

export function draftKeyOf(installation: string, draftId: string): string {
  return `${installation}:${draftId}`;
}

export function clientKeyOf(installation: string, draftId: string, signature16: string): string {
  return `${draftKeyOf(installation, draftId)}:${signature16}`;
}

/** The draft's keys for a Send whose identity is `identity` (`sendIdentity`). */
export async function jobKeys(
  draftId: string,
  identity: string,
): Promise<{ draftKey: string; clientKey: string }> {
  const installation = installationId();
  return {
    draftKey: draftKeyOf(installation, draftId),
    clientKey: clientKeyOf(installation, draftId, await sig16(identity)),
  };
}
