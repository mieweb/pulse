import { eq, like } from 'drizzle-orm';
import { Platform } from 'react-native';

import { parsePlaybackRate } from '@/core/media/playback-rate';
import {
  type CameraFacing,
  defaultStabilizationMode,
  type StabilizationMode,
} from '@/core/types/recorder-prefs';

import { db } from './client';
import { settings } from './schema';

const SELECTED_MODEL_KEY = 'transcription.model';

/** Whether the first-run onboarding flow has been completed (or skipped). */
const ONBOARDING_COMPLETE_KEY = 'onboarding.complete';

/** Appearance preference ('system' | 'light' | 'dark'); unset or 'system' = follow the OS. */
const THEME_PREFERENCE_KEY = 'appearance.theme';

/** Persisted recorder preferences (camera-wide, not per-draft). */
export const CAMERA_FACING_KEY = 'camera.facing';
const LEGACY_CAMERA_STABILIZATION_KEY = 'camera.stabilization';
export const CAMERA_STABILIZATION_KEY = 'camera.stabilization.v2';
export const CAMERA_MUTED_KEY = 'camera.muted';

/** Live-queryable: the selected transcription model id (a single settings row). */
export const selectedModelQuery = db
  .select({ value: settings.value })
  .from(settings)
  .where(eq(settings.key, SELECTED_MODEL_KEY));

/** Set (or clear, with `null`) the selected transcription model id. */
export async function setSelectedModel(id: string | null): Promise<void> {
  if (id === null) {
    await db.delete(settings).where(eq(settings.key, SELECTED_MODEL_KEY));
    return;
  }
  await db
    .insert(settings)
    .values({ key: SELECTED_MODEL_KEY, value: id })
    .onConflictDoUpdate({ target: settings.key, set: { value: id } });
}

// Earlier builds stored 'viewed' or the home reminder's snooze timestamp here.
export const IOS_SETUP_REMINDER_KEY = 'iosSetup.reminder';
export const iosSetupReminderQuery = db
  .select({ value: settings.value })
  .from(settings)
  .where(eq(settings.key, IOS_SETUP_REMINDER_KEY));

export function markIOSSetupComplete(): Promise<void> {
  return setSetting(IOS_SETUP_REMINDER_KEY, 'complete');
}

export type ThemePreference = 'system' | 'light' | 'dark';

/** Live-queryable: the stored appearance preference, if the user has set one. */
export const themePreferenceQuery = db
  .select({ value: settings.value })
  .from(settings)
  .where(eq(settings.key, THEME_PREFERENCE_KEY));

/** Set the appearance preference; 'system' means follow the OS scheme. */
export async function setThemePreference(pref: ThemePreference): Promise<void> {
  await setSetting(THEME_PREFERENCE_KEY, pref);
}

/** Whether first-run onboarding has been completed (or explicitly skipped). */
export async function isOnboardingComplete(): Promise<boolean> {
  return (await getSetting(ONBOARDING_COMPLETE_KEY)) === 'true';
}

/** Mark onboarding done so the flow is not shown again. */
export async function markOnboardingComplete(): Promise<void> {
  await setSetting(ONBOARDING_COMPLETE_KEY, 'true');
}

/** Clear the onboarding flag — the flow will show again on next launch (dev/testing). */
export async function resetOnboarding(): Promise<void> {
  await db.delete(settings).where(eq(settings.key, ONBOARDING_COMPLETE_KEY));
}

/**
 * A tip's row: present once the tip is retired, so it never shows again: shown and then closed (or
 * its moment passed while it was up), or its action done before it showed (`useTip`).
 */
const TIP_KEY_PREFIX = 'tip.';

/** The ids of every retired tip. */
export async function seenTips(): Promise<Set<string>> {
  const rows = await db
    .select({ key: settings.key })
    .from(settings)
    .where(like(settings.key, `${TIP_KEY_PREFIX}%`));
  return new Set(rows.map((r) => r.key.slice(TIP_KEY_PREFIX.length)));
}

