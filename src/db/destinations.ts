import * as Crypto from 'expo-crypto';
import { and, desc, eq, isNull, type SQL, sql } from 'drizzle-orm';

import { db } from './client';
import { drafts, segments, uploadDestinations } from './schema';
import type { DraftContext } from './drafts';
import { deleteDestinationToken, getDestinationToken, setDestinationToken } from './secure-token';

/**
 * A server the device has paired with (via a `pulsecam://` deep link) but no draft has
 * consumed yet. Device-wide, not per-draft — unlike `drafts.upload*` (drafts.ts), this
 * lives independently of any one draft so the user can pick *which* draft to send, and to
 * *which* destination, at upload time. A destination is single-use: a draft claiming it for
 * an upload, or the user deleting it, removes it here.
 */
export type PairedDestination = {
  server: string;
  token: string | null;
  artifactId: string;
  /** Place named by the claimed upload, when present. */
  ref?: string | null;
};

/**
 * What a link says about the place its upload is for (its hints, see deep-link.ts). `ref` is the
 * host's key for the place: until a draft claims it there is one destination per `(server, ref)`,
 * and a newer link for the place, once its server has accepted it, replaces the older one's upload. Claimed, the row is gone like
 * any other; the next link for the place makes a new one.
 */
export type DestinationPlace = {
  ref: string;
  label: string | null;
  app: string | null;
  returnUrl: string | null;
  /** Only after the person approved the callback and the server accepted its token. */
  nativeReturnUrl?: string | null;
};

/** The non-secret portion, persisted in the `upload_destinations` table. The token (a live
 * bearer credential) lives in expo-secure-store instead — see `secure-token.ts`. */
export type PairedDestinationMeta = Omit<PairedDestination, 'token'>;

/** Live-queryable pool of paired destinations, newest first. */
export const destinationsQuery = db
  .select({
    id: uploadDestinations.id,
    server: uploadDestinations.server,
    artifactId: uploadDestinations.artifactId,
    ref: uploadDestinations.ref,
    label: uploadDestinations.label,
    app: uploadDestinations.app,
    returnUrl: uploadDestinations.returnUrl,
    createdAt: uploadDestinations.createdAt,
  })
  .from(uploadDestinations)
  .orderBy(desc(uploadDestinations.createdAt));

/**
 * Pairing and the expiry sweep, one at a time. The sweep decides from a token it loaded earlier;
 * run alongside a re-pair of the same row, it could delete the row just after the re-pair gave it
 * a fresh token. In turn, the sweep reads the token again and sees the fresh one.
 */
let pairingQueue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const result = pairingQueue.then(run, run);
  pairingQueue = result.catch(() => {});
  return result;
}

const samePlace = ({ server, ref }: DraftContext) =>
  and(eq(uploadDestinations.server, server), eq(uploadDestinations.ref, ref));

/** The recorder reopens the most recently edited unsent project with a clip for this place. */
function openDraftForPlace(conn: Pick<typeof db, 'select'>, context: DraftContext) {
  return conn
    .select({ id: drafts.id, nativeReturnUrl: drafts.nativeReturnUrl })
    .from(drafts)
    .where(
      and(
        eq(drafts.contextServer, context.server),
        eq(drafts.contextRef, context.ref),
        isNull(drafts.uploadStatus),
        sql`exists (select 1 from ${segments} where ${segments.draftId} = ${drafts.id})`,
      ),
    )
    .orderBy(desc(drafts.lastModified))
    .limit(1);
}

function pendingNativeReturn(conn: Pick<typeof db, 'select'>, context: DraftContext) {
  return conn
    .select({ url: uploadDestinations.nativeReturnUrl })
    .from(uploadDestinations)
    .where(samePlace(context));
}

/** The place already has a confirmed callback awaiting recording or on the project it will open. */
export function hasNativeReturnForPlace(server: string, ref: string): Promise<boolean> {
  return oneAtATime(async () => {
    const context = { server, ref };
    const [pending] = await pendingNativeReturn(db, context);
    if (pending?.url) return true;
    const [draft] = await openDraftForPlace(db, context);
    return !!draft?.nativeReturnUrl;
  });
}

