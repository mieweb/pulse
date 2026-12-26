import { Buffer } from 'buffer';
import * as z from 'zod/v4-mini';
import { grantSchema, identifier, label, memberSchema } from './access';
import { referencedAssets, validAssetId } from './editor-metadata';
import type { Manifest, Owner } from './replica';

const hash = z.string().check(z.regex(/^[a-f0-9]{64}$/));
const media = z.string().check(z.refine(validAssetId));
const offset = z.int().check(z.gte(0));
const maxEncodedData = 1_900_000;
const data = z.string().check(z.maxLength(maxEncodedData), z.regex(/^[A-Za-z0-9+/]+={0,2}$/));
export const maxFrame = 2 * 1024 * 1024;
export const inventoryPageSize: number = 24_000;

export class OversizedUpdateError extends Error {
  constructor(editor: boolean) {
    super(
      editor
        ? 'This edit is saved on this device but is too large to sync. Undo it or make a smaller change to resume sharing.'
        : 'This edit is too large to sync. Try a smaller change.',
    );
  }
}

// One immutable history record must fit a single message. The base64 field
// limit is tighter than the frame limit, including its fixed-size envelope.
export function checkRecordSize(bytes: number, editor: boolean) {
  if (4 * Math.ceil(bytes / 3) > maxEncodedData) throw new OversizedUpdateError(editor);
}

export function encode(bytes: Uint8Array) {
  return Buffer.from(bytes).toString('base64');
}
export function decode(value: string) {
  return new Uint8Array(Buffer.from(value, 'base64'));
}
// Credentials travel only on the owner's authenticated pairing link. Normal peers can
// request committed record IDs and media referenced by this project, never arbitrary paths.
const pairing = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('identify') }),
  z.strictObject({
    type: z.literal('identified'),
    project: identifier,
    role: memberSchema.shape.role,
  }),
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
export const roomFocus = z.strictObject({
  activity: z.enum(['viewing', 'playing', 'scrubbing', 'trimming', 'captions', 'editing']),
  beatId: z.optional(z.string().check(z.minLength(1), z.maxLength(256))),
  assetId: z.optional(media),
  sourceMs: z.optional(z.number().check(z.nonnegative(), z.lte(Number.MAX_SAFE_INTEGER))),
});
export type RoomFocus = z.infer<typeof roomFocus>;
const envelope = z.strictObject({
  project: identifier,
  message: z.discriminatedUnion('type', [
    z.strictObject({
      type: z.literal('presence'),
      seq: offset,
      focus: z.nullable(roomFocus),
      // Only the owner or linked Mac may supply the identity of another editor.
      origin: z.optional(
        z.strictObject({ id: identifier, name: label, routeClosed: z.optional(z.literal(true)) }),
      ),
    }),
    z.strictObject({
      type: z.literal('have'),
      ids: z.array(hash).check(z.minLength(1), z.maxLength(inventoryPageSize)),
      page: z.optional(z.strictObject({ offset, more: z.boolean() })),
    }),
    z.strictObject({ type: z.literal('pageRead'), offset }),
    z.strictObject({ type: z.literal('want'), id: hash }),
    z.strictObject({ type: z.literal('record'), id: hash, bytes: data }),
    z.strictObject({ type: z.literal('saved'), id: hash }),
    z.strictObject({ type: z.literal('routes'), grants: z.array(grantSchema) }),
    // Only sent after the native TLS handshake negotiated binary media.
    z.strictObject({ type: z.literal('streamInfo'), id: media }),
    z.strictObject({
      type: z.literal('streamSize'),
      id: media,
      total: z.int().check(z.positive()),
    }),
    z.strictObject({ type: z.literal('streamRead'), id: media, transfer: identifier, offset }),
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
  const value = JSON.parse(text);
  if (value?.project !== project) throw new Error('Wrong Pulse.');
  // A bad optional sample should never tear down an ongoing edit or media transfer.
  if (value.message?.type === 'presence') return envelope.safeParse(value).data?.message;
  return envelope.parse(value).message;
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
