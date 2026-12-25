import { and, eq, like, sql } from 'drizzle-orm';
import * as z from 'zod/v4-mini';

import { db } from './client';
import { EDITOR_LINK_PREFIX, localSettings } from './schema';

export const isEditorMediaPath = (path: string) =>
  /^drafts\/[\w-]+\/(?:segments|voiceovers)\/[\w.-]+\.\w+$/.test(path);

// A local editor checkpoint, never a membership credential or a portable edit.
// Commit it synchronously with its projection so a crash can't advance just one.
const localId = z.string().check(z.regex(/^[\w-]+$/));
const pairs = z.array(z.tuple([z.string(), localId]));
const editorLink = z.strictObject({
  draftId: localId,
  writerId: z.string().check(z.minLength(1)),
  history: z.array(z.string()),
  stamp: z.string(),
  files: z.array(
    z.tuple([
      z.string().check(z.refine(isEditorMediaPath)),
      z.string().check(z.regex(/^[\w.-]+\.\w+$/)),
    ]),
  ),
  clips: pairs,
  takes: pairs,
  left: z.optional(z.boolean()),
});
export type EditorLink = z.infer<typeof editorLink>;

export function readEditorLink(projectId: string): EditorLink | undefined {
  const row = db
    .select({ value: localSettings.value })
    .from(localSettings)
    .where(eq(localSettings.key, EDITOR_LINK_PREFIX + projectId))
    .get();
  if (!row) return;
  // A damaged checkpoint must never look like a new, unlinked project.
  return editorLink.parse(JSON.parse(row.value ?? 'null'));
}

export function saveEditorLink(projectId: string, link: EditorLink): void {
  const key = EDITOR_LINK_PREFIX + projectId;
  const value = JSON.stringify(editorLink.parse(link));
  db.insert(localSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: localSettings.key, set: { value } })
    .run();
}

export function findLinkedProject(draftId: string): string | undefined {
  const row = db
    .select({ key: localSettings.key })
    .from(localSettings)
    .where(
      and(
        like(localSettings.key, EDITOR_LINK_PREFIX + '%'),
        sql`json_extract(${localSettings.value}, '$.draftId') = ${draftId}`,
        sql`coalesce(json_extract(${localSettings.value}, '$.left'), 0) = 0`,
      ),
    )
    .get();
  return row?.key.slice(EDITOR_LINK_PREFIX.length);
}
