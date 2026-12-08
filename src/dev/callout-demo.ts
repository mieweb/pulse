import { and, eq, isNull } from 'drizzle-orm';
import { applicationId } from 'expo-application';
import { Asset } from 'expo-asset';

import { db } from '@/db/client';
import { drafts, localSettings, segments } from '@/db/schema';
import { copyIntoSegments } from '@/utils/file-store';

const DEMO_ID = 'callout-sample';
const CLIP_ID = 'bookmark-screen';
const INSTALLED_KEY = 'prototype.calloutSampleInstalled';
export const isCalloutTestApp = applicationId === 'com.mieweb.pulse.callouts';
let preparing: Promise<void> | undefined;

/** Give the separate test app one editable example. A user-deleted sample stays deleted. */
export function prepareCalloutDemo(): Promise<void> {
  if (!isCalloutTestApp) return Promise.resolve();
  return (preparing ??= install().catch((error) => {
    preparing = undefined;
    throw error;
  }));
}

async function install(): Promise<void> {
  if (db.select().from(localSettings).where(eq(localSettings.key, INSTALLED_KEY)).get()) {
    addSampleCaptions();
    return;
  }
  const movie = Asset.fromModule(require('../../assets/callouts/bookmarks.mp4'));
  await movie.downloadAsync();
  if (!movie.localUri) throw new Error('The callout sample could not be opened.');
  const originalFilename = await copyIntoSegments(movie.localUri, DEMO_ID, CLIP_ID);
  db.transaction((tx) => {
    tx.insert(drafts).values({ id: DEMO_ID, name: 'Callout playground', lastClipNumber: 1 }).run();
    tx.insert(segments)
      .values({
        id: CLIP_ID,
        draftId: DEMO_ID,
        order: 0,
        label: '1',
        addedAt: Date.now(),
        durationMs: 6000,
        originalFilename,
      })
      .run();
    tx.insert(localSettings).values({ key: INSTALLED_KEY, value: '1' }).run();
  });
  addSampleCaptions();
}

/** Upgrade only the bundled example and preserve any captions the tester already edited. */
function addSampleCaptions() {
  const key = 'prototype.calloutSampleCaptionsInstalled';
  db.transaction((tx) => {
    if (tx.select().from(localSettings).where(eq(localSettings.key, key)).get()) return;
    const target = and(
      eq(segments.id, CLIP_ID),
      eq(segments.draftId, DEMO_ID),
      isNull(segments.captionEdit),
    );
    const row = tx.select({ file: segments.originalFilename }).from(segments).where(target).get();
    if (row) {
      const words = [
        { text: 'Tap', t0: 25, t1: 65 },
        { text: 'Save.', t0: 65, t1: 245 },
        { text: 'Bookmark', t0: 330, t1: 415 },
        { text: 'saved.', t0: 415, t1: 565 },
      ];
      tx.update(segments)
        .set({ captionEdit: JSON.stringify({ file: row.file, words }) })
        .where(target)
        .run();
    }
    tx.insert(localSettings).values({ key, value: '1' }).run();
  });
}
