import { modelName } from 'expo-device';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { AppState, BackHandler, useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { MaxTextScale } from '@/constants/theme';
import { useScreenFocusEffect } from '@/core/navigation/focus';
import { validOfferName } from './access';
import { deviceLinks } from './device-links';
import { LinkedDeviceScreen } from './linked-device-screen';
import { Field, Page, Row } from './sharing-controls';
import { VerificationCode } from './sharing-nearby';
import { SharingScreen } from './sharing-screen';
import { useDeviceOffer } from './use-nearby-offer';

type Panel =
  | 'list'
  | 'link'
  | { view: 'browse' | 'access' | 'unlink'; id: string; error?: string }
  | { view: 'open'; projectId: string };

export function MyDevicesScreen({
  onClose,
  onOpenDraft,
}: {
  onClose: () => void;
  onOpenDraft: (id: string) => void;
}) {
  const { devices, error, needsSetup } = useSyncExternalStore(
    deviceLinks.subscribe,
    deviceLinks.getSnapshot,
    deviceLinks.getSnapshot,
  );
  const [panel, setPanel] = useState<Panel>('list');
  const [name, setName] = useState(modelName?.trim() || 'My device');
  const nearby = useDeviceOffer();
  const { state, stop, decline } = nearby;
  const selected =
    typeof panel === 'object' &&
    panel.view !== 'open' &&
    devices.find((device) => device.id === panel.id);
  const open = useCallback((projectId: string) => setPanel({ view: 'open', projectId }), []);

  useScreenFocusEffect(
    useCallback(() => {
      deviceLinks.start();
      const subscription = AppState.addEventListener('change', (status) => {
        // The native offer may already be over while a code still awaits confirmation.
        if (status === 'background') stop();
      });
      return () => {
        subscription.remove();
        stop();
      };
    }, [stop]),
  );

  const back = useCallback(() => {
    if (panel !== 'link') {
      if (typeof panel === 'object' && panel.view !== 'open' && selected) {
        if (panel.view === 'browse') setPanel('list');
        else setPanel({ view: panel.view === 'unlink' ? 'access' : 'browse', id: selected.id });
      } else onClose();
      return;
    }
    if (state.kind === 'request') return decline();
    if (state.kind === 'idle' || state.kind === 'sent') setPanel('list');
    stop();
  }, [panel, selected, state.kind, decline, stop, onClose]);

  useScreenFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        back();
        return true;
      });
      return () => subscription.remove();
    }, [back]),
  );

  if (typeof panel === 'object' && panel.view === 'open') {
    return (
      <SharingScreen
        entry={{ kind: 'open', projectId: panel.projectId }}
        onClose={onClose}
        onOpenDraft={onOpenDraft}
      />
    );
  }
  if (typeof panel === 'object' && selected) {
    const { id, name, connected, allowBrowse } = selected;
    if (panel.view === 'browse') {
      return (
        <LinkedDeviceScreen
          key={id}
          id={id}
          name={name}
          connected={connected}
          onBack={back}
          onManage={() => setPanel({ view: 'access', id })}
          onOpen={open}
        />
      );
    }
    if (panel.view === 'access') {
      const changeAccess = () => {
        try {
          deviceLinks.setBrowseAccess(id, !allowBrowse);
          setPanel({ view: 'access', id });
        } catch {
          setPanel({ view: 'access', id, error: 'Couldn’t change access. Try again.' });
        }
      };
      return (
        <Page
          title="Manage access"
          back={back}
          error={panel.error}
          action={{
            label: allowBrowse ? 'Stop browsing' : 'Allow browsing',
            testID: 'devices.access',
            onPress: changeAccess,
            truncate: 'never',
          }}>
          <ThemedText type="headline" accessibilityLiveRegion="polite">
            {allowBrowse
              ? `${name} can browse your Pulses on this device.`
              : `${name} can’t browse your Pulses on this device.`}
          </ThemedText>
          <ThemedText>
            {allowBrowse
              ? 'Stopping browsing blocks new access. To stop syncing an existing Pulse, open Sharing for that Pulse and choose Revoke access for the editor.'
              : `Allow ${name} to browse and edit any Pulse you own here, including new ones, without asking again. Pulses shared with you stay private.`}
          </ThemedText>
          <ThemedText themeColor="textSecondary">
            Editors can keep saved edit history, text and original recordings, including deleted and
            trimmed footage.
          </ThemedText>
          <View style={{ flexGrow: 1 }} />
          <Row
            title="Unlink device"
            testID="devices.confirmUnlink"
            destructive
            onPress={() => setPanel({ view: 'unlink', id })}
          />
        </Page>
      );
    }
    const unlink = () => {
      try {
        deviceLinks.unlink(id);
        setPanel('list');
      } catch {
        setPanel({ view: 'unlink', id, error: 'Couldn’t unlink this device. Try again.' });
      }
    };
    return (
      <Page
        title="Unlink device?"
        backLabel="Cancel"
        back={back}
        error={panel.error}
        action={{ label: 'Unlink', testID: 'devices.unlink', onPress: unlink }}>
        <ThemedText type="headline">{name}</ThemedText>
        <ThemedText>
          This removes the link between these two devices. Other pairs stay linked. If the other
          device is offline, unlink there too.
        </ThemedText>
        <ThemedText themeColor="textSecondary">
          This won’t change access to shared projects or Pulse Desktop remote pairings.
        </ThemedText>
      </Page>
    );
  }

  if (panel !== 'link') {
    return (
      <Page
        title="My Devices"
        backLabel="Close"
        back={back}
        error={error}
        showSyncingGuide
        action={
          error
            ? { label: 'Try again', testID: 'devices.retry', onPress: deviceLinks.start }
            : nearby.available
              ? { label: 'Link device', testID: 'devices.link', onPress: () => setPanel('link') }
              : undefined
        }>
        <ThemedText>
          {devices.length
            ? 'Choose a device to browse its Pulses.'
            : 'Link your own devices to browse and edit Pulses.'}
        </ThemedText>
        {!devices.length && (
          <ThemedText themeColor="textSecondary">For one Pulse, use Collaborate.</ThemedText>
        )}
        <View style={{ flexGrow: 1 }} />
        {!nearby.available && (
          <ThemedText>Nearby linking is unavailable in this version of Pulse.</ThemedText>
        )}
        {!devices.length && !error && (
          <ThemedText type="headline">No linked devices yet</ThemedText>
        )}
        {needsSetup && (
          <Row
            title="Connect my devices"
            detail="Let previously linked devices browse all your Pulses and connect to each other. Devices you turned off stay off."
            icon="link"
            testID="devices.enableExisting"
            onPress={() => deviceLinks.enableExisting()}
          />
        )}
        <DeviceRows devices={devices} select={(id) => setPanel({ view: 'browse', id })} />
      </Page>
    );
  }

  const alias = name.trim();
  if (state.kind === 'idle') {
    const valid = validOfferName(alias);
    return (
      <Page title="Link device" backLabel="Cancel" back={back}>
        <ThemedText>
          Keep Wi-Fi on. Show one device and find it on the other. With Android, use the same
          network.
        </ThemedText>
        <View style={{ flexGrow: 1 }} />
        <Field
          testID="devices.name"
          label="This device’s name"
          value={name}
          onChangeText={setName}
          maxLength={60}
          maxFontSizeMultiplier={MaxTextScale}
          autoCorrect={false}
          returnKeyType="done"
        />
        {!valid && (
          <ThemedText type="footnote" accessibilityRole="alert">
            Use a name with 1–60 characters and no formatting controls.
          </ThemedText>
        )}
        <ThemedText type="footnote" themeColor="textSecondary">
          Showing this device makes its name visible nearby for two minutes.
        </ThemedText>
        <Row
          title="Show this device"
          testID="devices.offer"
          icon="link"
          disabled={!valid}
          onPress={() => nearby.offer(alias)}
        />
        <Row
          title="Find device"
          testID="devices.browse"
          icon="magnifyingglass"
          disabled={!valid}
          onPress={nearby.browse}
        />
      </Page>
    );
  }

  if (state.kind === 'browsing') {
    return (
      <Page title="Find device" backLabel="Cancel" back={back}>
        <ThemedText>
          On your other device, choose My Devices → Link device → Show this device.
        </ThemedText>
        <View style={{ flexGrow: 1 }} />
        <ThemedText accessibilityLiveRegion="polite">
          {state.offers.length
            ? `Choose a device to send your name, ${alias}.`
            : 'Looking for devices…'}
        </ThemedText>
        <DeviceRows devices={state.offers} select={(id) => nearby.request(id, alias)} />
      </Page>
    );
  }

  if (state.kind === 'request' || state.kind === 'verify') {
    const confirmed = state.kind === 'verify' && state.confirmed;
    return (
      <Page
        title="Compare codes"
        backLabel={state.kind === 'request' ? 'Decline' : 'Cancel'}
        back={back}
        action={
          confirmed
            ? undefined
            : {
                label: 'Codes match',
                testID: 'devices.match',
                onPress: nearby.approve,
                truncate: 'never',
              }
        }>
        {state.kind === 'request' && (
          <ThemedText accessibilityLiveRegion="polite">{state.name} wants to link.</ThemedText>
        )}
        <ThemedText>
          Only link devices you own. Your linked devices will connect to each other and can edit all
          your Pulses, including future drafts, original recordings and saved history.
        </ThemedText>
        <View style={{ flexGrow: 1 }} />
        <VerificationCode code={state.code} />
        <ThemedText accessibilityLiveRegion="polite">
          {confirmed
            ? 'Waiting for the other device to confirm…'
            : 'Check all six digits on both devices.'}
        </ThemedText>
      </Page>
    );
  }

  if (state.kind === 'sent') {
    return (
      <Page
        title="Device linked"
        backLabel="Done"
        back={back}
        action={
          state.linkedId
            ? {
                label: 'Browse Pulses',
                testID: 'devices.browseLinked',
                onPress: () => {
                  stop();
                  setPanel({ view: 'browse', id: state.linkedId! });
                },
              }
            : undefined
        }>
        <ThemedText accessibilityLiveRegion="polite">
          You can now open each other’s Pulses.
        </ThemedText>
      </Page>
    );
  }

  if (state.kind === 'error' || state.kind === 'ended' || state.kind === 'declined') {
    return (
      <Page title="Link device" backLabel="Back" back={back}>
        <ThemedText accessibilityRole="alert">
          {state.kind === 'error'
            ? state.message
            : state.kind === 'declined'
              ? 'The other device declined the link.'
              : 'The nearby session ended. Try again on both devices.'}
        </ThemedText>
      </Page>
    );
  }

  return (
    <Page title="Link device" backLabel="Cancel" back={back}>
      <ThemedText accessibilityLiveRegion="polite">
        {state.kind === 'offering'
          ? `On your other device, choose My Devices → Link device → Find device, then tap ${alias}. This name is visible for two minutes.`
          : state.kind === 'requesting'
            ? 'Requesting a link…'
            : state.kind === 'joining'
              ? 'Waiting for the other device…'
              : 'Linking…'}
      </ThemedText>
    </Page>
  );
}

