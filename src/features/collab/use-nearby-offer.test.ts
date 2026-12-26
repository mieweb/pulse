import { beforeEach, expect, it, jest } from '@jest/globals';
import { requireOptionalNativeModule } from 'expo';

import { makeInvitation, randomId } from './access';
import { deviceLinks, makeDeviceInvitation } from './device-links';
import { sharing } from './sharing';
import { createDeviceOffer, createNearbyOffer } from './use-nearby-offer';

jest.mock('expo', () => {
  const native = {
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    browseNearby: jest.fn(),
    browseDevices: jest.fn(),
    offerDevice: jest.fn(),
    offerNearby: jest.fn(),
    requestNearby: jest.fn(),
    approveNearby: jest.fn(),
    declineNearby: jest.fn(),
    stopNearby: jest.fn(),
  };
  return { requireOptionalNativeModule: () => native };
});
jest.mock('./private-record', () => ({}));
jest.mock('./sharing', () => ({
  sharing: {
    getSnapshot: jest.fn(),
    invite: jest.fn(),
    cancelInvitation: jest.fn(),
    join: jest.fn(),
    cancelJoin: jest.fn(),
  },
}));

const native = requireOptionalNativeModule('PulseNearby') as unknown as {
  addListener: jest.Mock<(name: string, cb: (event: unknown) => void) => { remove: jest.Mock }>;
  offerNearby: jest.Mock<(id: string, name: string) => void>;
  browseNearby: jest.Mock<(id: string) => void>;
  browseDevices: jest.Mock<(id: string) => void>;
  offerDevice: jest.Mock<(id: string, name: string) => void>;
  requestNearby: jest.Mock;
  approveNearby: jest.Mock;
  declineNearby: jest.Mock;
  stopNearby: jest.Mock;
};
const project = randomId();
const request = randomId();
const offer = { id: randomId(), name: 'Alex' };
const code = '012345';
const grant = makeInvitation(Date.now());
const asked = { type: 'request', request, name: 'Bo', code };
const invitation = { type: 'invitation', invitation: grant.code };
let session: ReturnType<typeof createNearbyOffer>;
function host(overrides = {}) {
  jest.mocked(sharing.getSnapshot).mockReturnValue({
    current: { id: project, role: 'owner', hosting: true, left: false, ...overrides },
  } as ReturnType<typeof sharing.getSnapshot>);
}
function emitFor(session: string) {
  const send = native.addListener.mock.calls.at(-1)![1];
  return (event: object) => send({ session, ...event });
}
function announce() {
  session.offer(project, '  Alex ');
  const [id] = native.offerNearby.mock.calls.at(-1)!;
  expect(native.offerNearby).toHaveBeenCalledWith(id, 'Alex');
  return emitFor(id);
}
function browse() {
  session.browse();
  return emitFor(native.browseNearby.mock.calls.at(-1)![0]);
}
beforeEach(() => {
  jest.clearAllMocks();
  host();
  jest.mocked(sharing.invite).mockResolvedValue(grant.code);
  jest.mocked(sharing.join).mockResolvedValue(project);
  session = createNearbyOffer();
});

it('issues exactly one editor invitation after confirmation and only reports sent on receipt', async () => {
  const emit = announce();
  session.approve();
  emit(asked);
  expect(session.getSnapshot()).toEqual({ kind: 'request', name: 'Bo', code });
  expect(sharing.invite).not.toHaveBeenCalled();
  session.approve();
  session.approve();
  await Promise.resolve();
  expect(sharing.invite).toHaveBeenCalledTimes(1);
  expect(sharing.invite).toHaveBeenCalledWith('editor');
  expect(native.approveNearby).toHaveBeenCalledWith(expect.any(String), request, grant.code);
  expect(session.getSnapshot()).toEqual({ kind: 'sending' });
  emit({ type: 'sent' });
  expect(session.getSnapshot()).toEqual({ kind: 'sent' });
  session.stop();
  expect(sharing.cancelInvitation).not.toHaveBeenCalled();
});

