import { ClipboardPasteButton } from 'expo-clipboard';
import {
  type NativeStackNavigationProp,
  Stack,
  useLocalSearchParams,
  useNavigation,
} from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ButtonPair } from '@/components/button-pair';
import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { SheetBody } from '@/components/sheet-body';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { hasNonAsciiHost } from '@/utils/format';
import { tallSheetFits } from '@/utils/sheet-fit';

import {
  type PairingRequest,
  pairingSheetPresence,
  usePairingSheet,
} from './upload-deep-link-provider';

const BUTTON_HEIGHT = 50;

/**
 * The route's presentation (`/pair` in the root layout), decided as the sheet opens, as the sheet
 * decides its own layout: full height when it scrolls (large text or a short screen,
 * `tallSheetFits`) or asks about a native return; sized to its content otherwise. `nativeReturn`:
 * the request asks about one (the provider opens `/pair?nativeReturn=1`).
 *
 * The route opens at full height rather than switching to it once the screen renders: on iOS a
 * sheet opened sized to content taller than the screen can keep that height after the switch,
 * which leaves pinned buttons below the screen and a body that never scrolls.
 */
export function pairingSheetOptions(nativeReturn: boolean) {
  return nativeReturn || !tallSheetFits()
    ? { sheetAllowedDetents: [1] }
    : { sheetAllowedDetents: 'fitToContents' as const };
}

/**
 * The pairing sheet (#252), one layout for both ways a pairing arrives:
 * - `confirm`: a link was opened (or Android's install referrer handed one over). Shows the
 *   server and asks before Pulse contacts it (TOFU, PROTOCOL.md §3). "Don't ask again" trusts
 *   that server, so its later links pair without the sheet (trusted-servers.ts).
 * - `paste`: iOS first launch after a store install. Apple's paste button reads the link "Get
 *   Pulse" copied on the tap itself (no "Allow Paste" prompt; iOS fixes its label) and pairs
 *   straight away: the person chose that link on the page, which named the server.
 */
