/** Google assigns the public client ID. iOS registers its reverse as the callback scheme. */
export function googleIOSConfig(clientId: string | undefined) {
  const match = clientId?.match(/^(\d+(?:-[a-z0-9]+)?)\.apps\.googleusercontent\.com$/);
  if (!clientId || !match || match[0] !== clientId) return null;
  const scheme = `com.googleusercontent.apps.${match[1]}`;
  return { clientId, scheme, redirectUri: `${scheme}:/oauthredirect` };
}
