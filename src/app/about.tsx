import * as Clipboard from 'expo-clipboard';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { Image } from 'expo-image';
import { router, useIsFocused } from 'expo-router';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { SectionHeader } from '@/components/section-header';
import { ThemedText } from '@/components/themed-text';
import { CardShadow, Opacity, Radius, Spacing } from '@/constants/theme';
import {
  commitLabel,
  readBuildInfo,
  versionLabel,
  type BuildConfig,
} from '@/features/about/build-info';
import { formatDetails, type DeviceInfo } from '@/features/about/details';
import { AboutTips } from '@/features/about/about-tips';
import { ReleaseNoteList } from '@/features/about/release-note-list';
import { readReleaseNotes } from '@/features/about/release-notes';
import { useServerCompatibility } from '@/features/about/use-server-compatibility';
import { expoDb } from '@/db/client';
import { deviceOffersAvailable } from '@/features/collab/use-nearby-offer';
import { createLibraryBackup } from '@/features/draft-transfer/library-backup';
import {
  canSaveToDevice,
  saveToDevice,
  savedToast,
} from '@/features/draft-transfer/save-to-device';
import { availableSetupGuides } from '@/features/ios-setup/guides';
import { logEntries, logExportText, writeLogExport } from '@/features/logs/logger';
import { useToast } from '@/features/toast/toast-provider';
import { AboutTutor } from '@/features/tutor/about-tutor';
import {
  clearTrustedServers,
  untrustServer,
  useTrustedServers,
} from '@/features/upload/pairing/trusted-servers';
import { APP_PROTOCOL, protocolRangeLabel } from '@/features/upload/core/client-identity';
import { useTheme } from '@/hooks/use-theme';
import { closeToHome } from '@/shell/standalone/navigation';
import { formatCount } from '@/utils/format';
import { formatDateTime } from '@/utils/relative-date';
import { userMessage } from '@/utils/user-message';

const build = readBuildInfo(Constants.expoConfig as BuildConfig | null, Platform.OS);
const releaseNotes = readReleaseNotes(Constants.expoConfig);
const device: DeviceInfo = {
  os: Platform.OS === 'ios' ? 'iOS' : Platform.OS === 'android' ? 'Android' : Platform.OS,
  osVersion: Device.osVersion,
  model: Device.modelName,
};

/** The app's sheet close control size (pairing, destinations, On-device AI). */
const CLOSE_ICON_SIZE = 28;

/** Copy details is a 20 pt line of text: the slop makes it a 44 pt target. */
const COPY_SLOP = { top: 12, bottom: 12, left: 8, right: 8 };

/** The generated compatibility table (GitHub Pages), with this app's row highlighted. */
const COMPATIBILITY_URL = `https://mieweb.github.io/pulse/compatibility.html?app=${encodeURIComponent(
  build.version,
)}&protocol=${APP_PROTOCOL.min}-${APP_PROTOCOL.max}`;
const MP4_FORMAT_URL = 'https://mieweb.github.io/pulse/mp4-format.html';
const DOWNLOAD_URL = 'https://mieweb.github.io/pulse/download/';

/** A new GitHub issue on the app's repo: Copy details or Share logs gives it the bug report. */
const NEW_ISSUE_URL = 'https://github.com/mieweb/pulse/issues/new';

/**
 * About (#155): version, build number, commit and build date — all injected at build time by
 * `app.config.ts` — plus this app's upload protocol, whether each paired server is compatible,
 * and the debug log. Copy details and Share logs put all of it into one bug report.
 */
