import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Linking, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ButtonPair } from '@/components/button-pair';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { anchorFromRouteParam } from '@/core/clip-anchor';
import { draftListQuery } from '@/db/drafts';
import { voiceoverSettingsQuery } from '@/db/voiceovers';
import type { RemoteTake } from '@/features/desktop-remote/controller';
import {
  consumeInvite,
  getDesktopInvite,
  receiveDesktopLink,
  subscribeDesktopInvite,
} from '@/features/desktop-remote/invitation';
import { MacPreview } from '@/features/desktop-remote/mac-preview';
import { enablePhoneNarration } from '@/features/desktop-remote/narration';
import { remote, scanInvitation, supportsDesktop } from '@/features/desktop-remote/session';
import { useToast } from '@/features/toast/toast-provider';

const cameraUnavailable =
  'Camera unavailable. Check camera access for Pulse in Settings and close any other camera activity.';
const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

const mutedProject =
  'Video audio is muted in this project. Turn it on in Narrate to hear the clip.';
function audioWarning(take: RemoteTake) {
  if (!take.audioWarning) return;
  if (take.audioWarning === 'unchecked')
    return 'Pulse couldn’t check the audio. Play the clip to check the sound.';
  if (take.macAudio === 'system')
    return 'No clear Mac sound detected. Check that an app is playing audio on the Mac.';
  return take.phoneMic
    ? 'Little or no sound detected. Check the iPhone microphone or try the Mac input.'
    : 'Little or no sound detected. Check the Mac microphone or try the iPhone mic.';
}