/** Record that a tip is retired (shown and closed, or its action done): it won't show again. */
export async function markTipSeen(id: string): Promise<void> {
  await setSetting(TIP_KEY_PREFIX + id, 'seen');
}

/** One-shot read of a single settings value (`null` if unset). */
export async function getSetting(key: string): Promise<string | null> {
  const rows = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key));
  return rows[0]?.value ?? null;
}

/** Upsert a single settings value. */
export async function setSetting(key: string, value: string): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } });
}

/** Remove a single settings value. */
export async function deleteSetting(key: string): Promise<void> {
  await db.delete(settings).where(eq(settings.key, key));
}

/** The timeline editor's last view: the one it opens in next time. */
const EDITOR_VIEW_KEY = 'editor.view';
export type EditorView = 'clips' | 'timeline';

/** The editor's first render uses the saved controls and scrub behavior. */
function readEditorSetting(key: string): string | null {
  return (
    db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get()?.value ??
    null
  );
}

export function getEditorView(): EditorView | null {
  const view = readEditorSetting(EDITOR_VIEW_KEY);
  return view === 'clips' || view === 'timeline' ? view : null;
}

const PLAYBACK_RATE_KEY = 'editor.playbackRate';

export function getPlaybackRate(): number {
  return parsePlaybackRate(readEditorSetting(PLAYBACK_RATE_KEY) ?? '') ?? 1;
}

export function setPlaybackRate(rate: number): Promise<void> {
  return setSetting(PLAYBACK_RATE_KEY, String(rate));
}

const PLAYHEAD_SNAP_KEY = 'editor.playheadSnap';

export function getPlayheadSnap(): boolean {
  return readEditorSetting(PLAYHEAD_SNAP_KEY) !== 'false';
}

export function setPlayheadSnap(enabled: boolean): Promise<void> {
  return setSetting(PLAYHEAD_SNAP_KEY, String(enabled));
}

const EXTEND_BEAT_KEY = 'editor.voiceoverExtendBeat';

export function getVoiceoverExtendBeat(): boolean {
  return readEditorSetting(EXTEND_BEAT_KEY) !== 'false';
}

export function setVoiceoverExtendBeat(enabled: boolean): Promise<void> {
  return setSetting(EXTEND_BEAT_KEY, String(enabled));
}

export async function setEditorView(view: EditorView): Promise<void> {
  await setSetting(EDITOR_VIEW_KEY, view);
}

export type RecorderPrefs = {
  facing: CameraFacing;
  stabilization: StabilizationMode;
  muted: boolean;
};

// Local validation list (kept in sync with StabilizationMode in core/types/recorder-prefs.ts)
// so we can reject corrupt/legacy stored values without a runtime import from the recorder module.
const STABILIZATION_VALUES: readonly StabilizationMode[] = ['off', 'standard', 'cinematic', 'auto'];

/** Read the persisted recorder preferences, falling back to defaults for missing/unexpected values. */
export async function getRecorderPrefs(): Promise<RecorderPrefs> {
  const [facing, stabilization, legacyStabilization, muted] = await Promise.all([
    getSetting(CAMERA_FACING_KEY),
    getSetting(CAMERA_STABILIZATION_KEY),
    getSetting(LEGACY_CAMERA_STABILIZATION_KEY),
    getSetting(CAMERA_MUTED_KEY),
  ]);
  // Earlier builds wrote Off on first open, so only their enabled modes carry forward.
  const storedStabilization =
    STABILIZATION_VALUES.find((mode) => mode === stabilization) ??
    STABILIZATION_VALUES.find((mode) => mode !== 'off' && mode === legacyStabilization) ??
    defaultStabilizationMode(Platform.OS);
  return {
    facing: facing === 'front' ? 'front' : 'back',
    // 'cinematic' is an iOS-only AVCapture mode; if it was ever persisted on this device before
    // the option was hidden on Android, degrade to 'standard' rather than feeding CameraX a mode
    // it can't honor.
    stabilization:
      storedStabilization === 'cinematic' && Platform.OS !== 'ios'
        ? 'standard'
        : storedStabilization,
    muted: muted === 'true',
  };
}
