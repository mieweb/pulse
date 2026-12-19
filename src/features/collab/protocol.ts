import { Buffer } from 'buffer';
import * as z from 'zod/v4-mini';
import { grantSchema, identifier, label, memberSchema } from './access';
import { referencedAssets, validAssetId } from './editor-metadata';
import type { Manifest, Owner } from './replica';

const hash = z.string().check(z.regex(/^[a-f0-9]{64}$/));
const media = z.string().check(z.refine(validAssetId));
const offset = z.int().check(z.gte(0));
const data = z.string().check(z.maxLength(1_900_000), z.regex(/^[A-Za-z0-9+/]+={0,2}$/));
export const maxFrame = 2 * 1024 * 1024;
export function encode(bytes: Uint8Array) {
  return Buffer.from(bytes).toString('base64');
}
export function decode(value: string) {
  return new Uint8Array(Buffer.from(value, 'base64'));
}
// Credentials travel only on the owner's authenticated pairing link. Normal peers can
// request committed record IDs and media referenced by this project, never arbitrary paths.
const pairing = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('join'), name: label }),
  z.strictObject({
    type: z.literal('welcome'),
    project: identifier,
    owner: z.strictObject({ id: identifier, name: label }),
    member: memberSchema,
    seed: data,
  }),
  z.strictObject({ type: z.literal('accepted') }),
]);
const envelope = z.strictObject({
  project: identifier,
  message: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('have'), ids: z.array(hash).check(z.maxLength(24000)) }),
    z.strictObject({ type: z.literal('want'), id: hash }),
    z.strictObject({ type: z.literal('record'), id: hash, bytes: data }),
    z.strictObject({ type: z.literal('saved'), id: hash }),
    z.strictObject({ type: z.literal('routes'), grants: z.array(grantSchema) }),
    z.strictObject({ type: z.literal('read'), id: media, offset }),
    z.strictObject({ type: z.literal('chunk'), id: media, offset, total: offset, bytes: data }),
    z.strictObject({ type: z.literal('absent'), id: media }),
    z.strictObject({ type: z.literal('available'), id: media }),
    z.strictObject({ type: z.literal('leave') }),
    z.strictObject({ type: z.literal('removed') }),
  ]),
});
export type Message = z.infer<typeof envelope>['message'];
export type Pairing = z.infer<typeof pairing>;
export function wire(value: Pairing | { project: string; message: Message }) {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > maxFrame)
    throw new Error('This revision is too large for nearby sync.');
  return text;
}
export function parsePairing(text: string) {
  return pairing.parse(JSON.parse(text));
}
export function parseMessage(project: string, text: string) {
  const frame = envelope.parse(JSON.parse(text));
  if (frame.project !== project) throw new Error('Wrong Pulse.');
  return frame.message;
}
export function checkRevision(revision: Manifest, project: string, owner: Owner) {
  if (
    revision.id !== project ||
    revision.owner?.id !== owner.id ||
    revision.owner.name !== owner.name ||
    new Set(revision.beats.map((b) => b.id)).size !== revision.beats.length ||
    revision.beats.some(
      (beat) =>
        typeof beat.id !== 'string' ||
        !beat.id ||
        typeof beat.title !== 'string' ||
        typeof beat.caption !== 'string' ||
        !Number.isFinite(beat.sourceDurationMs) ||
        !Number.isFinite(beat.startMs) ||
        !Number.isFinite(beat.endMs) ||
        beat.startMs < 0 ||
        beat.startMs >= beat.endMs ||
        beat.endMs > beat.sourceDurationMs ||
        !Number.isFinite(beat.durationMs) ||
        beat.durationMs <= 0,
    )
  )
    throw new Error('The shared Pulse revision is invalid.');
  return referencedAssets(revision);
}
