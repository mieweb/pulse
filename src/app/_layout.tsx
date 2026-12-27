import { reloadAppAsync } from 'expo';
import Constants from 'expo-constants';
import { getLinkingURL } from 'expo-linking';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';

import { PulseCore } from '@/core/pulse-core';
import { StandaloneRecovery } from '@/core/recovery/standalone-recovery';
import { useStatusBarTop } from '@/core/status-bar/status-bar';
import {
  statusBarAppearance,
  type StatusBarContentStyle,
} from '@/core/status-bar/status-bar-stack';
import { expoDb } from '@/db/client';
import { type BuildConfig, readBuildInfo } from '@/features/about/build-info';
import { deviceLinks } from '@/features/collab/device-links';
import { linkedCapture } from '@/features/collab/linked-capture';
import { linkedLibrary } from '@/features/collab/linked-library';
import { sharing } from '@/features/collab/sharing';
import {
  removeLeftoverRestores,
  restoreLibraryBackup,
} from '@/features/draft-transfer/library-backup';
import { installLogCapture } from '@/features/logs/logger';
import { ScreenCaptureLifecycle } from '@/features/screen-capture/screen-capture';
import { ScreenCaptureDock } from '@/features/screen-capture/screen-capture-dock';
import { ToastProvider, useToast } from '@/features/toast/toast-provider';
import { setClientIdentity } from '@/features/upload/core/client-identity';
import { startUploads } from '@/features/upload/core/start-uploads';
import { UploadStrategyContext } from '@/features/upload/core/target-provider';
import { MP4_EXAMPLE_URL } from '@/features/upload/pairing/deep-link';
import { destinationsSheetOptions } from '@/features/upload/pairing/destinations-sheet';
import { pairingSheetOptions } from '@/features/upload/pairing/pairing-sheet';
import { LINK_HOST } from '@/features/upload/pairing/link-host';
import { poolProvider } from '@/features/upload/pairing/pool-provider';
import { isPlayerLink, sharedPlaybackUrl } from '@/features/upload/pairing/player-link';
import { UploadDeepLinkProvider } from '@/features/upload/pairing/upload-deep-link-provider';
import { useThemeMode } from '@/hooks/use-theme';
import { LockedCaptureLifecycle } from '@/shell/standalone/locked-camera/lifecycle';
import { CameraLaunchListener } from '@/shell/standalone/camera-controls';
import { copyToClipboard } from '@/utils/clipboard';
import { tallSheetOptions } from '@/utils/sheet-fit';

// Give a cold player link the same library underneath it as an in-app presentation.
// Replacing a root player with Home can otherwise strand the first-run welcome over later links.
function launchesPlayer() {
  const url = getLinkingURL();
  return url === MP4_EXAMPLE_URL || (url && isPlayerLink(url, LINK_HOST));
}
export const unstable_settings = launchesPlayer() ? { anchor: 'index' } : {};

/** The Pulse app's start-up, run by PulseCore before anything renders. */
function bootStandalone() {
  // First, so the debug log (About → Share logs) sees the whole session.
  installLogCapture();
  // Every request to a server says which build this is (`Pulse-Client`) and every upload records
  // it (`appVersion`) — PROTOCOL.md §7.2.
  const build = readBuildInfo(Constants.expoConfig as BuildConfig | null, Platform.OS);
  setClientIdentity({ version: build.version, build: build.buildNumber, platform: Platform.OS });
}

/**
 * The recovery screen's restore: stage the backup (there's no sound library to snapshot first),
 * then restart so the next launch swaps it in. Only the Pulse app may restart itself: in the embed
 * a reload would restart the host's runtime.
 */
async function restoreFromRecovery(fileUri: string): Promise<void> {
  await restoreLibraryBackup(expoDb, fileUri, Date.now(), { snapshotCurrent: false });
  await reloadAppAsync('Restoring a library backup');
}

export default function RootLayout() {
  return (
    // The stored theme live-queries the settings table, so PulseCore mounts it inside the
    // library gate — on a fresh install the table doesn't exist until migrations run. The gate's
    // own loading/error UI follows the OS scheme (see use-theme.tsx).
    <PulseCore
      mode="standalone"
      onBoot={bootStandalone}
      wrap={ToastProvider}
      recovery={<StandaloneRecovery restore={restoreFromRecovery} />}
      // Unzipped restores and imports a crash left behind: nothing of this version is writing
      // them yet.
      afterMigrations={removeLeftoverRestores}
      openDocuments={sharing.startDocuments}>
      {/* The Pulse app uploads to destinations paired from links. */}
      <UploadStrategyContext.Provider value={poolProvider}>
        <ThemedNavigation />
      </UploadStrategyContext.Provider>
    </PulseCore>
  );
}

/** Navigation tree, themed from the RESOLVED scheme (manual override, else OS) so the router
 * theme and status bar can't drift from the app's own colors when the user flips the switch. */
