import { useState } from 'react';
import { View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { validOfferName } from './access';
import { Field, Page, Row, type Session } from './sharing-controls';
import { nearbyOffersAvailable, useNearbyOffer } from './use-nearby-offer';

type Nearby = ReturnType<typeof useNearbyOffer>;

export function OfferNearbyRow({ disabled, onPress }: { disabled: boolean; onPress: () => void }) {
  if (!nearbyOffersAvailable) return null;
  return (
    <Row
      testID="sharing.offerNearby"
      title="Offer nearby"
      detail="Invite an editor on the same Wi-Fi."
      icon="person.2"
      disabled={disabled}
      onPress={onPress}
    />
  );
}

function VerificationCode({ code }: { code: string }) {
  return (
    <ThemedText
      testID="sharing.verificationCode"
      type="largeTitle"
      accessibilityLabel={`Comparison code ${code.split('').join(' ')}`}
      accessibilityLiveRegion="polite"
      style={{ fontVariant: ['tabular-nums'], writingDirection: 'ltr' }}>
      {code}
    </ThemedText>
  );
}

export function OfferNearby({
  session,
  onBack,
  onDone,
}: {
  session: Session;
  onBack: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(session.owner);
  const { state, offer, approve, decline, stop } = useNearbyOffer();
  const cancel = () => {
    stop();
    onBack();
  };
  if (state.kind === 'request') {
    return (
      <Page
        title="Compare codes"
        backLabel="Decline"
        back={decline}
        action={{ label: 'Codes match', onPress: approve, truncate: 'never' }}>
        <ThemedText accessibilityLiveRegion="polite">
          {state.name} wants to edit this Pulse.
        </ThemedText>
        <ThemedText>
          Check all six digits on their device. Anyone can choose this name. If the codes differ,
          decline.
        </ThemedText>
        <View style={{ flexGrow: 1 }} />
        <VerificationCode code={state.code} />
        <ThemedText>
          Tapping Codes match lets them edit and keep the original recordings, including trimmed
          footage.
        </ThemedText>
      </Page>
    );
  }
  if (state.kind === 'sent') {
    return (
      <Page title="Invitation sent" backLabel="Done" back={onDone}>
        <ThemedText accessibilityLiveRegion="polite">
          Keep Pulse open while the editor joins. You can revoke access in Sharing.
        </ThemedText>
      </Page>
    );
  }
  if (state.kind === 'offering' || state.kind === 'sending') {
    return (
      <Page title="Offer nearby" backLabel="Stop offering" back={cancel}>
        <ThemedText type="headline" accessibilityLiveRegion="polite">
          {state.kind === 'sending' ? 'Sending your response…' : 'Waiting for a request…'}
        </ThemedText>
        {state.kind === 'offering' && (
          <ThemedText>
            Ask the editor to tap + → Collaborate on the same Wi-Fi and choose {name.trim()}. Keep
            this screen open. The offer lasts two minutes.
          </ThemedText>
        )}
      </Page>
    );
  }
  return (
    <Page
      title="Offer nearby"
      backLabel="Cancel"
      back={cancel}
      error={
        name.trim() && !validOfferName(name.trim())
          ? 'Remove formatting controls from the name.'
          : state.kind === 'error'
            ? state.message
            : undefined
      }
      action={{
        label: 'Announce',
        disabled: !validOfferName(name.trim()),
        onPress: () => offer(session.id, name.trim()),
      }}>
      <ThemedText>
        Nearby devices and anyone on this network can see this name for up to two minutes. Your
        project title stays private.
      </ThemedText>
      <ThemedText>Compare codes in person before you approve an editor.</ThemedText>
      <View style={{ flexGrow: 1 }} />
      {state.kind === 'ended' && (
        <ThemedText accessibilityLiveRegion="polite">
          The offer ended. You can announce again.
        </ThemedText>
      )}
      <Field
        testID="sharing.offerName"
        label="Name visible nearby"
        value={name}
        onChangeText={setName}
        maxLength={60}
        autoCapitalize="words"
        returnKeyType="done"
      />
    </Page>
  );
}

export function NearbyRequest({
  state,
  onCancel,
}: {
  state: Nearby['state'];
  onCancel: () => void;
}) {
  return (
    <Page
      title={state.kind === 'verify' ? 'Compare codes' : 'Join a Pulse'}
      backLabel="Cancel"
      back={onCancel}>
      {state.kind === 'verify' ? (
        <>
          <ThemedText>Show these six digits to the owner. Cancel if the codes differ.</ThemedText>
          <VerificationCode code={state.code} />
          <ThemedText accessibilityLiveRegion="polite">
            Waiting for approval. You’ll join when the owner confirms the match.
          </ThemedText>
        </>
      ) : (
        <ThemedText accessibilityLiveRegion="polite">
          {state.kind === 'joining' ? 'Connecting to the host…' : 'Requesting access…'}
        </ThemedText>
      )}
    </Page>
  );
}

function offerStatus(state: Nearby['state'], disabled: boolean) {
  if (state.kind === 'error') return state.message;
  if (state.kind === 'declined') return 'The owner declined your request.';
  if (state.kind === 'ended') return 'The nearby session ended.';
  if (state.kind !== 'browsing' || !state.offers.length) return 'Looking for offers on this Wi-Fi…';
  return disabled
    ? 'Enter your name below to request access.'
    : 'Tap an offer to send your name and ask to edit.';
}

export function NearbyOffers({
  nearby,
  start,
  pageSize,
  disabled,
  onRequest,
}: {
  nearby: Nearby;
  start: number;
  pageSize: number;
  disabled: boolean;
  onRequest: (id: string) => void;
}) {
  const { state } = nearby;
  const offers = state.kind === 'browsing' ? state.offers : [];
  const retry = state.kind === 'ended' || state.kind === 'error' || state.kind === 'declined';
  return (
    <>
      <ThemedText type="headline" accessibilityRole="header">
        Nearby offers{offers.length > pageSize ? ` (${offers.length.toLocaleString()})` : ''}
      </ThemedText>
      <ThemedText type="subheadline" themeColor="textSecondary" accessibilityLiveRegion="polite">
        {offerStatus(state, disabled)}
      </ThemedText>
      {offers.slice(start, start + pageSize).map(({ id, name }) => (
        <Row
          key={id}
          testID="sharing.offer"
          title={name}
          detail="Request access"
          icon="person.2"
          disabled={disabled}
          onPress={() => onRequest(id)}
        />
      ))}
      {retry && (
        <Row
          testID="sharing.browseAgain"
          title="Search again"
          icon="arrow.clockwise"
          onPress={nearby.browse}
        />
      )}
    </>
  );
}
