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
  // Present until the merged cut reaches the editor. Contains only local
  // fingerprints of beats whose stale values must not be sent back on retry.
  pendingProjection: z.optional(z.array(z.string())),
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

// Keep the draft ID independently readable if a checkpoint is damaged. The
// same prefix makes a library restore discard both records together.
const activePrefix = EDITOR_LINK_PREFIX + 'active:';

export function saveEditorLink(projectId: string, link: EditorLink): string {
  const checked = editorLink.parse(link);
  const serialized = JSON.stringify(checked);
  db.insert(localSettings)
    .values([
      { key: EDITOR_LINK_PREFIX + projectId, value: serialized },
      {
        key: activePrefix + projectId,
        value: checked.left ? null : JSON.stringify(checked.draftId),
      },
    ])
    .onConflictDoUpdate({ target: localSettings.key, set: { value: sql`excluded.value` } })
    .run();
  // Use the exact validated key order when checking for concurrent changes.
  return serialized;
}

export function findLinkedProject(draftId: string): string | undefined {
  const { key, value } = localSettings;
  // Filter before crossing the native bridge. Local IDs contain no JSON escapes.
  const id = JSON.stringify(draftId);
  const rows = db
    .select({ key, value })
    .from(localSettings)
    .where(and(like(key, EDITOR_LINK_PREFIX + '%'), sql`instr(${value}, ${id}) > 0`))
    .all();
  for (const row of rows) {
    if (row.key.startsWith(activePrefix)) {
      if (row.value === id) return row.key.slice(activePrefix.length);
      continue;
    }
    // Before the independent mapping, the checkpoint was the only link.
    // Only a verified leave releases the draft. A truncated checkpoint may
    // still have the complete draftId field written first by saveEditorLink.
    const projectId = row.key.slice(EDITOR_LINK_PREFIX.length);
    try {
      const data = JSON.parse(row.value ?? 'null');
      if (data?.draftId === draftId && !editorLink.safeParse(data).data?.left) return projectId;
    } catch {
      if (/^\s*\{\s*"draftId"\s*:\s*"([\w-]+)"/.exec(row.value ?? '')?.[1] === draftId)
        return projectId;
    }
  }
}