export default function AboutScreen() {
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const [closeBarHeight, setCloseBarHeight] = useState(0);
  const hasCaptureGuide = useMemo(
    () => Platform.OS === 'ios' && availableSetupGuides().length > 0,
    [],
  );
  const openCaptureGuide = () => router.push('/ios-setup');
  const theme = useTheme();
  const { showToast } = useToast();
  // Still checked here: Copy details and the log export carry each server's result.
  const servers = useServerCompatibility();
  const trusted = useTrustedServers();
  // No confirm, like the app's other removals: cleared at once. Forgetting a server only means its
  // next link asks first.
  const removeAllTrusted = () => {
    clearTrustedServers().catch((e: unknown) =>
      showToast({
        kind: 'error',
        title: 'Couldn’t clear the trusted servers',
        message: userMessage(e, 'Try again.', 'trusted servers'),
      }),
    );
  };
  const [sharing, setSharing] = useState<'logs' | 'library' | 'save-library' | null>(null);
  const logCount = useMemo(() => logEntries().length, []);

  const details = () =>
    formatDetails({
      build,
      device,
      protocol: APP_PROTOCOL,
      servers,
      trusted,
    });

  const copyDetails = () => {
    // The whole bug report: the details, then the debug log (what Share logs sends as a file).
    void Clipboard.setStringAsync(logExportText(details())).then(
      (ok) =>
        ok && showToast({ title: 'Details copied', message: 'Paste them into your bug report.' }),
      () => showToast({ kind: 'error', title: 'Couldn’t copy the details', message: 'Try again.' }),
    );
  };

  const shareLogs = async () => {
    if (sharing) return;
    setSharing('logs');
    try {
      if (!(await isAvailableAsync())) throw new Error('Sharing isn’t available on this device.');
      const file = writeLogExport(details());
      await shareAsync(file.uri, { mimeType: 'text/plain', dialogTitle: 'Pulse logs' });
    } catch (e) {
      // As a failed copy: nothing to decide, so a toast rather than an alert.
      showToast({
        kind: 'error',
        title: 'Couldn’t share logs',
        message: userMessage(e, 'Try again.', 'share logs'),
      });
    } finally {
      setSharing(null);
    }
  };

  // A ref, not the state: two quick taps both see the state before it re-renders, and a second
  // backup would clear the first one's files mid-zip.
  const backingUp = useRef(false);
  const shareLibrary = async () => {
    if (sharing || backingUp.current) return;
    backingUp.current = true;
    setSharing('library');
    try {
      if (!(await isAvailableAsync())) throw new Error('Sharing isn’t available on this device.');
      const uri = await createLibraryBackup(expoDb, Date.now());
      await shareAsync(uri, {
        mimeType: 'application/zip',
        UTI: 'public.data',
        dialogTitle: 'Share library backup',
      });
    } catch (e) {
      showToast({
        kind: 'error',
        title: 'Couldn’t share the library backup',
        message: userMessage(e, 'Try again.', 'library backup'),
      });
    } finally {
      backingUp.current = false;
      setSharing(null);
    }
  };

  // Android: the same backup, saved in a folder the person picks (its share sheet has no Files
  // target for a .pulse).
  const saveLibrary = async () => {
    if (sharing || backingUp.current) return;
    backingUp.current = true;
    setSharing('save-library');
    try {
      const saved = await saveToDevice(() => createLibraryBackup(expoDb, Date.now()));
      if (saved) showToast(savedToast(saved));
    } catch (e) {
      showToast({
        kind: 'error',
        title: 'Couldn’t save the library backup',
        message: userMessage(e, 'Try again.', 'library backup'),
      });
    } finally {
      backingUp.current = false;
      setSharing(null);
    }
  };

  // The sheet's own glass is the background, as on the app's other sheets; the cards use their
  // row fill.
  const surface = { backgroundColor: theme.card };

  return (
    <View collapsable={false} style={styles.fill}>
      {/* The native iOS form sheet sizes its scroll view to the whole sheet. Reserve the
          measured Close bar (including its safe area) so the last action scrolls clear. */}
      <ScrollView
        contentInset={{ bottom: closeBarHeight }}
        scrollIndicatorInsets={{ bottom: closeBarHeight }}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Platform.OS === 'ios' ? Spacing.three : closeBarHeight + Spacing.three },
        ]}>
        <View style={styles.hero}>
          {/* expo-image, not RN's Image: RN re-fetched and re-decoded the 1024px icon on every
              open (in dev, over Wi-Fi from Metro), so it popped in late or never showed. The
              memory+disk cache makes every open after the first instant. The icon's backdrop fades
              to pure white at the top, so without the hairline its top edge vanishes on a white
              sheet (the App Store outlines light icons the same way). */}
          <Image
            source={require('../../assets/images/icon.png')}
            style={[styles.appIcon, { borderColor: theme.border }]}
            cachePolicy="memory-disk"
          />
          <View style={styles.heroText}>
            <ThemedText type="title2">Pulse</ThemedText>
            <ThemedText themeColor="textSecondary">Version {versionLabel(build)}</ThemedText>
          </View>
          <Pressable
            onPress={closeToHome}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Close"
            style={({ pressed }) => [styles.close, pressed && styles.pressedIcon]}>
            <Icon name="xmark.circle.fill" size={CLOSE_ICON_SIZE} tintColor={theme.textSecondary} />
          </Pressable>
        </View>

        {hasCaptureGuide && <AboutTips focused={focused} openCaptureGuide={openCaptureGuide} />}

        <Section title="Storytelling" surface={surface}>
          <AboutTutor />
        </Section>

        <Section title="Release notes" surface={surface}>
          <ReleaseNoteList release={releaseNotes.current} />
          <Pressable
            onPress={() => router.push('/release-history')}
            accessibilityRole="button"
            accessibilityLabel="Release history"
            accessibilityHint="Shows notes for the previous five releases"
            style={({ pressed }) => [
              styles.centeredAction,
              { borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth },
              pressed && { backgroundColor: theme.backgroundSelected },
            ]}>
            <ThemedText type="subheadlineEmphasized" themeColor="accent">
              Release history
            </ThemedText>
          </Pressable>
        </Section>

        <Section
          title="This build"
          surface={surface}
          action={
            <Pressable
              onPress={copyDetails}
              hitSlop={COPY_SLOP}
              accessibilityRole="button"
              accessibilityLabel="Copy details"
              accessibilityHint="Copies the build, server and trusted-server details and the debug log for a bug report"
              style={({ pressed }) => [styles.copy, pressed && styles.pressedIcon]}>
              <Icon
                name="doc.on.doc"
                size={14}
                weight="semibold"
                tintColor={theme.accent}
                scalesWithText
              />
              <ThemedText type="subheadlineEmphasized" themeColor="accent">
                Copy details
              </ThemedText>
            </Pressable>
          }>
          <Row label="Commit" value={commitLabel(build)} />
          <Row
            label="Built"
            // In the device's time zone: Hermes' own `toLocaleString` reads UTC and labels it
            // local.
            value={build.builtAt ? formatDateTime(build.builtAt.getTime()) : 'Unknown'}
          />
          <Row label="Built against PulseVault" value={build.pulsevault ?? 'Unknown'} />
          <Row
            label="Device"
            value={[device.model, [device.os, device.osVersion].filter(Boolean).join(' ')]
              .filter(Boolean)
              .join(' · ')}
            last
          />
        </Section>

        <Section
          title="Compatibility"
          surface={surface}
          action={
            hasCaptureGuide && (
              <Pressable
                testID="about.iosSetup"
                accessibilityRole="link"
                accessibilityLabel="Quick capture guide"
                onPress={openCaptureGuide}
                hitSlop={COPY_SLOP}
                style={({ pressed }) => pressed && styles.pressedIcon}>
                <ThemedText type="footnote" themeColor="textSecondary" style={styles.guideLink}>
                  Capture guide
                </ThemedText>
              </Pressable>
            )
          }>
          {/* Each paired server's own result is on its row in the destinations sheet (home). */}
          <Row label="Upload protocol" value={`v${protocolRangeLabel(APP_PROTOCOL)}`} />
          <Pressable
            onPress={() => void Linking.openURL(COMPATIBILITY_URL)}
            accessibilityRole="link"
            accessibilityLabel="Compatibility and docs"
            accessibilityHint="Opens which Pulse and PulseVault versions work together"
            style={({ pressed }) => [
              styles.inlineButton,
              pressed && { backgroundColor: theme.backgroundSelected },
            ]}>
            <Icon name="link" size={18} tintColor={theme.accent} scalesWithText />
            <ThemedText themeColor="accent">Compatibility & docs</ThemedText>
          </Pressable>
          <Pressable
            onPress={() =>
              Linking.openURL(MP4_FORMAT_URL).catch(() =>
                showToast({ kind: 'error', title: 'Couldn’t open the MP4 format guide' }),
              )
            }
            accessibilityRole="link"
            accessibilityLabel="Shared MP4 format"
            accessibilityHint="Opens the proposed format for sharing Pulse videos in your browser"
            style={({ pressed }) => [
              styles.inlineButton,
              { borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth },
              pressed && { backgroundColor: theme.backgroundSelected },
            ]}>
            <Icon name="link" size={18} tintColor={theme.accent} scalesWithText />
            <ThemedText themeColor="accent" style={styles.linkLabel}>
              Shared MP4 format
            </ThemedText>
          </Pressable>
        </Section>

        <Section
          title="Trusted servers"
          surface={surface}
          action={
            trusted.length > 0 && (
              <Pressable
                onPress={removeAllTrusted}
                hitSlop={COPY_SLOP}
                accessibilityRole="button"
                accessibilityLabel="Remove all trusted servers"
                style={({ pressed }) => pressed && styles.pressedIcon}>
                <ThemedText type="subheadlineEmphasized" themeColor="accent">
                  Remove all
                </ThemedText>
              </Pressable>
            )
          }>
          {trusted.length === 0 ? (
            <ThemedText type="footnote" themeColor="textSecondary" style={styles.note}>
              None yet. Servers you tick “Don’t ask again” for when pairing show up here.
            </ThemedText>
          ) : (
            <TrustedServers servers={trusted} />
          )}
        </Section>

        <Section
          title={deviceOffersAvailable ? 'Library, devices & logs' : 'Backups & logs'}
          surface={surface}>
          <Pressable
            onPress={() => void shareLibrary()}
            disabled={sharing !== null}
            accessibilityRole="button"
            accessibilityLabel="Share library backup"
            accessibilityHint="Shares every draft, its videos, captions and settings as one .pulse file. Upload tokens are left out."
            accessibilityState={{ busy: sharing === 'library', disabled: sharing !== null }}
            style={({ pressed }) => [
              styles.inlineButton,
              pressed && { backgroundColor: theme.backgroundSelected },
            ]}>
            {sharing === 'library' ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : (
              <Icon name="square.and.arrow.up" size={18} tintColor={theme.accent} scalesWithText />
            )}
            <ThemedText themeColor="accent">Share library backup</ThemedText>
          </Pressable>
          {canSaveToDevice(Platform.OS) && (
            <Pressable
              onPress={() => void saveLibrary()}
              disabled={sharing !== null}
              accessibilityRole="button"
              accessibilityLabel="Save library backup to device"
              accessibilityHint="Saves every draft, its videos, captions and settings as one .pulse file in a folder you choose. Upload tokens are left out."
              accessibilityState={{ busy: sharing === 'save-library', disabled: sharing !== null }}
              style={({ pressed }) => [
                styles.inlineButton,
                pressed && { backgroundColor: theme.backgroundSelected },
              ]}>
              {sharing === 'save-library' ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : (
                <Icon
                  name="square.and.arrow.down"
                  size={18}
                  tintColor={theme.accent}
                  scalesWithText
                />
              )}
              <ThemedText themeColor="accent">Save library backup to device</ThemedText>
            </Pressable>
          )}
          <Pressable
            onPress={() => router.dismissTo({ pathname: '/', params: { browse: 'library' } })}
            disabled={sharing !== null}
            accessibilityRole="button"
            accessibilityLabel="Browse library"
            accessibilityHint="Find beats across projects and see files on this device"
            accessibilityState={{ disabled: sharing !== null }}
            testID="about.library"
            style={({ pressed }) => [
              styles.inlineButton,
              pressed && { backgroundColor: theme.backgroundSelected },
            ]}>
            <Icon name="folder" size={18} tintColor={theme.accent} scalesWithText />
            <ThemedText themeColor="accent" style={styles.linkLabel}>
              Browse library
            </ThemedText>
          </Pressable>
          {deviceOffersAvailable && (
            <Pressable
              onPress={() => router.push('/my-devices')}
              disabled={sharing !== null}
              accessibilityRole="button"
              accessibilityLabel="My Devices"
              accessibilityHint="Link your devices, browse their Pulses and manage access"
              accessibilityState={{ disabled: sharing !== null }}
              testID="about.myDevices"
              style={({ pressed }) => [
                styles.inlineButton,
                pressed && { backgroundColor: theme.backgroundSelected },
              ]}>
              <Icon name="link" size={18} tintColor={theme.accent} scalesWithText />
              <ThemedText themeColor="accent" style={styles.linkLabel}>
                My Devices
              </ThemedText>
            </Pressable>
          )}
          <ThemedText type="footnote" themeColor="textSecondary" style={styles.note}>
            Recent app activity, kept on this device ({formatCount(logCount, 'entry', 'entries')}).
            Upload tokens are removed before anything is saved.
          </ThemedText>
          <Pressable
            onPress={() => void shareLogs()}
            disabled={sharing !== null}
            accessibilityRole="button"
            accessibilityLabel="Share logs"
            accessibilityState={{ busy: sharing === 'logs', disabled: sharing !== null }}
            style={({ pressed }) => [
              styles.inlineButton,
              pressed && { backgroundColor: theme.backgroundSelected },
            ]}>
            {sharing === 'logs' ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : (
              <Icon name="square.and.arrow.up" size={18} tintColor={theme.accent} scalesWithText />
            )}
            <ThemedText themeColor="accent">Share logs</ThemedText>
          </Pressable>
          <Pressable
            onPress={() => void Linking.openURL(NEW_ISSUE_URL)}
            accessibilityRole="link"
            accessibilityLabel="Report an issue"
            accessibilityHint="Opens a new issue for Pulse on GitHub"
            style={({ pressed }) => [
              styles.inlineButton,
              { borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth },
              pressed && { backgroundColor: theme.backgroundSelected },
            ]}>
            <Icon name="ladybug" size={18} tintColor={theme.accent} scalesWithText />
            <ThemedText themeColor="accent">Report an issue</ThemedText>
          </Pressable>
        </Section>
      </ScrollView>

      <View
        onLayout={(event) => setCloseBarHeight(event.nativeEvent.layout.height)}
        style={[
          styles.closeBar,
          {
            backgroundColor: theme.groupedBackground,
            borderColor: theme.border,
            paddingBottom: Math.max(insets.bottom, Spacing.two),
          },
        ]}>
        <Pressable
          testID="about.downloads"
          accessibilityRole="link"
          accessibilityLabel="Get Pulse on other devices"
          accessibilityHint="Opens the downloads page in your browser"
          onPress={() =>
            Linking.openURL(DOWNLOAD_URL).catch(() =>
              showToast({ kind: 'error', title: 'Couldn’t open the Pulse downloads page' }),
            )
          }
          style={({ pressed }) => [
            styles.centeredAction,
            styles.download,
            { backgroundColor: pressed ? theme.backgroundSelected : theme.card },
          ]}>
          <Icon name="square.and.arrow.down" size={18} tintColor={theme.accent} scalesWithText />
          <ThemedText type="subheadlineEmphasized" themeColor="accent" style={styles.linkLabel}>
            Get Pulse on other devices
          </ThemedText>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close About"
          onPress={closeToHome}
          style={styles.centeredAction}>
          <ThemedText type="subheadlineEmphasized" themeColor="accent">
            Close
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