/** Move the pending registration to one draft in the caller's transaction. The pool row can
 * outlive that project (deleted or uploaded elsewhere) and must not register its next one. */
export function takeNativeReturn(
  tx: Pick<typeof db, 'select' | 'update'>,
  context: DraftContext,
): string | null {
  const pending = pendingNativeReturn(tx, context).get();
  if (!pending?.url) return null;
  tx.update(uploadDestinations).set({ nativeReturnUrl: null }).where(samePlace(context)).run();
  return pending.url;
}

// A recorder may have finished its first clip since pairing. Bind a pending or newly approved
// callback to that project while opening it, leaving its first registration in place.
export function bindOpenDraftForPlace(
  tx: Pick<typeof db, 'select' | 'update'>,
  context: DraftContext,
  approvedUrl?: string,
): string | null {
  const open = openDraftForPlace(tx, context).get();
  if (!open) return null;
  const nativeReturnUrl = takeNativeReturn(tx, context) ?? approvedUrl;
  if (nativeReturnUrl && !open.nativeReturnUrl) {
    tx.update(drafts).set({ nativeReturnUrl }).where(eq(drafts.id, open.id)).run();
  }
  return open.id;
}

/**
 * Add a paired destination to the pool. Deduped by `(server, artifactId)` — re-scanning the
 * same link (same server-minted artifact) refreshes that row's token in place instead of
 * piling up duplicates. A link that names its `place` is deduped by `(server, ref)` instead, both
 * compared exactly as PROTOCOL.md §5.6 says (the link's `server` has lost one trailing `/`): the
 * place keeps its one row, which takes this link's upload, token and hints and moves to the front
 * of the pool — unless the link doesn't take over from the one the row holds (`takesOver`), which
 * is then left alone. Returns the row id (existing or freshly minted).
 *
 * `takesOver`: whether this link replaces the one the place's row holds, given that one's stored
 * token (`null` when it has none); see `takesOver` in capability-token.ts. An older link opened
 * late, or one the server hasn't accepted, must not take the place of the link a place holds.
 */
export function addDestination(
  dest: PairedDestination,
  place?: DestinationPlace,
  takesOver: (storedToken: string | null) => boolean = () => true,
): Promise<string> {
  return oneAtATime(() => (place ? upsertPlace(dest, place, takesOver) : insertOrRefresh(dest)));
}

async function insertOrRefresh(dest: PairedDestination): Promise<string> {
  const meta: PairedDestinationMeta = {
    server: dest.server,
    artifactId: dest.artifactId,
  };
  const existing = await db
    .select({ id: uploadDestinations.id, ref: uploadDestinations.ref })
    .from(uploadDestinations)
    .where(eq(uploadDestinations.artifactId, dest.artifactId));
  // A place's row for the same upload is left as it is: only a link its server accepted replaces
  // the token a place holds (`upsertPlace`), and a plain link is never asked.
  const placeRow = existing.find((row) => row.ref !== null);
  if (placeRow) return placeRow.id;
  const match = existing.find(() => true); // artifactId is server-unique in practice
  const id = match?.id ?? Crypto.randomUUID();
  if (match) {
    await db
      .update(uploadDestinations)
      .set({ server: meta.server })
      .where(eq(uploadDestinations.id, id));
  } else {
    await db.insert(uploadDestinations).values({ id, ...meta });
  }
  await setDestinationToken(id, dest.token);
  return id;
}