export default function DesktopRemoteRoute() {
  const focused = useIsFocused();
  const params = useLocalSearchParams<{ draftId?: string; anchor?: string; returnTo?: string }>();
  // Only the project + supplies a destination. Standalone remote sessions keep their own picker.
  const project =
    (params.returnTo === 'editor' || params.returnTo === 'recorder') &&
    typeof params.draftId === 'string' &&
    params.draftId
      ? params.draftId
      : null;
  const [anchor] = useState(() => anchorFromRouteParam(params.anchor));
  const inserting = useRef(false);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const insets = useSafeAreaInsets();
  const { data: drafts } = useLiveQuery(draftListQuery);
  const { showToast } = useToast();
  const { session, phase, message, added, macAudio } = useSyncExternalStore(
    remote.subscribe,
    remote.snapshot,
  );
  const invite = useSyncExternalStore(subscribeDesktopInvite, getDesktopInvite);
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState<string | null | undefined>();
  const [micChoice, setMicChoice] = useState<boolean>();
  const phoneMic = micChoice ?? session?.preferPhoneMic ?? false;
  const [micMessage, setMicMessage] = useState('');
  const [micPending, setMicPending] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const target = project ?? (selected === undefined ? (session?.draft ?? null) : selected);
  const { data: settings } = useLiveQuery(voiceoverSettingsQuery(target ?? ''), [target]);
  const muted = !!settings[0]?.sourceAudioMuted;
  const targetLabel = target
    ? drafts.find((d) => d.id === target)?.name || 'Untitled project'
    : 'New desktop project';
  const holding = phase === 'recording' || phase === 'starting';
  const showShutter = phase === 'ready' || holding;
  const input = holding ? (session?.take?.macAudio ?? macAudio) : macAudio;
  const macLabel =
    input === 'off'
      ? 'Mac muted'
      : input === 'system'
        ? 'Mac sound'
        : input === 'microphone'
          ? 'Mac mic'
          : 'Mac input';

  useEffect(() => {
    if (!focused || !inserting.current || !added) return;
    inserting.current = false;
    const warning =
      audioWarning(added) ?? (muted && added.draft === target ? mutedProject : undefined);
    if (warning) showToast({ kind: 'warning', title: 'Clip added', message: warning });
    if (project && added.draft === project) close();
  }, [added, focused, muted, project, showToast, target]);

  useEffect(() => {
    if (!focused || !supportsDesktop) return;
    let mounted = true;
    void remote.load().then(() => {
      if (!mounted) return;
      setForeground(AppState.currentState === 'active');
      void remote.setActive(AppState.currentState !== 'background');
    });
    const sub = AppState.addEventListener('change', (state) => {
      setForeground(state === 'active');
      if (state === 'inactive') remote.release();
      else remote.setActive(state === 'active');
    });
    const timer = setInterval(() => {
      void remote.heartbeat();
    }, 2000);
    return () => {
      mounted = false;
      sub.remove();
      clearInterval(timer);
      remote.setActive(false);
    };
  }, [focused]);

  const descriptions = {
    loading: 'Opening desktop remote…',
    unavailable: 'Could not open the saved pairing. Unlock your iPhone and try again.',
    unpaired: invite
      ? `Pair with the Mac at ${invite.host}. Both devices must be on the same local network.`
      : 'On your Mac, open Pair iPhone and choose Show QR code. Scan it here once to remember this Mac.',
    reconnecting: 'Reconnecting to your Mac…',
    revoked: 'This Mac no longer recognizes this iPhone. Forget this Mac to pair again.',
    ready: phoneMic
      ? 'The iPhone mic goes into this project. The Mac copy is video only.'
      : input === 'off'
        ? 'Video only. Choose iPhone mic or turn on audio on your Mac.'
        : input === 'system'
          ? 'Records sound from other apps across the Mac. The preview is silent.'
          : input === 'microphone'
            ? 'The preview is silent. Play the clip to hear the Mac microphone.'
            : 'Check the audio input on your Mac. The preview is silent.',
    starting: 'Starting the capture…',
    recording: phoneMic
      ? 'Recording with iPhone mic'
      : input === 'off'
        ? 'Recording video only'
        : `Recording with ${macLabel}`,
    pending: 'A desktop take is waiting to finish.',
    disconnecting: 'Forgetting Mac…',
    pairing: '',
    saving: '',
  };
  const description = supportsDesktop
    ? descriptions[phase]
    : 'Open this code with the Pulse iPhone app.';
  async function chooseMic(phone: boolean) {
    if (!phone) {
      setMicChoice(false);
      setMicMessage('');
      return;
    }
    setMicPending(true);
    try {
      await enablePhoneNarration();
      setMicChoice(true);
      setMicMessage('');
    } catch (error) {
      setMicMessage(error instanceof Error ? error.message : 'Microphone access is unavailable.');
    } finally {
      setMicPending(false);
    }
  }
  const start = () => {
    // A newly created project becomes the target for subsequent takes.
    setSelected(undefined);
    inserting.current = true;
    void remote.start(target, phoneMic, project ? anchor : undefined);
  };
  const forget = () => {
    inserting.current = false;
    setConfirmForget(false);
    setChoosing(false);
    setSelected(undefined);
    setMicChoice(undefined);
    setMicMessage('');
    void remote.forget();
  };
  async function scan() {
    setScanError('');
    setScanning(true);
    try {
      const code = await scanInvitation();
      if (code) {
        receiveDesktopLink(code);
        if (!getDesktopInvite())
          setScanError('Show a new pairing code in Pulse Desktop and try again.');
      }
    } catch {
      setScanError(cameraUnavailable);
    } finally {
      setScanning(false);
    }
  }
  return (
    <ThemedView
      type="groupedBackground"
      style={[
        styles.screen,
        {
          paddingTop: insets.top + (project ? Spacing.two : Spacing.four),
          paddingBottom: insets.bottom + Spacing.two,
        },
      ]}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">
        <ThemedText type={project ? 'subtitle' : 'largeTitle'} accessibilityRole="header">
          {project ? 'Mac display' : 'Desktop remote'}
        </ThemedText>
        {project ? (
          <ThemedText type="subheadline" themeColor="textSecondary" numberOfLines={2}>
            {targetLabel}
          </ThemedText>
        ) : (
          !!session && <ThemedText themeColor="textSecondary">{session.host}</ThemedText>
        )}
        {!!description && <ThemedText accessibilityLiveRegion="polite">{description}</ThemedText>}
        {showShutter && muted && <ThemedText accessibilityRole="alert">{mutedProject}</ThemedText>}
        {showShutter && !!micMessage && (
          <ThemedText accessibilityRole="alert">{micMessage}</ThemedText>
        )}
        {!!message && <ThemedText accessibilityLiveRegion="polite">{message}</ThemedText>}
        {!!scanError && phase === 'unpaired' && !invite && (
          <ThemedText accessibilityRole="alert">{scanError}</ThemedText>
        )}
        {phase === 'pending' && session?.take && session.take.draft !== target && (
          <ThemedText>Retry will save the earlier clip to its original project.</ThemedText>
        )}
        {focused && foreground && showShutter && !choosing && !confirmForget ? (
          <MacPreview />
        ) : (
          <View style={styles.spacer} />
        )}
        {confirmForget ? (
          <ThemedText>
            {session?.take
              ? 'Forget this Mac and discard the pending transfer and any iPhone narration? The original video stays on the Mac.'
              : 'Forget this Mac? You’ll need to scan its code to pair again. Close keeps the pairing.'}
          </ThemedText>
        ) : choosing ? (
          <>
            <ThemedText type="headline">Capture settings</ThemedText>
            <ThemedText>Append clips to project</ThemedText>
            <PrimaryButton
              label="New desktop project"
              variant="card"
              onPress={() => {
                setSelected(null);
                setChoosing(false);
              }}
            />
            {drafts
              .filter((draft) => draft.uploadStatus !== 'uploading')
              .map((draft) => (
                <PrimaryButton
                  key={draft.id}
                  label={draft.name || 'Untitled project'}
                  variant="card"
                  onPress={() => {
                    setSelected(draft.id);
                    setChoosing(false);
                  }}
                />
              ))}
          </>
        ) : (
          <>
            {session && invite && (
              <ThemedText>
                This iPhone is already paired. Forget this Mac to use a different code.
              </ThemedText>
            )}
            {showShutter && !project && (
              <PrimaryButton
                variant="card"
                disabled={holding}
                label={`Capture settings · ${targetLabel}`}
                onPress={() => setChoosing(true)}
              />
            )}
            {!project && phase === 'ready' && session?.draft && (
              <PrimaryButton
                label="Open project"
                variant="card"
                onPress={() =>
                  router.push({ pathname: '/editor', params: { draftId: session.draft! } })
                }
              />
            )}
            {session &&
              (!project || phase !== 'ready') &&
              ['ready', 'pending', 'reconnecting', 'revoked'].includes(phase) && (
                <PrimaryButton
                  variant="card"
                  label="Forget Mac"
                  onPress={() => setConfirmForget(true)}
                />
              )}
          </>
        )}
      </ScrollView>
      <View style={styles.footer}>
        {confirmForget ? (
          <>
            <PrimaryButton variant="card" label="Forget Mac" onPress={forget} />
            <PrimaryButton
              label={session?.take ? 'Keep transfer' : 'Keep pairing'}
              onPress={() => setConfirmForget(false)}
            />
          </>
        ) : choosing ? (
          <PrimaryButton label="Done" onPress={() => setChoosing(false)} />
        ) : (
          <>
            {phase === 'unpaired' && supportsDesktop && invite && (
              <PrimaryButton
                label="Pair with Mac"
                onPress={() => {
                  void remote.pair(invite).then(() => {
                    if (remote.snapshot().phase === 'ready') consumeInvite(invite);
                  });
                }}
              />
            )}
            {phase === 'unpaired' && !invite && scanError === cameraUnavailable && (
              <PrimaryButton
                label="Open Settings"
                variant="card"
                onPress={() =>
                  void Linking.openSettings().catch(() =>
                    setScanError('Open iPhone Settings, choose Pulse and enable Camera.'),
                  )
                }
              />
            )}
            {phase === 'unpaired' && supportsDesktop && (
              <PrimaryButton
                label={invite ? 'Scan another code' : 'Scan Mac QR code'}
                variant={invite ? 'card' : undefined}
                busy={scanning}
                disabled={scanning}
                onPress={() => void scan()}
              />
            )}
            {phase === 'unavailable' && (
              <PrimaryButton
                label="Retry"
                onPress={() => void remote.load().then(() => remote.heartbeat())}
              />
            )}
            {phase === 'pending' && (
              <PrimaryButton
                label="Retry transfer"
                onPress={() => {
                  inserting.current = true;
                  void remote.finish();
                }}
              />
            )}
            {showShutter && (
              <>
                <ButtonPair
                  secondary={{
                    variant: 'card',
                    label: macLabel,
                    icon: phoneMic ? 'desktopcomputer' : 'checkmark.circle.fill',
                    accessibilityState: { selected: !phoneMic, disabled: holding || micPending },
                    disabled: holding || micPending,
                    onPress: () => void chooseMic(false),
                  }}
                  primary={{
                    variant: 'card',
                    label: 'iPhone mic',
                    icon: phoneMic ? 'checkmark.circle.fill' : 'mic.fill',
                    accessibilityState: {
                      selected: phoneMic,
                      disabled: holding || micPending,
                      busy: micPending,
                    },
                    busy: micPending,
                    disabled: holding || micPending,
                    onPress: () => void chooseMic(true),
                  }}
                />
                <PrimaryButton
                  label="Hold to record"
                  disabled={micPending}
                  onPressIn={start}
                  onPressOut={() => remote.release()}
                  accessibilityHint="Hold to record the Mac screen. Release to finish the clip."
                />
                <PrimaryButton
                  label={holding ? 'Stop recording' : 'Start recording'}
                  variant="card"
                  disabled={micPending}
                  onPress={holding ? () => remote.release() : start}
                />
              </>
            )}
            <PrimaryButton
              variant="card"
              label={phase === 'pairing' ? 'Cancel pairing' : project ? 'Back to project' : 'Close'}
              disabled={!!project && (holding || phase === 'saving')}
              onPress={close}
            />
          </>
        )}
      </View>
    </ThemedView>
  );
}
const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: Spacing.four },
  content: { flexGrow: 1, gap: Spacing.two },
  spacer: { flexGrow: 1, minHeight: Spacing.four },
  scroll: { flex: 1, minHeight: 0 },
  footer: { flexShrink: 0, gap: Spacing.two, paddingTop: Spacing.two },
});
