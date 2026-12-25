import { router } from 'expo-router';
import { Platform, Share } from 'react-native';

import { parseAllowedUrl } from './allowed-url';
import { LINK_HOST } from './link-host';
import { preparePlayback, sharedPlaybackUrl } from './watch-link';

/** Watch the stored, read-only Vault URL directly, even when the Vault is local. */
export async function watchUpload(url: string): Promise<void> {
  const parsed = parseAllowedUrl(url);
  const valid =
    parsed && !parsed.username && !parsed.password && /\/artifacts\/[^/]+$/.test(parsed.pathname);
  const request = preparePlayback(valid ? url : null);
  router.navigate({ pathname: '/watch', params: { request } });
}

/**
 * Offers an upload's link in the system share sheet, which has Copy alongside Messages, AirDrop
 * and the rest. iOS takes the link as a URL; Android only shares text, so it gets the link as text.
 */
export async function shareUploadLink(url: string, title?: string): Promise<void> {
  url = await sharedPlaybackUrl(url, LINK_HOST);
  await Share.share(Platform.OS === 'ios' ? { url } : { message: url, title }, {
    dialogTitle: title,
    subject: title,
  });
}