// Keep the choices beside the footer, even when many devices are visible nearby.
function DeviceRows({
  devices,
  select,
}: {
  devices: readonly { id: string; name: string; connected?: boolean; allowBrowse?: boolean }[];
  select: (id: string) => void;
}) {
  const { height, fontScale } = useWindowDimensions();
  const [page, setPage] = useState(0);
  // Use the last row for another device when that would avoid paging altogether.
  const rows = height >= 1000 && fontScale <= 1.1 ? 3 : 2;
  const size = devices.length <= rows ? rows : rows - 1;
  const count = Math.ceil(devices.length / size);
  const current = page < count ? page : 0;
  return (
    <>
      {devices
        .slice(current * size, (current + 1) * size)
        .map(({ id, name, connected, allowBrowse }) => (
          <Row
            key={id}
            testID={connected === undefined ? 'devices.request' : 'devices.linked'}
            title={name}
            detail={
              connected === undefined
                ? 'Request link'
                : (connected ? 'Connected' : 'Offline') +
                  (allowBrowse ? ' · Can browse your Pulses' : '')
            }
            icon={connected ? 'checkmark.circle.fill' : 'link'}
            onPress={() => select(id)}
          />
        ))}
      {count > 1 && (
        <Row
          testID="devices.more"
          title="More devices"
          detail={`Page ${(current + 1).toLocaleString()} of ${count.toLocaleString()}`}
          onPress={() => setPage((current + 1) % count)}
        />
      )}
    </>
  );
}
