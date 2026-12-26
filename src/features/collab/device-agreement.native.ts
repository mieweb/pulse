import { requireOptionalNativeModule } from 'expo';

import type { DeviceAgreement } from './device-agreement';

export type { DeviceAgreement } from './device-agreement';

const native = requireOptionalNativeModule<{
  devicePublicKey: DeviceAgreement['publicKey'];
  devicePair: DeviceAgreement['pair'];
}>('PulseNearby');

export const deviceAgreement: DeviceAgreement | undefined =
  typeof native?.devicePublicKey === 'function' && typeof native.devicePair === 'function'
    ? {
        publicKey: (privateKey) => native.devicePublicKey(privateKey),
        pair: (privateKey, localId, remotePublic, remoteId) =>
          native.devicePair(privateKey, localId, remotePublic, remoteId),
      }
    : undefined;