function Section({
  title,
  surface,
  action,
  children,
}: {
  title: string;
  surface: { backgroundColor: string };
  /** A small control at the right end of the section title (e.g. Copy). */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <View style={styles.section}>
      <SectionHeader title={title} action={action} />
      {/* The shadow sits on a wrapper: the card clips its rows to its corners, which would clip a
          shadow on the card itself. */}
      <View style={[styles.cardShadow, surface]}>
        <View style={styles.card}>{children}</View>
      </View>
    </View>
  );
}

/** Above this text size a row stacks its value under its label, as iOS Settings does. */
const STACK_FONT_SCALE = 1.35;

function Row({ label, value, last = false }: { label: string; value: string; last?: boolean }) {
  const theme = useTheme();
  // Side by side, a long value ("iPhone 17 Pro Max · iOS 26.5.1") at a large text size squeezed
  // the label until it broke mid-word ("Devic / e"); stacked, both get the full width.
  const stacked = useWindowDimensions().fontScale > STACK_FONT_SCALE;
  return (
    <View
      style={[
        styles.row,
        stacked && styles.rowStacked,
        !last && { borderBottomColor: theme.border, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}
      accessible
      accessibilityLabel={`${label}: ${value}`}>
      <ThemedText style={styles.rowLabel}>{label}</ThemedText>
      <ThemedText
        themeColor="textSecondary"
        style={[styles.rowValue, stacked && styles.rowValueStacked]}
        selectable>
        {value}
      </ThemedText>
    </View>
  );
}

/**
 * Most servers listed without scrolling; more scroll inside a list of fixed height. A fixed
 * height, not a max: a scroll view that sized itself broke the `fitToContents` sheet's layout.
 */
const MAX_UNSCROLLED_SERVERS = 4;
const SERVER_LIST_HEIGHT = 200;

/**
 * The servers that pair without asking ("Don't ask again" on the pairing sheet), as a dropdown:
 * one row with the count, expanding into the list (which scrolls inside itself when long).
 */
function TrustedServers({ servers }: { servers: string[] }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const count = formatCount(servers.length, 'server', 'servers');
  const rows = servers.map((server) => <TrustedServerRow key={server} server={server} />);
  return (
    <>
      <Pressable
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`Trusted servers, ${count}`}
        // An in-card row: it swaps its fill on press, like About's other rows.
        style={({ pressed }) => [
          styles.row,
          pressed && { backgroundColor: theme.backgroundSelected },
        ]}>
        <ThemedText style={styles.rowLabel}>Don’t ask again for</ThemedText>
        <View style={styles.status}>
          <ThemedText themeColor="textSecondary">{count}</ThemedText>
          <Icon
            name="chevron.up"
            size={14}
            weight="semibold"
            tintColor={theme.textSecondary}
            style={!open && styles.chevronClosed}
            scalesWithText
          />
        </View>
      </Pressable>
      {open &&
        (servers.length > MAX_UNSCROLLED_SERVERS ? (
          // Inside the sheet's scroll view at large text: Android scrolls it only when nested.
          <ScrollView nestedScrollEnabled style={styles.serverList}>
            {rows}
          </ScrollView>
        ) : (
          rows
        ))}
    </>
  );
}

function TrustedServerRow({ server }: { server: string }) {
  const theme = useTheme();
  const { showToast } = useToast();
  const remove = () =>
    untrustServer(server).catch((e: unknown) =>
      showToast({
        kind: 'error',
        title: `Couldn’t remove ${server}`,
        message: userMessage(e, 'Try again.', 'trusted servers'),
      }),
    );
  return (
    <View
      style={[
        styles.row,
        styles.serverRow,
        { borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth },
      ]}>
      <Icon name="checkmark.circle.fill" size={15} tintColor={theme.textSecondary} scalesWithText />
      {/* Middle truncation keeps the domain's end (e.g. "…mieweb.org") visible. */}
      <ThemedText style={styles.serverHost} numberOfLines={1} ellipsizeMode="middle">
        {server}
      </ThemedText>
      {/* No confirm: forgetting one only means its next link asks again. */}
      <Pressable
        onPress={() => void remove()}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Stop trusting ${server}`}
        style={({ pressed }) => pressed && styles.pressedIcon}>
        <Icon name="trash" size={18} tintColor={theme.accent} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  closeBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  centeredAction: { minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  download: {
    flexDirection: 'row',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    marginHorizontal: Spacing.four,
    marginTop: Spacing.two,
    borderRadius: Radius.card,
    borderCurve: 'continuous',
  },
  close: { position: 'absolute', top: 0, end: 0 },
  content: { paddingTop: Spacing.five, paddingHorizontal: Spacing.four, gap: Spacing.four },
  // Leading-aligned like the app's other sheets: the icon, then the name and version beside it.
  // Keep the header’s Close button clear of both the version and the notes as they scroll.
  hero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingEnd: Spacing.five,
  },
  heroText: { flex: 1, gap: Spacing.half },
  guideLink: { textDecorationLine: 'underline' },
  linkLabel: { flexShrink: 1 },
  appIcon: {
    width: 64,
    height: 64,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  section: { gap: Spacing.two },
  copy: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  cardShadow: { borderRadius: Radius.card, borderCurve: 'continuous', ...CardShadow },
  card: { borderRadius: Radius.card, borderCurve: 'continuous', overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
  },
  rowStacked: { flexDirection: 'column', alignItems: 'flex-start', gap: Spacing.half },
  // The label keeps its words whole; the value is the one that wraps.
  rowLabel: { flexShrink: 0 },
  rowValue: { flexShrink: 1, textAlign: 'right' },
  rowValueStacked: { textAlign: 'left' },
  status: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one, flexShrink: 1 },
  serverList: { height: SERVER_LIST_HEIGHT },
  serverHost: { flex: 1 },
  // List rows sit under the dropdown row, inset like iOS's own expanded lists.
  serverRow: { justifyContent: 'flex-start', gap: Spacing.two, paddingLeft: Spacing.four },
  chevronClosed: { transform: [{ rotate: '180deg' }] },
  note: { paddingHorizontal: Spacing.three, paddingTop: 12 },
  // A full-width row inside a card: it swaps its fill on press, as in-card rows do (the card's
  // overflow clipping rounds the fill at the card's corners), rather than dimming.
  inlineButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
  },
  // Copy details and the close button are bare glyphs and text.
  pressedIcon: { opacity: Opacity.pressedGlyph },
});
