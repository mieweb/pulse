import { and, desc, eq, like, sql } from 'drizzle-orm';
import { File } from 'expo-file-system';

import { db } from '@/db/client';
import { draftListFields } from '@/db/drafts';
import { drafts, EDITOR_LINK_PREFIX, localSettings, segments } from '@/db/schema';
import { cleanDisplayText } from '@/utils/display-text';
import { absolutize } from '@/utils/file-store';
import { identifier } from './access';
import { encode } from './protocol';
import type { Room } from './room';

// Read only the current, app-owned draft projection. Never enumerate arbitrary files, legacy
// imports awaiting conversion, or the library catalog's backups and recovery copies.
function ownedRows(getRoom: (id: string) => Room | undefined, owner: string, project?: string) {
  const { key, value } = localSettings;
  const link = sql`case when json_valid(${value}) then ${value} end`;
  const rows = db
    .select({
      key,
      personal: sql<number>`json_type(${link}, '$.personal') = 'true'`,
      draftId: drafts.id,
      title: drafts.name,
      segmentCount: draftListFields.segmentCount,
      durationMs: draftListFields.durationMs,
      cover: draftListFields.firstSegmentThumbnail,
      lastModified: drafts.lastModified,
    })
    .from(localSettings)
    .innerJoin(drafts, sql`${drafts.id} = json_extract(${link}, '$.draftId')`)
    .innerJoin(segments, eq(segments.draftId, drafts.id))
    .where(
      and(
        project ? eq(key, EDITOR_LINK_PREFIX + project) : like(key, EDITOR_LINK_PREFIX + '%'),
        eq(drafts.createdVia, 'app'),
        sql`coalesce(json_extract(${link}, '$.left'), 0) = 0`,
      ),
    )
    .groupBy(key)
    .orderBy(desc(drafts.lastModified))
    .all();
  return rows.flatMap(
    ({ key, personal, title, lastModified, draftId, cover, segmentCount, durationMs }) => {
      const id = key.slice(EDITOR_LINK_PREFIX.length);
      if (
        !identifier.safeParse(id).success ||
        !Number.isFinite(durationMs) ||
        durationMs < 0 ||
        durationMs > Number.MAX_SAFE_INTEGER ||
        !Number.isSafeInteger(lastModified) ||
        lastModified < 0 ||
        !Number.isFinite(new Date(lastModified).getTime())
      )
        return [];
      const session = getRoom(id)?.getSnapshot().current;
      if (
        session
          ? session.role !== 'owner' ||
            session.revision.owner?.id !== owner ||
            session.left ||
            session.recovered ||
            !session.hosting
          : !personal
      )
        return [];
      // Never accept paths from another device or return local paths as catalog metadata.
      const thumbnail =
        cover &&
        /^drafts\/[\w-]+\/segments\/[\w.-]+\.jpg$/.test(cover) &&
        cover.startsWith('drafts/' + draftId + '/segments/')
          ? cover
          : undefined;
      return [
        {
          id,
          title: cleanDisplayText(title, 120) ?? '',
          lastModified,
          segmentCount,
          durationMs,
          thumbnail,
        },
      ];
    },
  );
}

export function ownedPulses(...args: Parameters<typeof ownedRows>) {
  return ownedRows(...args).map(({ thumbnail, ...row }) => ({ ...row, hasThumbnail: !!thumbnail }));
}

// Only the current cover of the selected, still eligible draft can be read. Keep it small
// enough for one control frame. Missing or damaged covers use Home’s video icon.
export function ownedThumbnail(
  getRoom: (id: string) => Room | undefined,
  owner: string,
  project: string,
) {
  const path = ownedRows(getRoom, owner, project)[0]?.thumbnail;
  if (!path) return;
  const file = new File(absolutize(path));
  if (!file.exists || !file.size || file.size > 96 * 1024) return;
  const bytes = file.bytesSync();
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff || bytes.length > 96 * 1024)
    return;
  return encode(bytes);
}