async function upsertPlace(
  dest: PairedDestination,
  place: DestinationPlace,
  takesOver: (storedToken: string | null) => boolean,
): Promise<string> {
  const [match] = await db
    .select({ id: uploadDestinations.id })
    .from(uploadDestinations)
    .where(and(eq(uploadDestinations.server, dest.server), eq(uploadDestinations.ref, place.ref)));
  const { nativeReturnUrl, ...hints } = place;
  const context = { server: dest.server, ref: place.ref };
  if (match && !takesOver(await getDestinationToken(match.id))) {
    // An older link opened after a newer, upload-only one: the place keeps the newer upload and
    // token. A callback reaches here only approved and with this link's token accepted, which
    // vouches for the place as much as the newer link would, so it still registers as a first
    // approval (one already registered stays). A failed registration throws with the newer token
    // untouched; this link isn't held, so opening it again asks again.
    if (nativeReturnUrl) registerNativeReturn(match.id, context, nativeReturnUrl);
    return match.id;
  }
  const id = match?.id ?? Crypto.randomUUID();
  const link = { artifactId: dest.artifactId, ...hints };
  // The row and its token live in two stores, so the two writes can't be one. The token goes
  // last, and the old one is cleared first: stopped anywhere in between, the row has no token
  // (and isn't offered, see `useDestinations`) rather than a new upload id with the old link's
  // token, which the server would refuse every time. Opening the link again completes it.
  if (match) {
    await setDestinationToken(id, null);
    await db
      .update(uploadDestinations)
      .set({ ...link, createdAt: sql`(unixepoch('subsec') * 1000)` })
      .where(eq(uploadDestinations.id, id));
  } else {
    await db.insert(uploadDestinations).values({ id, server: dest.server, ...link });
  }
  await setDestinationToken(id, dest.token);
  if (nativeReturnUrl) {
    // Only a successfully paired link can register a return. Persist it before opening the
    // recorder so a restart after pairing keeps an existing project's newly approved callback.
    try {
      registerNativeReturn(id, context, nativeReturnUrl);
    } catch (error) {
      // A failed registration must remain retryable with the same link. A held link skips pairing.
      await setDestinationToken(id, null);
      throw error;
    }
  }
  // The same upload paired as a plain link, by a build that didn't read places yet: the place's
  // row is that link now, and two rows for one upload would offer it twice.
  const plain = await db
    .delete(uploadDestinations)
    .where(
      and(
        eq(uploadDestinations.server, dest.server),
        eq(uploadDestinations.artifactId, dest.artifactId),
        isNull(uploadDestinations.ref),
      ),
    )
    .returning({ id: uploadDestinations.id });
  for (const row of plain) await deleteDestinationToken(row.id).catch(() => {});
  return id;
}

/** Bind an approved callback to the place's open project, or else hold it on the place's row
 * until one records. Either way a callback registered first stays: renewal never changes it. */
function registerNativeReturn(id: string, context: DraftContext, nativeReturnUrl: string): void {
  db.transaction((tx) => {
    if (bindOpenDraftForPlace(tx, context, nativeReturnUrl)) return;
    tx.update(uploadDestinations)
      .set({ nativeReturnUrl })
      .where(and(eq(uploadDestinations.id, id), isNull(uploadDestinations.nativeReturnUrl)))
      .run();
  });
}

/**
 * Whether the row of the place `ref` on `dest.server` holds this very link: the same upload and
 * the same token. Opening such a link again has nothing to pair. Asked in turn with pairing, so
 * it never reads a row between its two writes.
 */
export function placeHoldsLink(dest: PairedDestination, ref: string): Promise<boolean> {
  return oneAtATime(async () => {
    const [row] = await db
      .select({ id: uploadDestinations.id })
      .from(uploadDestinations)
      .where(
        and(
          eq(uploadDestinations.server, dest.server),
          eq(uploadDestinations.ref, ref),
          eq(uploadDestinations.artifactId, dest.artifactId),
        ),
      );
    return !!row && dest.token !== null && (await getDestinationToken(row.id)) === dest.token;
  });
}

/**
 * A destination as stored: its link, and for a place's link the place and the way back it carried
 * (all `null` for a plain link).
 */
export type StoredDestination = PairedDestination &
  Pick<DestinationPlace, 'app' | 'returnUrl'> & { ref: string | null };

/**
 * Fetch one destination (row + secure-stored token); `null` if it's gone. Read in turn with
 * pairing, so never between a re-pair's two writes: the upload id, the token and the way back are
 * all the same link's.
 */
export function getDestination(id: string): Promise<StoredDestination | null> {
  return oneAtATime(() => readDestination(id));
}

async function readDestination(id: string): Promise<StoredDestination | null> {
  const rows = await db
    .select({
      server: uploadDestinations.server,
      artifactId: uploadDestinations.artifactId,
      ref: uploadDestinations.ref,
      app: uploadDestinations.app,
      returnUrl: uploadDestinations.returnUrl,
    })
    .from(uploadDestinations)
    .where(eq(uploadDestinations.id, id));
  const row = rows[0];
  if (!row) return null;
  return { ...row, token: await getDestinationToken(id) };
}

