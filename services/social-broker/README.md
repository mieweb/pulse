# Instagram connection service

This Node 24 module mounts inside a product-owned HTTPS service that already authenticates users in a browser. Pulse signs in through that service in the iOS system browser, then connects an Instagram professional account through Meta Unified Login. Each phone can select one or more accounts that Meta granted access to. The mobile session expires at host session expiry or after eight hours, whichever comes first.

## Mounting the handler

Supply a stable HTTPS base path, the host's browser sign-in middleware, a private SQLite file and a 32-byte encryption key from the service's secret store. Use separate values for development and production. All requests under the base path belong to this handler. This example uses the host's existing identity and session functions.

```js
import { createSocialBroker } from './broker.mjs';
import { createMetaProvider } from './meta.mjs';

const baseUrl = process.env.PULSE_SOCIAL_BROKER_URL;
const meta = createMetaProvider({
  appId: process.env.META_APP_ID,
  appSecret: process.env.META_APP_SECRET,
  configId: process.env.META_CONFIG_ID,
  callbackUrl: baseUrl + '/instagram/callback',
});
const broker = createSocialBroker({
  meta,
  baseUrl,
  filename: process.env.PULSE_SOCIAL_BROKER_DATABASE,
  key: Buffer.from(process.env.PULSE_SOCIAL_BROKER_KEY, 'base64'),
  browserSession: identifySignedInBrowser,
  sessionActive: isCurrentHostSession,
});

// Forward the incoming standard Request to broker.handle and return its Response.
// On process shutdown call broker.close().
```

- `browserSession(request)` uses the host's authenticated, same-site browser cookie. Return `{ ownerId, sessionId, expiresAt }` or the host's login/consent redirect response. Use opaque, stable identifiers (letters, digits, underscores and hyphens). Expiry is an epoch timestamp in milliseconds. Give users a chance to confirm which account is connecting. Preserve only a host-validated local return path through login and avoid including callback codes in login or access logs.
- `sessionActive(ownerId, sessionId)` must verify that the host session is still valid and belongs to this owner. Sign-out, account disablement and session invalidation must promptly return false. Client-provided owner IDs and forwarded identity headers from an untrusted proxy are insufficient.
- The integrating host supplies request size and rate limits, private database access and log redaction. Exclude query strings, bodies and authorization headers from access logs and instrumentation for both broker and outbound Graph requests. Back up the key and database together using the host's encrypted backup policy. The handler supports a single SQLite database on a durable volume. A production host also owns its secret/key rotation and availability policies.
- Build the standalone iOS app with `EXPO_PUBLIC_PULSE_SOCIAL_BROKER_URL` set to that same HTTPS base (without a trailing slash). Pulse accepts its mobile credential only in the authenticated code redemption response and stores it in device-only SecureStore. The app's installation ID scopes resource attachments. Android and web currently show setup as unavailable.
- Browser sessions require the exact `pulsecam://auth/instagram` return URI. The Meta app's redirect URI is the HTTPS `/instagram/callback` under the broker base. Register separate URLs for development and production. Only the broker holds the Meta secret.

## Account setup

Configure a business-owned Meta app for Unified Login and invite an actual eligible professional Instagram account with an app role. Use the setup dashboard's required basic identity and messaging permissions. Remove optional publishing, ads and comments permissions. The configuration screen shows what the service verified. Register the required webhook URL with the owning host. Approval for customers outside the app's roles is a separate Meta release step. [Meta setup](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started) and [permission requirements](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions).

The broker checks the token's app, granted scopes, client business and assigned Instagram accounts on connect, attach and check. It retains the verified business and configuration IDs with the encrypted credential. Configure token expiry in Meta, and reconnect when access expires or an asset moves. This version uses interactive reauthorization. Automated token management needs a separate decision about granting business_management. Business administrators can remove the app in Business Settings → Integrations → Connected apps. That removal may affect other users, devices and tokens. Verification proves only that Meta reports the saved token invalid. [Meta token lifecycle](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication) and [business token management](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business#bisu-token-api).

## Request flow

| Path under the service base   | Operation                                                                                                                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /session/browser          | Host signs in browser and issues a short-lived result bound to app state, installation and S256 challenge.                                                                                                                                     |
| POST /session/redeem          | Consume the result and verifier once and return an owner-scoped session.                                                                                                                                                                       |
| POST /session/logout          | Invalidate just this mobile bearer. Signing out locally clears SecureStore immediately, including while offline.                                                                                                                               |
| POST /session/check           | Validate the mobile bearer against the current host session.                                                                                                                                                                                   |
| POST /instagram/start         | Authenticated owner starts a separate transaction with fresh state and S256 challenge.                                                                                                                                                         |
| GET /instagram/browser        | Check the same browser owner/session, consume the ticket and redirect to the configured Meta login.                                                                                                                                            |
| GET /instagram/callback       | Match and consume the provider state and return an opaque one-use result to Pulse.                                                                                                                                                             |
| POST /instagram/complete      | Verify mobile session and proof, consume the result, exchange the Meta code and return verified account choices.                                                                                                                               |
| POST /instagram/select        | Verify the selected account and create its attachment for this installation if needed. Add and Reconnect each send a durable operation ID. Older apps use /instagram/attach.                                                                   |
| POST /instagram/check         | Verify current provider access and the existing attachment for this installation.                                                                                                                                                              |
| POST /instagram/cancel-attach | Cancel a selection using its operation ID. The broker blocks late retries of the operation and removes only an attachment that this operation created.                                                                                         |
| POST /instagram/detach        | Remove the selected resource from this installation. A receipt makes retries safe.                                                                                                                                                             |
| POST /instagram/revoke        | Verify the saved token has stopped working before marking affected endpoints for reconnection. An owner-scoped, token-free receipt permits retries for 90 days. If it still works, direct the user to remove the business integration at Meta. |

Results and tickets expire in five minutes. Abandoning a browser attempt or restarting Pulse requires a fresh attempt. The broker encrypts provider credentials and pending transaction contents and stores only digests of mobile bearer and ticket secrets. Each successful authorization gives the app five minutes to select an account, including when Meta returns an existing grant. Removing the last attachment takes effect immediately. The broker deletes the unused grant credential once that selection window ends and a request triggers cleanup. Ordinary access checks do not extend the window.

Deploy all broker workers before enabling the updated iOS client. On startup the broker adds operation tracking alongside existing attachments. A reconnect preserves an existing attachment and recreates a missing one after verifying account access. Cancelling that reconnect leaves existing attachments, including those created before the upgrade, in place.

## Validation and deployment status

Run these from the Pulse repository root with Node 24.

```sh
node --test services/social-broker/*.test.mjs
npx jest --runInBand src/features/endpoints/social
```

The integration tests use local SQLite and fixture browser identities and Graph responses. A production broker URL, hosting owner, approved Meta configuration and live professional test account have yet to be supplied. Neither the pinned PulseVault server at 15514db nor TimeHuddle at 8948165d exposes this service. Before enabling the URL in a release, deploy the handler behind the chosen host sign-in and verify a real eligible account, a denied login, reconnect and access ending on an iPhone.
