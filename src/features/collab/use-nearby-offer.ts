import { type NativeModule, requireOptionalNativeModule } from 'expo';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { identifier, parseInvitation, randomId, validOfferName } from './access';
import { sharing } from './sharing';

type Offer = { id: string; name: string };
type Event = { session: string } & (
  | { type: 'offers'; offers: Offer[] }
  | { type: 'request'; request: string; code: string; name: string }
  | { type: 'verify'; code: string }
  | { type: 'invitation'; invitation: string }
  | { type: 'sent' | 'declined' | 'ended' | 'error' }
);

declare class NativeOffers extends NativeModule<{ onNearbyOffer(event: Event): void }> {
  offerNearby(session: string, name: string): void;
  browseNearby(session: string): void;
  requestNearby(session: string, offer: string, name: string): void;
  approveNearby(session: string, request: string, invitation: string): void;
  declineNearby(session: string, request: string): void;
  stopNearby(session: string): void;
}

const native = requireOptionalNativeModule<NativeOffers>('PulseNearby');
export const nearbyOffersAvailable = typeof native?.browseNearby === 'function';

type State =
  | { kind: 'idle' | 'offering' | 'sending' | 'sent' | 'declined' | 'ended' }
  | { kind: 'requesting' | 'joining' }
  | { kind: 'browsing'; offers: readonly Offer[] }
  | { kind: 'request'; name: string; code: string }
  | { kind: 'verify'; code: string }
  | { kind: 'error'; message: string };

type Owner = { project: string; request?: string; invitation?: string };
type Guest = { pending?: string; name: string; onJoined: (projectId: string) => void };
const invalidName: State = {
  kind: 'error',
  message: 'Use a name with 1–60 characters and no formatting controls.',
};
const failure: State = {
  kind: 'error',
  message: 'Couldn’t connect nearby. Check Local Network access and Wi-Fi, then try again.',
};

function canOffer(project: string) {
  const current = sharing.getSnapshot().current;
  return (
    current?.id === project &&
    current.role === 'owner' &&
    current.hosting &&
    !current.left &&
    !current.recovered
  );
}

// One screen owns one short-lived offer or search. The private invitation never
// enters React state, navigation params, the clipboard or a Bonjour record.
export function createNearbyOffer() {
  const listeners = new Set<() => void>();
  let state: State = { kind: 'idle' };
  let session: string | undefined;
  let subscription: { remove(): void } | undefined;
  let owner: Owner | undefined;
  let guest: Guest | undefined;
  function publish(next: State) {
    state = next;
    listeners.forEach((listener) => listener());
  }
  function finish(next: State) {
    const id = session;
    session = undefined;
    subscription?.remove();
    subscription = undefined;
    if (id) native?.stopNearby(id);
    if (owner?.invitation && next.kind !== 'sent')
      sharing.cancelInvitation(owner.project, owner.invitation);
    if (state.kind === 'joining' && guest?.pending) sharing.cancelJoin(guest.pending);
    owner = guest = undefined;
    publish(next);
  }
  function stop() {
    finish({ kind: 'idle' });
  }
  async function join(id: string, invitation: string, editor: Guest) {
    subscription?.remove();
    subscription = undefined;
    publish({ kind: 'joining' });
    try {
      editor.pending = parseInvitation(invitation, Date.now()).channel;
      const project = await sharing.join(invitation, editor.name, 'editor');
      if (session !== id) return;
      if (!project) return finish(failure);
      editor.pending = undefined;
      stop();
      editor.onJoined(project);
    } catch (error) {
      if (session === id)
        finish(error instanceof Error ? { kind: 'error', message: error.message } : failure);
    }
  }
  function receive(event: Event) {
    if (!session || session !== event.session) return;
    switch (event.type) {
      case 'offers':
        if (state.kind === 'browsing') {
          const offers = event.offers.filter(
            ({ id, name }) => identifier.safeParse(id).success && validOfferName(name),
          );
          publish({
            kind: 'browsing',
            offers: offers.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
          });
        }
        break;
      case 'request':
        if (!owner || state.kind !== 'offering') return;
        if (
          !canOffer(owner.project) ||
          !identifier.safeParse(event.request).success ||
          !validOfferName(event.name) ||
          !/^\d{6}$/.test(event.code)
        )
          return finish(failure);
        owner.request = event.request;
        publish({ kind: 'request', code: event.code, name: event.name });
        break;
      case 'verify':
        if (!guest || state.kind !== 'requesting') return;
        if (!/^\d{6}$/.test(event.code)) return finish(failure);
        publish({ kind: 'verify', code: event.code });
        break;
      case 'invitation':
        if (guest && state.kind === 'verify') void join(session, event.invitation, guest);
        break;
      case 'sent':
        if (owner?.invitation && state.kind === 'sending') finish({ kind: 'sent' });
        break;
      case 'declined':
        if (guest) finish({ kind: 'declined' });
        break;
      case 'ended':
        finish({ kind: 'ended' });
        break;
      case 'error':
        finish(failure);
    }
  }
  function begin(project?: string, name?: string) {
    stop();
    if (!native || !nearbyOffersAvailable) return finish(failure);
    session = randomId();
    subscription = native.addListener('onNearbyOffer', receive);
    try {
      if (project !== undefined) {
        if (!canOffer(project)) return finish(failure);
        const alias = name?.trim() ?? '';
        if (!validOfferName(alias)) return finish(invalidName);
        owner = { project };
        publish({ kind: 'offering' });
        native.offerNearby(session, alias);
      } else {
        publish({ kind: 'browsing', offers: [] });
        native.browseNearby(session);
      }
    } catch {
      finish(failure);
    }
  }
  function request(offer: string, name: string, onJoined: Guest['onJoined']) {
    if (!session || state.kind !== 'browsing' || !state.offers.some(({ id }) => id === offer))
      return;
    try {
      if (!validOfferName(name.trim())) return finish(invalidName);
      guest = { name: name.trim(), onJoined };
      publish({ kind: 'requesting' });
      native?.requestNearby(session, offer, guest.name);
    } catch {
      finish(failure);
    }
  }
  async function respond(approve: boolean) {
    if (!session || !owner?.request || state.kind !== 'request') return;
    const id = session;
    const { project, request } = owner;
    publish({ kind: 'sending' });
    try {
      if (!approve) return native?.declineNearby(id, request);
      if (!canOffer(project)) return finish(failure);
      const invitation = await sharing.invite('editor');
      if (session !== id || !owner) return sharing.cancelInvitation(project, invitation);
      owner.invitation = invitation;
      if (!canOffer(project)) return finish(failure);
      native?.approveNearby(id, request, invitation);
    } catch {
      if (session === id) finish(failure);
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    offer: (project: string, name: string) => begin(project, name),
    browse: () => begin(),
    request,
    approve: (): void => void respond(true),
    decline: (): void => void respond(false),
    stop,
  };
}

export function useNearbyOffer() {
  const [session] = useState(createNearbyOffer);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  useEffect(() => session.stop, [session]);
  return { ...session, available: nearbyOffersAvailable, state };
}
