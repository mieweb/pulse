import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { router, useIsFocused, useLocalSearchParams, useNavigation } from 'expo-router';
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
import { linkedCapture } from '@/features/collab/linked-capture';
import { Page, Row } from '@/features/collab/sharing-controls';
import type { MacDevice, RemoteTake } from '@/features/desktop-remote/controller';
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
import { formatClipCount } from '@/utils/format';

const cameraUnavailable =
  'Camera unavailable. Check camera access for Pulse in Settings and close any other camera activity.';
const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

function MacChoices({
  devices,
  select,
}: {
  devices: readonly MacDevice[];
  select: (mac: MacDevice | 'qr') => void;
}) {
  // Keep the current option and paging control above the fixed Back row, even at large text.
  const [page, setPage] = useState(0);
  const index = page < devices.length ? page : 0;
  const current = devices[index];
  return (
    <Page
      title="Choose a Mac"
      back={close}
      action={{
        label: remote.hasPairing ? 'Use paired Mac' : 'Pair by QR code',
        onPress: () => select('qr'),
        truncate: 'never',
      }}>
      <ThemedText>
        {current
          ? 'Macs in My Devices are ready to use without a QR code.'
          : 'Link a Mac in My Devices or scan its QR code.'}
      </ThemedText>
      <View style={styles.spacer} />
      {current && (
        <Row
          icon="desktopcomputer"
          title={current.name}
          testID="remote.linkedMac"
          detail={
            !current.connected
              ? 'Offline'
              : current.enabled
                ? 'Mac display'
                : 'Remote recording paused'
          }
          onPress={() => select(current)}
        />
      )}
      {devices.length > 1 && (
        <Row
          title="Next Mac"
          testID="remote.nextMac"
          detail={`${(index + 1).toLocaleString()} of ${devices.length.toLocaleString()}`}
          onPress={() => setPage((index + 1) % devices.length)}
        />
      )}
    </Page>
  );
}

const mutedProject =
  'Video audio is muted in this project. Turn it on in Narrate to hear the clip.';
function audioWarning(take: RemoteTake) {
  if (!take.audioWarning) return;
  if (take.audioWarning === 'unchecked')
    return 'Pulse couldn’t check the audio. Play the clip to check the sound.';
  if (take.macAudio === 'system')
    return 'No clear Mac sound detected. Check that an app is playing audio on the Mac.';
  return take.phoneMic
    ? 'Little or no sound detected. Check your phone microphone or try the Mac input.'
    : 'Little or no sound detected. Check the Mac microphone or try the phone mic.';
}

