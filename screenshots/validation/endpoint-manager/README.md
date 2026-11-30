# Endpoint manager on iPhone

The screenshots below are from the standalone app on an iPhone 17 Pro simulator
running iOS 26.0. The baseline Home screen uses main at 5076d64. Each action in
the endpoint flow used its native accessibility label. Native role and label
checks do not establish physical thumb reach or continuous VoiceOver navigation.

| Screen                | Evidence                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Home before and after | [Before](before-home.png) and [after](after-home.png). Endpoints is available with an empty library and no upload links.           |
| Empty manager         | [Empty state](empty.png). Add endpoint and Close are below the content.                                                            |
| Saved server          | [Details](detail.png). The loopback server is the actual pinned PulseVault at 15514db. Setup explicitly reports Upload link only.  |
| Large text            | [Dark appearance with maximum Dynamic Type](accessibility-dark.png). The server field, review action and Back are placed together. |

The PulseVault run registered a server with a base path, checked its access,
renamed it, disabled and enabled it, cancelled reconnection, and removed the
last endpoint. A separate loopback fixture returned a 503 or delayed a response.
The app displayed the failure, and cancelling the delayed request kept the
manager empty. Both cases used a bare server address. The default build
also showed that Instagram was unavailable until a broker is configured.

## Instagram with the test broker

A second build pointed to the real broker handler behind an isolated HTTPS
test host. The simulator trusted a temporary CA and used its Keychain and
Apple's native browser sign-in session. The browser login, consent page and
Graph responses used fixture identities. No live Meta credentials were used.

| Screen                       | Evidence                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Save endpoint                | [Two eligible accounts](accounts.png) after provider consent. Each row shows its verified fixture asset ID.                                                        |
| Verify access ended          | [Shared access](shared-grant.png) names both affected endpoints before the check.                                                                                  |
| Saved account after relaunch | [Dark, maximum Dynamic Type](large-rtl.png) with React Native's RTL launch preference set. Account details scroll above the lower action, paging and Back buttons. |

The sign-in round trip redeemed a single-use PKCE result. Denying consent
returned to Pulse and allowed another attempt. The manager saved and checked
both accounts. It showed the Meta removal instructions while the grant was
active. Signing out hid both accounts, and signing in as the same owner
restored them. Removing one endpoint left the other usable. After relaunch,
the broker fixture reported its token inactive, and Verify access ended
changed the account to Reconnect required. Removing the last endpoint
returned to the empty list.

The default and configured app bundles had SHA-256 digests
`58b67f990a85cef60cb4febaab6feac561fe926c206bfef124c6f7e4e20fa1fe` and
`82cc7474f62c0606d9eee8b12de967a351b50e7f68babe15311e9501a64263a3`
respectively. The simulator runs ended their own automation and deleted their
disposable simulators. Each build was taken during development. Later tweaks
to masking pasted credentials, paging announcements and Home spacing received
source checks.

Android, Arabic localization/reading order, actual reach with either hand,
continuous VoiceOver navigation and live Meta authorization remain unverified.
No physical device or production social account was used.