it('ignores stale, malformed and declined requests, including events after ending', () => {
  const stale = announce();
  const emit = announce();
  stale(asked);
  emit(invitation);
  expect(session.getSnapshot().kind).toBe('offering');
  emit(asked);
  session.decline();
  expect(native.declineNearby).toHaveBeenCalledWith(expect.any(String), request);
  emit({ type: 'ended' });
  emit(asked);
  session.approve();
  expect(session.getSnapshot().kind).toBe('ended');
  announce()({ ...asked, code: '12345' });
  expect(session.getSnapshot().kind).toBe('error');
  expect(sharing.join).not.toHaveBeenCalled();
  expect(sharing.invite).not.toHaveBeenCalled();
});

it.each([
  { role: 'host' },
  { role: 'editor' },
  { hosting: false },
  { left: true },
  { recovered: true },
  { id: randomId() },
])('rechecks ownership and project immediately before approval %j', (change) => {
  announce()(asked);
  host(change);
  session.approve();
  expect(sharing.invite).not.toHaveBeenCalled();
  expect(session.getSnapshot().kind).toBe('error');
  session.offer(project, 'Alex');
  expect(native.offerNearby).toHaveBeenCalledTimes(1);
});

it('retires an unclaimed invitation on interrupted creation and failed delivery', async () => {
  announce()(asked);
  session.approve();
  session.stop();
  await Promise.resolve();
  expect(native.approveNearby).not.toHaveBeenCalled();
  expect(sharing.cancelInvitation).toHaveBeenCalledWith(project, grant.code);
  const emit = announce();
  emit(asked);
  session.approve();
  await Promise.resolve();
  emit({ type: 'error' });
  expect(sharing.cancelInvitation).toHaveBeenCalledTimes(2);
});

it('requests a visible offer and joins through the normal editor flow after verification', async () => {
  const emit = browse(),
    open = jest.fn();
  emit({ type: 'offers', offers: [{ ...offer, id: 'bad' }, offer] });
  expect(session.getSnapshot()).toEqual({ kind: 'browsing', offers: [offer] });
  session.request(randomId(), 'Bo', open);
  expect(native.requestNearby).not.toHaveBeenCalled();
  session.request(offer.id, ' Bo ', open);
  expect(native.requestNearby).toHaveBeenCalledWith(expect.any(String), offer.id, 'Bo');
  emit(invitation);
  expect(sharing.join).not.toHaveBeenCalled();
  emit({ type: 'verify', code });
  expect(session.getSnapshot()).toEqual({ kind: 'verify', code });
  emit(invitation);
  emit(invitation);
  expect(session.getSnapshot()).toEqual({ kind: 'joining' });
  await Promise.resolve();
  expect(sharing.join).toHaveBeenCalledTimes(1);
  expect(sharing.join).toHaveBeenCalledWith(grant.code, 'Bo', 'editor');
  expect(open).toHaveBeenCalledWith(project);
  expect(sharing.cancelJoin).not.toHaveBeenCalled();
});

it('does not open a cancelled join or accept an expired offer or an invalid credential', async () => {
  const open = jest.fn();
  const attempt = () => {
    const emit = browse();
    emit({ type: 'offers', offers: [offer] });
    session.request(offer.id, 'Bo', open);
    emit({ type: 'verify', code });
    return emit;
  };
  const expired = attempt();
  expired({ type: 'ended' });
  expired(invitation);
  attempt()({ ...invitation, invitation: 'bad' });
  expect(session.getSnapshot().kind).toBe('error');
  expect(sharing.join).not.toHaveBeenCalled();
  attempt()(invitation);
  session.stop();
  await Promise.resolve();
  expect(sharing.cancelJoin).toHaveBeenCalledWith(grant.channel);
  expect(open).not.toHaveBeenCalled();
});

