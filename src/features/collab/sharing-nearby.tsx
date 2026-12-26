import { View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { validOfferName } from './access';
import { Field, Page, Row } from './sharing-controls';
import type { useNearbyOffer } from './use-nearby-offer';

type Nearby = ReturnType<typeof useNearbyOffer>;

// A project first shared by an older version may start with just the cut at that time.
export const editorAccessNotice =
  'Editors can keep copies of original recordings and text. The project can include earlier edits and deleted or trimmed footage.';

export function OfferName({ name, setName }: { name: string; setName: (value: string) => void }) {
  return (
    <>
      <Field
        testID="sharing.offerName"
        label="Name visible nearby"
        value={name}
        onChangeText={setName}
        maxLength={60}
        autoCapitalize="words"
        returnKeyType="done"
      />
      <ThemedText type="footnote" themeColor="textSecondary">
        Tap Offer nearby to show this name to anyone nearby or on this network for two minutes. Your
        project title stays private.
      </ThemedText>
      {!validOfferName(name.trim()) && (
        <ThemedText type="footnote" accessibilityRole="alert">
          Use a name with 1–60 characters and no formatting controls.
        </ThemedText>
      )}
    </>
  );
}

export function VerificationCode({ code }: { code: string }) {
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
  nearby,
  name,
  onRetry,
  onDone,
}: {
  nearby: Nearby;
  name: string;
  onRetry: () => void;
  onDone: () => void;
}) {
  const { state, approve, decline, stop } = nearby;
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
        <ThemedText>Tapping Codes match gives them editing access. {editorAccessNotice}</ThemedText>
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
      <Page title="Offer nearby" backLabel="Stop offering" back={stop}>
        <ThemedText type="headline" accessibilityLiveRegion="polite">
          {state.kind === 'sending' ? 'Sending your response…' : 'Waiting for a request…'}
        </ThemedText>
        {state.kind === 'offering' && (
          <ThemedText>
            Ask the editor to tap + → Collaborate and choose {name.trim()}. Keep Wi-Fi on and this
            screen open. The offer lasts two minutes.
          </ThemedText>
        )}
      </Page>
    );
  }
  return (
    <Page
      title="Offer nearby"
      backLabel="Cancel"
      back={stop}
      error={state.kind === 'error' ? state.message : undefined}
      action={{ label: 'Offer nearby', onPress: onRetry }}>
      <ThemedText accessibilityLiveRegion="polite">
        The offer ended. You can offer again as {name.trim()} for two minutes.
      </ThemedText>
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
  if (state.kind !== 'browsing' || !state.offers.length) return 'Looking for nearby offers…';
  return disabled
    ? 'Enter your name to request access.'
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