export function PairingSheet() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const {
    request: current,
    connect,
    pairPasted,
    enroll,
    enrolling,
    cancel,
    closed,
  } = usePairingSheet();

  // Decided when the sheet opens, as its route options are (`tallSheetOptions`).
  const [scrolls] = useState(() => !tallSheetFits());
  // Whether the route opened full height, from the same inputs as `pairingSheetOptions`.
  const { nativeReturn: openedForReturn } = useLocalSearchParams<{ nativeReturn?: string }>();
  const openedFullHeight = scrolls || openedForReturn === '1';
  // Android doesn't apply a detents change to an open sheet: react-native-screens reads
  // `sheetAllowedDetents` only as it presents it (and on keyboard changes). A native-return request
  // that replaces a plain one in a sheet opened sized to its content would keep that height, with
  // its pinned buttons below the screen. So the sheet closes instead, and the provider opens it
  // again, full height, for that request. iOS applies the change in place.
  const reopens =
    Platform.OS === 'android' &&
    !openedFullHeight &&
    (current?.kind === 'enroll' || (current?.kind === 'confirm' && !!current.nativeReturnUrl));
  // Once it starts closing to reopen, it stays closing, whatever arrives next: the reopened sheet
  // shows the provider's newest request.
  const [leaving, setLeaving] = useState(false);
  if (reopens && !leaving) setLeaving(true);
  // What this sheet shows: the provider's request, or while it closes to reopen, the one it
  // showed before (the new one doesn't fit this sheet).
  const [onScreen, setOnScreen] = useState(current);
  if (!leaving && !reopens && onScreen !== current) setOnScreen(current);
  const request = leaving ? onScreen : current;
  // Ticked for this request only: a link that replaces it in the open sheet starts unticked, so
  // it never trusts a server the person didn't see.
  const [dontAskFor, setDontAskFor] = useState<PairingRequest | null>(null);
  const dontAsk = request !== null && dontAskFor === request;

  // Swiped down without an answer: tell the provider which request went unanswered. Read through
  // refs so this runs on unmount only, not each time the provider hands over new callbacks.
  const shown = useRef(current);
  const onClosed = useRef(closed);
  const answered = useRef(false);
  // From the moment the sheet starts to close, `shown` stays the request it was closed on: one
  // that arrives during the closing animation isn't the one dismissed, so the provider opens the
  // sheet again for it. A swipe that's let go of reopens (`closing: false`) and tracks again.
  const closing = useRef(false);
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  useEffect(
    () =>
      navigation.addListener('transitionStart', (e) => {
        closing.current = e.data.closing;
      }),
    [navigation],
  );
  useEffect(() => {
    // Closing to reopen, `shown` stays the request the sheet showed too, never the new one: the
    // provider's `closed` then sees a newer request waiting and opens the sheet again for it,
    // rather than taking it as dismissed and dropping it.
    if (current && !closing.current && !leaving) shown.current = current;
    onClosed.current = closed;
  }, [current, closed, leaving]);
  useEffect(() => {
    if (leaving) navigation.goBack();
  }, [leaving, navigation]);
  useEffect(
    () => () => {
      if (!answered.current && shown.current) onClosed.current(shown.current);
    },
    [],
  );
  // Mounted until its closing animation ends: a link's recorder waits for that.
  useEffect(() => pairingSheetPresence.enter(), []);
  // Closing to reopen, its buttons answer nothing: the request they show was replaced, and an
  // answer would leave the waiting one without a sheet. Nor does a Connect tap `connect` refused
  // (`false`): a newer link replaced the request before the tap's handler ran, and the sheet now
  // asks about that one. Counted as answered, a swipe on it would skip `closed`, leaving the
  // provider thinking the sheet open and every later link without one. Marked after the action:
  // its `router.back()` only starts the dismissal, so the unmount check can't run before this.
  const answer = (action: () => boolean | void) => () => {
    if (leaving) return;
    if (action() !== false) answered.current = true;
  };

  if (!request) return null;
  const isPaste = request.kind === 'paste';
  const nativeReturn = request.kind === 'confirm' ? request.nativeReturnUrl : null;
  const isEnrollment = request.kind === 'enroll';
  const fullHeight = scrolls || !!nativeReturn || isEnrollment;

  // Leading-aligned like the app's other sheets; the buttons stay centered.
  const title = (
    <ThemedText type="title2">
      {isPaste
        ? 'Finish pairing'
        : isEnrollment
          ? 'Save this Vault for publishing?'
          : 'Connect to this server?'}
    </ThemedText>
  );

  return (
    <View collapsable={false} style={fullHeight ? styles.fill : undefined}>
      {/* The route opened this way already (`pairingSheetOptions`); this follows a request that
          replaces the one the open sheet shows (iOS; on Android the sheet reopens, `reopens`). */}
      <Stack.Screen options={{ sheetAllowedDetents: fullHeight ? [1] : 'fitToContents' }} />
      {/* Every request's sheet is the app's header and body (and, for a native return, pinned
          actions). The title stays above the body in both, which keeps the body's scroll view off
          the sheet's first-subview chain: on iOS react-native-screens stretches a scroll view it
          finds there to the whole sheet when it opens, and doesn't look again when a native-return
          request replaces a plain one, which would run the body under the pinned buttons. */}
      <View collapsable={false} style={styles.header}>
        {title}
      </View>
      {/* Sized to its content; at large text sizes or on a short screen it opens full height and
          scrolls instead, so Connect is never cut off (`tallSheetFits`). */}
      <SheetBody
        scrolls={fullHeight}
        style={[
          styles.container,
          { paddingTop: 0 },
          nativeReturn || isEnrollment
            ? { paddingBottom: Spacing.four }
            : { paddingBottom: insets.bottom + Spacing.four },
        ]}>
        {/* What pairs: the server, or (paste) the link, whose server Pulse can't see until the tap. */}
        <View style={[styles.server, { backgroundColor: theme.backgroundElement }]}>
          <Icon
            name={isPaste ? 'link' : 'icloud.and.arrow.up'}
            size={17}
            weight="semibold"
            tintColor={theme.accent}
            scalesWithText
          />
          {/* The whole host, never shortened: its end is exactly what a look-alike changes
            ("pulsevault.os.mieweb.org.evil-site.example"), so it wraps instead. */}
          <ThemedText type="headline" style={styles.serverHost}>
            {request.kind === 'enroll'
              ? request.link.server
              : request.kind === 'confirm'
                ? nativeReturn
                  ? request.link.server
                  : request.host
                : 'The link you copied'}
          </ThemedText>
        </View>

        {/* A host with non-ASCII letters, or their punycode ("xn--"), can pass for another name. */}
        {request.kind !== 'paste' &&
          (hasNonAsciiHost(request.host) || /(^|\.)xn--/i.test(request.host)) && (
            <ThemedText type="footnote" themeColor="warning">
              This address contains unusual characters. It may imitate another server’s name.
            </ThemedText>
          )}

        {/* Plain http, which a link may use only for a local address (allowed-url.ts): say that
            its videos travel unencrypted, to anyone on the same network. */}
        {request.kind === 'confirm' && /^http:/i.test(request.link.server) && (
          <ThemedText
            type="footnote"
            themeColor="warning"
            accessibilityLabel="Local network, not encrypted. Others on this network could see your videos.">
            Local network · not encrypted. Others on this network could see your videos.
          </ThemedText>
        )}

        <ThemedText type="body" themeColor="textSecondary">
          {isPaste
            ? 'Paste the link you copied before installing to connect.'
            : isEnrollment
              ? 'Connect to choose this Vault for future Pulses until its permission expires. You choose when to publish each video.'
              : 'Your videos will upload here. Only connect if you recognize it.'}
        </ThemedText>

        {nativeReturn && (
          <View style={styles.destination}>
            <ThemedText type="headline">Return to TimeHuddle after upload?</ThemedText>
            <ThemedText type="body" themeColor="textSecondary">
              Allow this project to reopen this address when you tap Back to TimeHuddle.
            </ThemedText>
            <ThemedText type="footnote">{nativeReturn}</ThemedText>
          </View>
        )}

        {request.kind === 'confirm' && !nativeReturn && (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: dontAsk }}
            hitSlop={Spacing.two}
            onPress={() => setDontAskFor(dontAsk ? null : request)}
            style={styles.dontAsk}>
            <Icon
              name={dontAsk ? 'checkmark.circle.fill' : 'circle'}
              size={22}
              tintColor={dontAsk ? theme.accent : theme.textSecondary}
              scalesWithText
            />
            <ThemedText type="body" style={styles.dontAskLabel}>
              Don’t ask again for this server
            </ThemedText>
          </Pressable>
        )}

        {isPaste ? (
          <View style={styles.actions}>
            <ClipboardPasteButton
              acceptedContentTypes={['url', 'plain-text']}
              displayMode="iconAndLabel"
              cornerStyle="capsule"
              backgroundColor={theme.accent}
              foregroundColor="#ffffff"
              style={styles.button}
              onPress={(data) => {
                if (leaving) return;
                if (pairPasted(request, data.type === 'text' ? data.text : ''))
                  answered.current = true;
              }}
            />
            <Pressable
              accessibilityRole="button"
              hitSlop={Spacing.two}
              onPress={answer(() => cancel(request))}
              style={styles.cancel}>
              <ThemedText type="body" themeColor="textSecondary">
                Cancel
              </ThemedText>
            </Pressable>
          </View>
        ) : nativeReturn || isEnrollment ? null : (
          // The app's paired actions: side by side in one row, the choice on the right, stacked
          // when a label wouldn't fit. (Paste keeps Apple's own button, whose size and shape iOS
          // fixes.)
          <ButtonPair
            secondary={{ variant: 'card', label: 'Cancel', onPress: answer(() => cancel(request)) }}
            primary={{ label: 'Connect', onPress: answer(() => connect(request, dontAsk)) }}
          />
        )}

        {isPaste && (
          // Centered with the Paste button it explains.
          <ThemedText type="footnote" themeColor="textSecondary" style={styles.footnote}>
            Pulse reads your clipboard only when you tap Paste.
          </ThemedText>
        )}
      </SheetBody>
      {isEnrollment && (
        <View style={[styles.nativeActions, { paddingBottom: insets.bottom + Spacing.two }]}>
          <PrimaryButton
            label={enrolling ? 'Connecting…' : 'Connect Vault'}
            testID="pair.connectVault"
            disabled={enrolling}
            busy={enrolling}
            onPress={() => {
              if (!leaving) enroll(request);
            }}
          />
          <PrimaryButton variant="card" label="Cancel" onPress={answer(() => cancel(request))} />
        </View>
      )}
      {nativeReturn && (
        <View style={[styles.nativeActions, { paddingBottom: insets.bottom + Spacing.two }]}>
          <PrimaryButton
            label="Connect & allow return"
            onPress={answer(() => connect(request, false, true))}
          />
          <PrimaryButton
            variant="card"
            label="Connect without return"
            onPress={answer(() => connect(request, false))}
          />
          <PrimaryButton variant="card" label="Cancel" onPress={answer(() => cancel(request))} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'flex-start',
    gap: Spacing.three,
    paddingTop: Spacing.five,
    paddingHorizontal: Spacing.four,
  },
  fill: { flex: 1 },
  // The title's place in `container`, with its gap below.
  header: {
    paddingTop: Spacing.five,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.three,
  },
  destination: { alignSelf: 'stretch', gap: Spacing.one },
  nativeActions: {
    alignSelf: 'stretch',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    gap: Spacing.two,
  },
  footnote: { alignSelf: 'stretch', textAlign: 'center' },
  server: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    maxWidth: '100%',
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    // Not a capsule: a long host wraps to a second line.
    borderRadius: Radius.button,
    borderCurve: 'continuous',
  },
  serverHost: { flexShrink: 1 },
  actions: { alignSelf: 'stretch', alignItems: 'center', gap: Spacing.two, marginTop: Spacing.two },
  button: { alignSelf: 'stretch', height: BUTTON_HEIGHT },
  cancel: { paddingVertical: Spacing.two, paddingHorizontal: Spacing.four },
  dontAsk: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  // Wraps at large text sizes instead of running past the sheet's edge.
  dontAskLabel: { flexShrink: 1 },
});
