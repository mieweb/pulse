import { and, desc, eq, like, sql } from 'drizzle-orm';

import { db } from '@/db/client';
import { drafts, EDITOR_LINK_PREFIX, localSettings, segments } from '@/db/schema';
import { cleanDisplayText } from '@/utils/display-text';
import { identifier } from './access';
import type { Room } from './room';

// Read only the current, app-owned draft projection. Never enumerate arbitrary files, legacy
// imports awaiting conversion, or the library catalog's backups and recovery copies.
export function ownedPulses(
  getRoom: (id: string) => Room | undefined,
  owner: string,
  project?: string,
) {
  const { key, value } = localSettings;
  const link = sql`case when json_valid(${value}) then ${value} end`;
  const rows = db
    .select({
      key,
      personal: sql<number>`json_type(${link}, '$.personal') = 'true'`,
      title: drafts.name,
      lastModified: drafts.lastModified,
    })
    .from(localSettings)
    .innerJoin(drafts, sql`${drafts.id} = json_extract(${link}, '$.draftId')`)
    .where(
      and(
        project ? eq(key, EDITOR_LINK_PREFIX + project) : like(key, EDITOR_LINK_PREFIX + '%'),
        eq(drafts.createdVia, 'app'),
        sql`coalesce(json_extract(${link}, '$.left'), 0) = 0`,
        sql`exists(select 1 from ${segments} where ${segments.draftId} = ${drafts.id})`,
      ),
    )
    .orderBy(desc(drafts.lastModified))
    .all();
  return rows.flatMap(({ key, personal, title, lastModified }) => {
    const id = key.slice(EDITOR_LINK_PREFIX.length);
    if (
      !identifier.safeParse(id).success ||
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
    return [{ id, title: cleanDisplayText(title, 120) ?? '', lastModified }];
  });
}