function ThemedNavigation() {
  const isDark = useThemeMode() === 'dark';
  // The library gate has completed migrations. A link can cold-start directly in Join or
  // the editor, so nearby reconnects must not depend on visiting Home first.
  useEffect(() => {
    if (sharing.available)
      void sharing.start().catch(() => {
        // Sharing surfaces the service error and provides a retry.
      });
    const stopLibrary = linkedLibrary.start();
    const stopCapture = linkedCapture.start();
    deviceLinks.onAppStateChange(AppState.currentState);
    const subscription = AppState.addEventListener('change', deviceLinks.onAppStateChange);
    return () => {
      subscription.remove();
      deviceLinks.setActive(false);
      stopCapture();
      stopLibrary();
    };
  }, []);
  // The full-screen screens (recorder, editor, export, welcome) appear and go at once, like a
  // camera app's: no slide up from the bottom. The sheets keep the system's own presentation.
  const fullScreen = { presentation: 'fullScreenModal', animation: 'none' } as const;

  return (
    <ThemeProvider value={isDark ? DarkTheme : DefaultTheme}>
      {/* First, so the upload manager has its toast before any link or screen starts an upload. */}
      <UploadsStarter />
      <ScreenCaptureLifecycle />
      <LockedCaptureLifecycle />
      <CameraLaunchListener />
      <UploadDeepLinkProvider>
        {/* A screen take's Stop under every screen that doesn't show its own (#354). */}
        <ScreenCaptureDock>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="ios-setup" options={fullScreen} />
            <Stack.Screen name="capture-beat" options={fullScreen} />
            <Stack.Screen name="join-pulse" options={fullScreen} />
            <Stack.Screen name="my-devices" options={fullScreen} />
            <Stack.Screen name="recorder" options={fullScreen} />
            <Stack.Screen
              name="new-project"
              options={{
                presentation: 'transparentModal',
                animation: 'fade',
                gestureEnabled: false,
              }}
            />
            <Stack.Screen name="export" options={fullScreen} />
            <Stack.Screen name="mp4-example" options={fullScreen} />
            <Stack.Screen name="player" options={fullScreen} />
            <Stack.Screen name="editor" options={{ ...fullScreen, gestureEnabled: false }} />
            <Stack.Screen name="ai-edit" options={{ ...fullScreen, gestureEnabled: false }} />
            <Stack.Screen
              name="about"
              options={() => ({
                presentation: 'formSheet',
                sheetGrabberVisible: true,
                // Notes vary in length; the full-height sheet keeps every section reachable.
                sheetAllowedDetents: [1],
              })}
            />
            <Stack.Screen
              name="release-history"
              options={{
                presentation: 'formSheet',
                sheetGrabberVisible: true,
                sheetAllowedDetents: [1],
              }}
            />
            <Stack.Screen
              name="on-device-ai"
              options={({ route }) => ({
                presentation: 'formSheet',
                sheetGrabberVisible: true,
                ...((route.params as { draftId?: string } | undefined)?.draftId
                  ? { sheetAllowedDetents: [1] }
                  : tallSheetOptions()),
              })}
            />
            <Stack.Screen
              name="destinations"
              options={({ route }) => ({
                presentation: 'formSheet',
                sheetGrabberVisible: true,
                // The home pill passes `?count`; a link without it gives NaN, which sizes the
                // sheet for a long list (`destinationsSheetOptions`).
                ...destinationsSheetOptions(
                  Number((route.params as { count?: string } | undefined)?.count),
                ),
              })}
            />
            <Stack.Screen
              name="pair"
              options={({ route }) => ({
                presentation: 'formSheet',
                // Decided as it opens: the text size then, and whether it asks about a native
                // return (`pairingSheetOptions`).
                ...pairingSheetOptions(
                  (route.params as { nativeReturn?: string } | undefined)?.nativeReturn === '1',
                ),
                sheetGrabberVisible: true,
              })}
            />
            <Stack.Screen
              name="desktop-remote"
              options={{ ...fullScreen, gestureEnabled: false }}
            />
            <Stack.Screen name="onboarding" options={{ ...fullScreen, gestureEnabled: false }} />
          </Stack>
        </ScreenCaptureDock>
      </UploadDeepLinkProvider>
      <StandaloneStatusBar fallback={isDark ? 'light' : 'dark'} />
    </ThemeProvider>
  );
}

/**
 * Runs the upload manager for the app's lifetime, with the app's toast and clipboard. A leaf of its
 * own: the toast context changes with every toast, and the navigation tree shouldn't re-render.
 */
function UploadsStarter() {
  const { showToast } = useToast();
  useEffect(
    () =>
      startUploads({
        showToast,
        copyLink: async (url, isCurrent) => {
          const link = await sharedPlaybackUrl(url, LINK_HOST);
          return isCurrent() && copyToClipboard(link);
        },
      }),
    [showToast],
  );
  return null;
}

/** The standalone implementation of the status-bar port: the style a screen asks for (the newest
 * request wins, e.g. light over the recorder's camera), else the theme's. */
function StandaloneStatusBar({ fallback }: { fallback: StatusBarContentStyle }) {
  const { style, hidden } = statusBarAppearance(useStatusBarTop(), fallback);
  return <StatusBar style={style} hidden={hidden} />;
}