/**
 * Remove a destination from the pool (claimed by an upload, or deleted by the user). Returns
 * whether this call removed it — when two drafts claim the same link, only one gets `true`.
 * Always in turn with pairing: a removal between a re-pair's writes would leave the pairing
 * updating a row that is gone and writing a token for it.
 *
 * `link`, for an upload's claim: the link the upload read (`getDestination`). The row is removed
 * only while it still holds that very link, decided in turn with pairing — a newer link that
 * replaced it since is left for the next upload, not spent on this one.
 */
export function deleteDestination(id: string, link?: PairedDestination): Promise<boolean> {
  if (!link) return oneAtATime(() => removeDestination(id));
  return oneAtATime(async () => {
    return (await holdsLink(id, link)) && removeDestination(id);
  });
}

async function holdsLink(id: string, link: PairedDestination): Promise<boolean> {
  const stored = await readDestination(id);
  return (
    stored?.server === link.server &&
    stored.artifactId === link.artifactId &&
    stored.token === link.token
  );
}

/** The prepared publish and the pool row change hands in one transaction. Before commit the
 * link is still available. After commit only this draft can resume the saved reservation. */
export function claimPublishDestination(
  draftId: string,
  preparationId: string,
  id: string,
  link: PairedDestination,
): Promise<boolean> {
  return oneAtATime(async () => {
    if (!(await holdsLink(id, link))) return false;
    const claimed = db.transaction((tx) => {
      const locked = tx
        .update(drafts)
        .set({
          uploadArtifactId: link.artifactId,
          uploadServer: link.server,
          uploadRef: link.ref ?? null,
        })
        .where(
          and(
            eq(drafts.id, draftId),
            eq(drafts.uploadArtifactId, preparationId),
            eq(drafts.uploadStatus, 'uploading'),
          ),
        )
        .returning({ id: drafts.id })
        .all();
      if (!locked.length) return false;
      const removed = tx
        .delete(uploadDestinations)
        .where(
          and(
            eq(uploadDestinations.id, id),
            eq(uploadDestinations.artifactId, link.artifactId),
            eq(uploadDestinations.server, link.server),
          ),
        )
        .returning({ id: uploadDestinations.id })
        .all();
      if (!removed.length) throw new Error('The upload link changed while publishing.');
      return true;
    });
    if (claimed) await deleteDestinationToken(id).catch(() => {});
    return claimed;
  });
}

async function removeDestination(id: string): Promise<boolean> {
  const removed = await removeRow(id);
  // Best-effort: once the row is gone the link is spent, whatever happens to its token.
  await deleteDestinationToken(id).catch(() => {});
  return removed;
}

async function removeRow(id: string, condition?: SQL): Promise<boolean> {
  const rows = await db
    .delete(uploadDestinations)
    .where(and(eq(uploadDestinations.id, id), condition))
    .returning({ id: uploadDestinations.id });
  return rows.length > 0;
}

/** A draft recorded for this row's place that hasn't been uploaded yet. */
const hasUnsentDraft = sql`exists (select 1 from ${drafts} where ${drafts.contextServer} = ${uploadDestinations.server} and ${drafts.contextRef} = ${uploadDestinations.ref} and ${drafts.uploadStatus} is not 'uploaded')`;

/**
 * The expiry sweep's delete: removes the row only if its token, read again now, is still
 * `expired` (see `oneAtATime`). A place's unclaimed row stays while a draft recorded for it is
 * unsent, so that draft keeps the place's label on Home; the next link for the place revives the
 * row. Returns whether it removed it.
 */
export function deleteDestinationIfExpired(
  id: string,
  expired: (token: string | null) => boolean,
): Promise<boolean> {
  return oneAtATime(async () => {
    const token = await getDestinationToken(id);
    if (!expired(token)) return false;
    // A row that stays keeps its token: the next link for the place is compared with it.
    if (!(await removeRow(id, sql`not ${hasUnsentDraft}`))) return false;
    await deleteDestinationToken(id).catch(() => {});
    return true;
  });
}