it('supports Unicode names but rejects hidden direction controls before going on the network', () => {
  session.offer(project, 'Sam\u202e');
  expect(native.offerNearby).not.toHaveBeenCalled();
  expect(session.getSnapshot()).toMatchObject({
    kind: 'error',
    message: expect.stringContaining('name'),
  });
  session.offer(project, 'سارة');
  expect(native.offerNearby).toHaveBeenCalledWith(expect.any(String), 'سارة');
  const emit = browse();
  emit({ type: 'offers', offers: [offer] });
  session.request(offer.id, 'Pat\u2066', jest.fn());
  expect(native.requestNearby).not.toHaveBeenCalled();
});

function findDevice() {
  const finder = createDeviceOffer();
  finder.browse();
  const emit = emitFor(native.browseDevices.mock.calls.at(-1)![0]);
  emit({ type: 'offers', offers: [offer] });
  finder.request(offer.id, 'My tablet');
  emit({ type: 'verify', code });
  return { finder, emit };
}

it.each([true, false])(
  'requires confirmation on the finder too (finder first: %s)',
  async (first) => {
    const link = jest.spyOn(deviceLinks, 'link').mockResolvedValue(offer.id);
    const { finder, emit } = findDevice();
    const invitation = makeDeviceInvitation();
    const receive = () => emit({ type: 'invitation', invitation });
    if (first) finder.approve();
    else receive();
    expect(link).not.toHaveBeenCalled();
    expect(finder.getSnapshot()).toMatchObject({ kind: 'verify', code });
    expect(JSON.stringify(finder.getSnapshot())).not.toContain(invitation);
    if (first) receive();
    else finder.approve();
    finder.approve();
    receive();
    expect(link).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledWith(invitation, offer.name, false);
    await Promise.resolve();
    expect(finder.getSnapshot()).toEqual({ kind: 'sent', linkedId: offer.id });
    expect(sharing.join).not.toHaveBeenCalled();
    link.mockRestore();
  },
);

it('does not treat a project invitation as a personal link or reuse an abandoned session', () => {
  const link = jest.spyOn(deviceLinks, 'link').mockResolvedValue(offer.id);
  const { finder, emit } = findDevice();
  finder.approve();
  emit(invitation);
  expect(finder.getSnapshot().kind).toBe('error');
  const next = findDevice();
  next.emit({ type: 'invitation', invitation: makeDeviceInvitation() });
  next.finder.stop();
  next.finder.approve();
  expect(link).not.toHaveBeenCalled();
  expect(sharing.join).not.toHaveBeenCalled();
  link.mockRestore();
});

it('issues a separate credential only after a match and waits for the linked peer', async () => {
  const link = jest.spyOn(deviceLinks, 'link').mockResolvedValue(offer.id);
  const cancel = jest.spyOn(deviceLinks, 'cancelLink');
  const shown = createDeviceOffer();
  shown.offer(' Phone ');
  const emit = emitFor(native.offerDevice.mock.calls.at(-1)![0]);
  emit(asked);
  expect(native.approveNearby).not.toHaveBeenCalled();
  shown.approve();
  const code = native.approveNearby.mock.calls.at(-1)![2];
  expect(code).toMatch(/^pulsecam:\/\/device#1\./);
  expect(link).not.toHaveBeenCalled();
  emit({ type: 'sent' });
  expect(shown.getSnapshot().kind).toBe('joining');
  expect(link).toHaveBeenCalledWith(code, asked.name, true);
  shown.stop();
  expect(cancel).toHaveBeenCalledWith(code);
  await Promise.resolve();
  expect(shown.getSnapshot().kind).toBe('idle');
  expect(sharing.invite).not.toHaveBeenCalled();
  expect(sharing.cancelInvitation).not.toHaveBeenCalled();
  link.mockRestore();
  cancel.mockRestore();
});
