import { expect, it } from '@jest/globals';

import { pairingLinkParams } from '@/features/upload/pairing/deep-link';
import {
  consumeInvite,
  getDesktopInvite,
  isDesktopLink,
  parseDesktopInvite,
  receiveDesktopLink,
} from './invitation';

const pin = 'a'.repeat(64);
const secret = 'b'.repeat(48);
const qr = (ip: string) => `pulsecam://desktop?host=${ip}&port=55000&pin=${pin}&invite=${secret}`;

it.each(['192.168.10.7', '10.4.1.2', '172.31.255.10'])(
  'accepts a pinned LAN invite for %s',
  (host) => {
    expect(parseDesktopInvite(qr(host))).toEqual({ host, port: 55000, pin, invite: secret });
    expect(pairingLinkParams(qr(host), 'mieweb.github.io')).toBe(null);
  },
);

it.each([
  '127.0.0.1',
  '::1',
  '0.0.0.0',
  '192.168.0.256',
  '172.32.0.1',
  '169.254.0.1',
  '10.1.2.003',
  '192.168.1.1.evil.example',
])('rejects invalid or non-LAN host %s', (host) => {
  expect(parseDesktopInvite(qr(host))).toBe(null);
});

it('preserves existing upload links and never keeps a previous valid invite after a bad scan', () => {
  expect(isDesktopLink('pulsecam://?server=x')).toBe(false);
  expect(pairingLinkParams('pulsecam://?server=x', 'mieweb.github.io')).toBe('server=x');
  receiveDesktopLink(qr('10.0.0.23'));
  expect(getDesktopInvite()?.port).toBe(55000);
  receiveDesktopLink(qr('10.0.0.23').replace('55000', '65536'));
  expect(getDesktopInvite()).toBeNull();
});

it('drops an abandoned invitation without clearing a newer code', () => {
  receiveDesktopLink(qr('10.0.0.23'));
  const old = getDesktopInvite()!;
  receiveDesktopLink(qr('10.0.0.24'));
  consumeInvite(old);
  expect(getDesktopInvite()?.host).toBe('10.0.0.24');
  consumeInvite(getDesktopInvite()!);
  expect(getDesktopInvite()).toBeNull();
});
