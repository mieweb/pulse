import { beforeEach, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';

import { PublishReservationError, type redeemVaultPairing } from '../core/publish-reservation';
import type { saveVaultPairing } from '@/db/vault-pairings';
import { UploadDeepLinkProvider, type usePairingSheet } from './upload-deep-link-provider';

const mockRedeem = jest.fn<typeof redeemVaultPairing>();
const mockSave = jest.fn<typeof saveVaultPairing>();
const mockTrusted = jest.fn(async () => true);
const mockToast = jest.fn();
const mockPush = jest.fn();
const mockDeferred = jest.fn<() => Promise<{ kind: 'pasteboard' } | null>>();
let mockInitialUrl: string | null;
let mockListener: (event: { url: string }) => void;
jest.mock('expo-linking', () => ({
  addEventListener: (_type: string, listener: typeof mockListener) => {
    mockListener = listener;
    return { remove() {} };
  },
  getInitialURL: async () => mockInitialUrl,
}));
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockPush(...args), canGoBack: () => true, back() {} },
  useRootNavigationState: () => ({ key: 'ready' }),
}));
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
jest.mock('@/db/vault-pairings', () => ({
  cleanVaultPairings: async () => {},
  vaultPairingReceipt: async () => 'a'.repeat(64),
  wasLastVaultPairing: () => true,
  saveVaultPairing: (...args: Parameters<typeof saveVaultPairing>) => mockSave(...args),
}));
jest.mock('@/features/upload/core/publish-reservation', () => ({
  PublishReservationError: class extends Error {},
  redeemVaultPairing: (...args: Parameters<typeof redeemVaultPairing>) => mockRedeem(...args),
}));
jest.mock('./trusted-servers', () => ({ isTrustedServer: () => mockTrusted() }));
jest.mock('./link-host', () => ({ LINK_HOST: 'links.example' }));
jest.mock('./deferred-pairing', () => ({ checkDeferredPairing: () => mockDeferred() }));
jest.mock('@/features/toast/toast-provider', () => ({
  useToast: () => ({ showToast: mockToast }),
}));
jest.mock('@/db/destinations', () => ({}));
jest.mock('@/db/drafts', () => ({}));
jest.mock('@/db/settings', () => ({}));
jest.mock('@/features/editor/draft-writes', () => ({}));
jest.mock('@/features/recorder/link-place', () => ({}));
jest.mock('@/features/recorder/recorder-presence', () => ({}));
jest.mock('./use-destinations', () => ({}));

// Exercise the provider's actual native-link listener and the callbacks the sheet receives.
let mockSlots: unknown[];
let mockCursor: number;
const mockState = (initial: unknown) => {
  const i = mockCursor++;
  if (!(i in mockSlots)) mockSlots[i] = typeof initial === 'function' ? initial() : initial;
  return [
    mockSlots[i],
    (value: unknown) => {
      mockSlots[i] = value;
    },
  ];
};
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useState: (initial: unknown) => mockState(initial),
  useRef: (current: unknown) => mockState({ current })[0],
  useEffect: (effect: () => unknown) => effect(),
  useCallback: (fn: unknown) => fn,
  useMemo: (make: () => unknown) => make(),
  useReducer: () => [0, () => {}],
}));
const render = (): ReturnType<typeof usePairingSheet> => {
  mockCursor = 0;
  return UploadDeepLinkProvider({ children: null }).props.value;
};
const yieldEvents = () => new Promise<void>((resolve) => setImmediate(resolve));
const code = 'a'.repeat(43);
const url = (server: string, value = code) =>
  'pulsecam://?' + new URLSearchParams({ v: '1', server, pairingCode: value });
