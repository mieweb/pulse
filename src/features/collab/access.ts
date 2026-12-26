import { uint32 } from 'lib0/random';
import * as z from 'zod/v4-mini';

import type { Owner } from './replica';

// Only the owner's device issues credentials. Each editor and linked host has its own
// connection to the owner, plus a distinct key for each editor ↔ alternate host pair.
// Losing a linked host never exposes the keys used to connect to the owner's phone.
export const identifier = z.string().check(z.regex(/^[a-f0-9]{32}$/));
const secret = z.string().check(z.regex(/^[a-f0-9]{64}$/));
export const label = z.string().check(z.minLength(1), z.maxLength(60), z.regex(/^[^\p{Cc}]+$/u));
// Match NearbyOffers.validName without changing the schema for existing memberships.
export function validOfferName(name: string) {
  return label.safeParse(name).success && name === name.trim() && !/\p{Bidi_Control}/u.test(name);
}
const role = z.enum(['host', 'editor']);
const credentials = { channel: identifier, secret };
export const memberSchema = z.strictObject({ ...credentials, role, name: label });
export type Member = z.infer<typeof memberSchema>;
const pair = z.strictObject({ ...credentials, host: identifier, editor: identifier });
export const grantSchema = z.strictObject({ ...pair.shape, name: label, expires: z.int() });
export type Grant = z.infer<typeof grantSchema>;
export const accessSchema = z.strictObject({
  id: identifier,
  // Earlier editors generated a random writer ID and kept it only in SQLite.
  legacyWriterId: z.optional(identifier),
  owner: z.strictObject({ id: identifier, name: label }),
  hosting: z.boolean(),
  left: z.boolean(),
  self: z.nullable(memberSchema),
  members: z.array(memberSchema),
  pairs: z.array(pair),
  grants: z.array(grantSchema),
});
export type Access = z.infer<typeof accessSchema>;
export type Key = Pick<Member, 'channel' | 'secret'>;
export const invitationTTL = 10 * 60_000;
export const lease = 24 * 60 * 60_000;
export function randomId() {
  return Array.from({ length: 4 }, () => uint32().toString(16).padStart(8, '0')).join('');
}
export function key(): Key {
  return { channel: randomId(), secret: randomId() + randomId() };
}
export function displayName(name: string) {
  const parsed = label.safeParse(name.trim());
  if (!parsed.success) throw new Error('Enter a name between 1 and 60 characters.');
  return parsed.data;
}
export function owned(id: string, owner: Owner): Access {
  return { id, owner, hosting: true, left: false, self: null, members: [], pairs: [], grants: [] };
}
export function addMember(access: Access, member: Member): Access {
  if (access.self || !access.hosting || access.left)
    throw new Error('Only the owner can invite devices.');
  const pairs = [...access.pairs];
  for (const peer of access.members) {
    if (peer.role === member.role) continue;
    const [host, editor] = member.role === 'host' ? [member, peer] : [peer, member];
    pairs.push({ ...key(), host: host.channel, editor: editor.channel });
  }
  return { ...access, members: [...access.members, member], pairs };
}
export function withoutMember(access: Access, channel: string): Access {
  if (access.self) throw new Error('Only the owner can remove a device.');
  return {
    ...access,
    members: access.members.filter((m) => m.channel !== channel),
    pairs: access.pairs.filter((p) => p.host !== channel && p.editor !== channel),
  };
}
export function grantsFor(access: Access, channel: string, now: number): Grant[] {
  if (access.self) throw new Error('Only the owner can issue a hosting grant.');
  return access.pairs
    .filter((p) => p.host === channel || p.editor === channel)
    .map((p) => {
      const other = access.members.find(
        (m) => m.channel === (p.host === channel ? p.editor : p.host),
      )!;
      return { ...p, name: other.name, expires: now + lease };
    });
}

export function makeInvitation(now: number) {
  const token = { ...key(), expires: now + invitationTTL };
  return {
    ...token,
    code: `pulsecam://nearby#1.${token.channel}.${token.secret}.${token.expires}`,
  };
}
export function parseInvitation(code: string, now: number) {
  const match =
    /^(?:pulsecam|pulsenearby):\/\/nearby#1\.([a-f0-9]{32})\.([a-f0-9]{64})\.(\d{13})$/.exec(
      code.trim(),
    );
  if (!match) throw new Error('Paste a complete private Pulse invitation.');
  const expires = Number(match[3]);
  if (expires <= now || expires > now + invitationTTL + 60_000)
    throw new Error('This invitation expired. Ask the owner for a new one.');
  return { channel: match[1], secret: match[2], expires };
}
