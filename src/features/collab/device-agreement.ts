export type DeviceAgreement = {
  publicKey(privateKey: string): string;
  pair(
    privateKey: string,
    localId: string,
    remotePublic: string,
    remoteId: string,
  ): { channel: string; secret: string };
};

// Only the native mobile transports support automatic introductions.
export const deviceAgreement: DeviceAgreement | undefined = undefined;