const server = 'https://vault.example/tenant';
const other = 'https://vault.example/another';
const grant = { server, token: 'opaque-token', expiresAt: 2_000_000_000 };

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(globalThis, { __DEV__: false });
  mockSlots = [];
  mockInitialUrl = null;
  Object.assign(Platform, { OS: 'ios' });
  mockDeferred.mockResolvedValue(null);
  mockRedeem.mockResolvedValue(grant);
  mockSave.mockResolvedValue({ id: 'local', server, expiresAt: grant.expiresAt });
  render();
});

it('requires a separate confirmation even for a trusted Vault, and deduplicates native/HTTPS delivery and double-taps', async () => {
  mockListener({ url: url(server) });
  const current = render();
  const shown = current.request!;
  expect(shown).toMatchObject({ kind: 'enroll', host: 'vault.example', link: { server } });
  const web = 'https://links.example/pulse/open#' + url(server).split('?')[1];
  mockListener({ url: web });
  expect(render().request).toBe(shown);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/pair', params: { nativeReturn: '1' } });
  expect(mockTrusted).not.toHaveBeenCalled();
  expect(mockRedeem).not.toHaveBeenCalled();
  current.enroll(shown);
  current.enroll(shown);
  await yieldEvents();
  expect(mockRedeem).toHaveBeenCalledTimes(1);
  expect(mockSave).toHaveBeenCalledWith(grant, expect.any(AbortSignal), undefined);
  expect(render().request).toBeNull();
  expect(JSON.stringify([mockPush.mock.calls, mockToast.mock.calls])).not.toContain(code);
});

it('cannot accept an old confirmation and stops a pending exchange if another link supersedes it', async () => {
  mockListener({ url: url(server) });
  const first = render();
  let reply!: (value: typeof grant) => void;
  mockRedeem.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  first.enroll(first.request!);
  mockListener({ url: url(other, 'b'.repeat(43)) });
  expect(mockRedeem.mock.calls[0][2]?.aborted).toBe(true);
  first.enroll(first.request!);
  expect(first.cancel(first.request!)).toBe(false);
  reply(grant);
  await yieldEvents();
  expect(mockRedeem).toHaveBeenCalledTimes(1);
  expect(mockSave).not.toHaveBeenCalled();
  expect(render().request).toMatchObject({ link: { server: other } });
});

it('keeps pasted enrollment as an unanswered consent request, and allows cancel then reopen', async () => {
  // A fresh provider receives the first-install paste option.
  await yieldEvents();
  mockSlots = [];
  mockDeferred.mockResolvedValue({ kind: 'pasteboard' });
  render();
  await yieldEvents();
  const paste = render();
  expect(paste.request?.kind).toBe('paste');
  expect(paste.pairPasted(paste.request!, url(server))).toBe(false);
  const waiting = render();
  expect(waiting.request?.kind).toBe('enroll');
  expect(waiting.cancel(waiting.request!)).toBe(true);
  expect(render().request).toBeNull();
  mockListener({ url: url(server) });
  expect(render().request?.kind).toBe('enroll');
  expect(mockRedeem).not.toHaveBeenCalled();
});

it('drops an Android relaunch that replays the last redeemed enrollment', async () => {
  await yieldEvents();
  mockSlots = [];
  Object.assign(Platform, { OS: 'android' });
  mockInitialUrl = url(server);
  render();
  await yieldEvents();
  expect(render().request).toBeNull();
  expect(mockRedeem).not.toHaveBeenCalled();
});

it('reports a sanitized capability failure while keeping unexpected native error text private', async () => {
  const message = 'This Vault cannot create a playback link. Choose another Vault.';
  for (const [failure, expected] of [
    [new PublishReservationError(message), message],
    [
      new Error('Unexpected native error ' + code),
      'Get a new pairing link from this Vault and try again.',
    ],
  ] as const) {
    mockListener({ url: url(server) });
    const sheet = render();
    mockRedeem.mockRejectedValueOnce(failure);
    sheet.enroll(sheet.request!);
    await yieldEvents();
    expect(mockToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'error', message: expected }),
    );
    expect(JSON.stringify(mockToast.mock.calls)).not.toContain(code);
  }
});