export default function DesktopRemoteRoute() {
  const focused = useIsFocused();
  const navigation = useNavigation();
  const params = useLocalSearchParams<{
    draftId?: string;
    anchor?: string;
    returnTo?: string;
    from?: string;
  }>();
  // Only the project + supplies a destination. Standalone remote sessions keep their own picker.
  const project =
    (params.returnTo === 'editor' || params.returnTo === 'recorder') &&
    typeof params.draftId === 'string' &&
    params.draftId
      ? params.draftId
      : null;
  const fromDevices = params.from === 'devices';
  const macs = useSyncExternalStore(linkedCapture.subscribe, linkedCapture.getSnapshot);
  const initialized = useRef(false);
  // Reuse the boundary for the whole run. After a split, it resolves to the right half.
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
  // Abandon only the code this screen presented. A new deep link may already be waiting.
  useEffect(() => {
    if (focused && invite)
      return navigation.addListener('beforeRemove', () => consumeInvite(invite));
  }, [focused, invite, navigation]);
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
  const destination = drafts.find((draft) => draft.id === target);
  const targetLabel = target ? destination?.name || 'Untitled project' : 'New desktop project';
  const holding = phase === 'recording' || phase === 'starting';
  const saving = phase === 'saving';
  const showShutter = phase === 'ready' || holding;
  const audioLocked = holding || saving || micPending;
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
  }, [added, focused, muted, showToast, target]);

  useEffect(() => {
    if (!focused || !supportsDesktop) return;
    let mounted = true;
    void remote.load().then(() => {
      if (!mounted) return;
      if (!initialized.current && remote.snapshot().phase !== 'unavailable') {
        // My Devices already selected the exact link. A scanned invitation always
        // goes through the existing explicit approval flow.
        if (!fromDevices) remote.select(!project && getDesktopInvite() ? 'qr' : 'auto');
        initialized.current = true;
      }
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
  }, [focused, fromDevices, project]);

  const descriptions = {
    loading: 'Opening desktop remote…',
    choosing: '',
    unavailable: 'Could not open the saved pairing. Unlock your phone and try again.',
    unpaired: invite
      ? `Pair with the Mac at ${invite.host}. Both devices must be on the same local network.`
      : 'Link a Mac in My Devices, or choose Pair iPhone → Show QR code on the Mac and scan it here.',
    reconnecting: 'Reconnecting to your Mac…',
    revoked: 'This Mac no longer recognizes this phone. Forget this Mac to pair again.',
    ready: phoneMic
      ? 'The phone mic goes into this project. The Mac copy is video only.'
      : input === 'off'
        ? 'Video only. Choose Phone mic or turn on audio on your Mac.'
        : input === 'system'
          ? 'Records sound from other apps across the Mac. The preview is silent.'
          : input === 'microphone'
            ? 'The preview is silent. Play the clip to hear the Mac microphone.'
            : 'Check the audio input on your Mac. The preview is silent.',
    starting: 'Starting the capture…',
    recording: phoneMic
      ? 'Recording with phone mic'
      : input === 'off'
        ? 'Recording video only'
        : `Recording with ${macLabel}`,
    pending: session?.take
      ? 'A desktop take is waiting to finish.'
      : 'An earlier transfer is still waiting on the Mac. Discard the transfer to record again. The original stays on the Mac.',
    disconnecting: session?.linked ? 'Discarding transfer…' : 'Forgetting Mac…',
    pairing: '',
    saving: '',
  };
  const description = supportsDesktop
    ? descriptions[phase]
    : 'Open this code with the native Pulse app.';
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
  if (phase === 'choosing') {
    return (
      <MacChoices
        devices={macs}
        select={(mac) => {
          setMicChoice(undefined);
          setSelected(undefined);
          setMicMessage('');
          setScanError('');
          inserting.current = false;
          if (mac !== 'qr' && invite) consumeInvite(invite);
          remote.select(mac);
        }}
      />
    );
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
          {project || session?.linked ? 'Mac display' : 'Desktop remote'}
        </ThemedText>
        {project ? (
          <ThemedText type="subheadline" themeColor="textSecondary" numberOfLines={2}>
            {session?.linked ? `${session.linked.name} · ${targetLabel}` : targetLabel}
            {destination && ` · ${formatClipCount(destination.segmentCount)}`}
          </ThemedText>
        ) : (
          !!session && (
            <ThemedText themeColor="textSecondary">
              {session.linked ? session.linked.name : session.host}
            </ThemedText>
          )
        )}
        {!!description && <ThemedText accessibilityLiveRegion="polite">{description}</ThemedText>}
        {showShutter && muted && <ThemedText accessibilityRole="alert">{mutedProject}</ThemedText>}
        {showShutter && !!micMessage && (
          <ThemedText accessibilityRole="alert">{micMessage}</ThemedText>
        )}
        {!!message && (
          <ThemedText accessibilityLiveRegion="polite">
            {project && added?.draft === project && phase === 'ready'
              ? 'Clip added. Hold to record another.'
              : message}
          </ThemedText>
        )}
        {!!scanError && phase === 'unpaired' && !invite && (
          <ThemedText accessibilityRole="alert">{scanError}</ThemedText>
        )}
        {phase === 'pending' && session?.take && session.take.draft !== target && (
          <ThemedText>Retry will save the earlier clip to its original project.</ThemedText>
        )}
        {focused && foreground && (showShutter || saving) && !choosing && !confirmForget ? (
          <MacPreview saving={saving} />
        ) : (
          <View style={styles.spacer} />
        )}
        {confirmForget ? (
          <ThemedText>
            {session?.linked
              ? 'Discard this transfer and any phone narration? The original video stays on the Mac. Your devices stay linked.'
              : session?.take
                ? 'Forget this Mac and discard the pending transfer and any phone narration? The original video stays on the Mac.'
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
            {session && !session.linked && invite && (
              <ThemedText>
                This phone is already paired. Forget this Mac to use a different code.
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
            {supportsDesktop &&
              (macs.length > 0 || session?.linked) &&
              !session?.take &&
              !micPending &&
              ['ready', 'unpaired', 'reconnecting', 'revoked'].includes(phase) && (
                <PrimaryButton
                  variant="card"
                  label="Choose a Mac"
                  testID="remote.choose"
                  onPress={() => remote.select('choose')}
                />
              )}
            {session &&
              (!session.linked || phase === 'pending') &&
              (!project || phase !== 'ready') &&
              ['ready', 'pending', 'reconnecting', 'revoked'].includes(phase) && (
                <PrimaryButton
                  variant="card"
                  label={session.linked ? 'Discard transfer' : 'Forget Mac'}
                  onPress={() => setConfirmForget(true)}
                />
              )}
          </>
        )}
      </ScrollView>
      <View style={styles.footer}>
        {confirmForget ? (
          <>
            <PrimaryButton
              variant="card"
              label={session?.linked ? 'Discard transfer' : 'Forget Mac'}
              onPress={forget}
            />
            <PrimaryButton
              label={session?.take || session?.linked ? 'Keep transfer' : 'Keep pairing'}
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
                    setScanError('Open your phone settings and allow camera access for Pulse.'),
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
                onPress={() =>
                  void remote.load().then(() => {
                    remote.select(
                      fromDevices ? 'choose' : !project && getDesktopInvite() ? 'qr' : 'auto',
                    );
                    void remote.heartbeat();
                  })
                }
              />
            )}
            {phase === 'pending' && session?.take && (
              <PrimaryButton
                label="Retry transfer"
                onPress={() => {
                  inserting.current = true;
                  void remote.finish();
                }}
              />
            )}
            {(showShutter || saving) && (
              <>
                <ButtonPair
                  secondary={{
                    variant: 'card',
                    label: macLabel,
                    icon: phoneMic ? 'desktopcomputer' : 'checkmark.circle.fill',
                    accessibilityState: { selected: !phoneMic, disabled: audioLocked },
                    disabled: audioLocked,
                    onPress: () => void chooseMic(false),
                  }}
                  primary={{
                    variant: 'card',
                    label: 'Phone mic',
                    icon: phoneMic ? 'checkmark.circle.fill' : 'mic.fill',
                    accessibilityState: {
                      selected: phoneMic,
                      disabled: audioLocked,
                      busy: micPending,
                    },
                    busy: micPending,
                    disabled: audioLocked,
                    onPress: () => void chooseMic(true),
                  }}
                />
                <PrimaryButton
                  label={saving ? 'Saving clip…' : 'Hold to record'}
                  busy={saving}
                  disabled={micPending || saving}
                  onPressIn={start}
                  onPressOut={() => remote.release()}
                  accessibilityHint="Release to save the clip. Hold again to record another."
                />
                <PrimaryButton
                  label={holding ? 'Stop recording' : 'Start recording'}
                  variant="card"
                  disabled={micPending || saving}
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
