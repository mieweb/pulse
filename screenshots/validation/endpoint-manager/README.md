# Endpoint manager on iPhone

The screenshots below are from the standalone app on an iPhone 17 Pro simulator
running iOS 26.0. The original provider checks used native accessibility labels.
Physical thumb reach and continuous VoiceOver navigation still need verification.

## About menu

Build 3463 at `5c727e3` moved Endpoints from Home into the About menu.
Compare the [previous Home](after-home.png) with the [revised Home](home-about-entry.png).
The [About menu](about-endpoints-menu.png) shows **About Pulse** and **Endpoints**
beneath the icon. Both rows also fit at [Accessibility Extra Large](about-endpoints-large-text.png).

At standard Large and Accessibility Extra Large text sizes, the simulator tester
opened each menu item using its native accessibility label. **Close** returned to
Home with the menu dismissed. At standard Large, the tester also dismissed and
reopened the menu, selected **Endpoints → Add endpoint → PulseVault**, then used
**Back**, **Back** and **Close** to return to Home. The entry and its choices sit in
the upper half of the screen at both sizes. Either-hand reach and continuous
VoiceOver navigation remain open in the [one-handed navigation audit](../../../docs/one-handed-navigation.md#endpoint-manager).

## YouTube setup and cancellation

On an iPhone 17 Pro simulator running iOS 26.0, **About → Endpoints → Add endpoint → YouTube**
opened the [previous setup screen](youtube-before.png) in build 3463. A development
build with a disposable Google iOS client ID offered [Review connection](youtube-setup.png).
The [review screen](youtube-review.png) explained the read-only permission and
where the iPhone stores credentials. A separate build without a Google client ID
displayed “YouTube sign-in is unavailable in this build.”

At standard Large text size, **Continue** opened Apple’s system sign-in prompt.
Dismissing that prompt returned to Pulse with “Connection cancelled.” The tester
returned to the empty endpoint list and closed the manager. The tester also
cancelled directly from the review screen at both standard Large and
[Accessibility Extra Large in dark mode](youtube-review-large.png). At both
sizes, **Continue** and **Cancel** were full-width buttons in the lower half of
the screen. The run used native accessibility labels and both disposable
simulators were deleted.

An authorized Google test client and channel are still needed to verify live
consent, channel selection, renewal and revocation. Physical reach with either
hand and continuous VoiceOver navigation also remain open.

## Original provider checks

| Screen                | Evidence                                                                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Original Home layouts | [Main at 5076d64](before-home.png) and [the first endpoint-manager build](after-home.png). The first build placed Endpoints directly on Home. |
| Empty manager         | [Empty state](empty.png). Add endpoint and Close are below the content.                                                                       |
| Saved server          | [Details](detail.png). The loopback server is the actual pinned PulseVault at 15514db. Setup explicitly reports Upload link only.             |
| Large text            | [Dark appearance with maximum Dynamic Type](accessibility-dark.png). The server field, review action and Back are placed together.            |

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
