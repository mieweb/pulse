import { identifier, randomId, validOfferName } from '../../src/features/collab/access';
import { deviceLinks as links, makeDeviceInvitation } from '../../src/features/collab/device-links';
import { MacDisplayHost } from '../../src/features/collab/mac-display';
import { channelInterface, events, send } from './transport.mjs';

const failure =
  'Couldn’t link these devices. Check Local Network access and Wi-Fi, then try again.';

export function startDevices(output) {
  const display = new MacDisplayHost(links, (frame) => {
    const deviceRemote =
      frame.op === 'open' ? { ...frame, interface: channelInterface(frame.link) } : frame;
    output({ deviceRemote });
  });
  let offer;
  let stopped = false;

  function publish(error) {
    const snapshot = links.getSnapshot();
    // Whitelist the offer fields. Keep its session and invitation out of SwiftUI.
    const request = offer?.phase === 'request' ? offer.request : undefined;
    output({
      deviceState: {
        devices: snapshot.devices.map((peer) => ({
          ...peer,
          allowRemote: peer.allowRemote !== false,
        })),
        phase: offer?.phase ?? 'idle',
        ...request,
        error: error ?? snapshot.error,
      },
    });
  }

  function finish(error) {
    const previous = offer;
    offer = undefined;
    if (previous) {
      if (previous.phase === 'request')
        send({ op: 'declineNearby', channel: previous.session, request: previous.request.request });
      else send({ op: 'stopNearby', channel: previous.session });
      if (previous.invitation) links.cancelLink(previous.invitation);
    }
    publish(error);
  }

  function receive(event) {
    const current = offer;
    if (!current || current.session !== event.session) return;
    switch (event.type) {
      case 'request': {
        const { request, name, code } = event;
        if (
          current.phase !== 'offering' ||
          !identifier.safeParse(request).success ||
          !validOfferName(name) ||
          !/^\d{6}$/.test(code)
        )
          return finish(failure);
        current.phase = 'request';
        current.request = { request, name, code };
        publish();
        break;
      }
      case 'sent':
        // NearbyOffers delivers the credential privately. The shared receipt
        // handshake still has to complete before the remote can be used.
        if (!current.invitation || current.phase !== 'linking') return;
        links.link(current.invitation, current.request.name, true).then(
          () => {
            if (offer === current) finish();
          },
          (error) => {
            if (offer === current) finish(error.message);
          },
        );
        break;
      case 'ended':
        finish();
        break;
      case 'error':
        finish(failure);
        break;
    }
  }

  events.on('offer', receive);
  const unsubscribe = links.subscribe(() => publish());
  links.start();
  return {
    command(message) {
      if (stopped) return false;
      try {
        switch (message.op) {
          case 'showDevice': {
            if (offer) break;
            if (!validOfferName(message.name)) {
              publish('Enter a device name with 1–60 characters and no formatting controls.');
              break;
            }
            if (links.getSnapshot().error) links.start();
            if (links.getSnapshot().error) break;
            offer = { session: randomId(), phase: 'offering' };
            send({ op: 'offerDevice', channel: offer.session, name: message.name });
            publish();
            break;
          }
          case 'confirmDevice':
            if (offer?.phase !== 'request' || message.request !== offer.request.request) break;
            offer.phase = 'linking';
            offer.invitation = makeDeviceInvitation();
            send({
              op: 'approveNearby',
              channel: offer.session,
              request: message.request,
              invitation: offer.invitation,
            });
            publish();
            break;
          case 'cancelDevice':
            finish();
            break;
          case 'unlinkDevice':
            links.unlink(message.id);
            break;
          case 'setDeviceRemote':
            if (typeof message.enabled !== 'boolean') throw new Error();
            links.setRemoteAccess(message.id, message.enabled);
            break;
          case 'deviceRemoteReply':
            display.reply(message);
            break;
          default:
            return false;
        }
      } catch {
        publish('Couldn’t save this device change. Try again.');
      }
      return true;
    },
    stop(error) {
      if (stopped) return;
      stopped = true;
      events.off('offer', receive);
      unsubscribe();
      display.stop();
      offer = undefined;
      links.setActive(false);
      if (error) publish(error);
    },
  };
}
